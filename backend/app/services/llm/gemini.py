import logging
import time
from dataclasses import dataclass
from typing import Callable

from google import genai
from google.genai import types

from app.services.llm.errors import LLMError
from app.services.llm.interface import LLMResult

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class AvailableModel:
    id: str
    display_name: str


class GeminiProvider:
    def __init__(
        self,
        api_key: str,
        model: str,
        fallback_model: str | None,
        temperature: float,
        max_output_tokens: int,
        timeout_s: float,
        client_factory: Callable[..., object] | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.api_key = api_key
        self.model = model
        self.fallback_model = fallback_model
        self.temperature = temperature
        self.max_output_tokens = max_output_tokens
        self.timeout_s = timeout_s
        self._client_factory = client_factory or genai.Client
        self._sleep = sleep

    def _client(self, api_version: str | None = None) -> object:
        return self._client_factory(
            api_key=self.api_key,
            http_options=types.HttpOptions(
                timeout=int(self.timeout_s * 1000),
                api_version=api_version,
            ),
        )

    def list_models(self) -> list[AvailableModel]:
        client = self._client()
        try:
            listed = client.models.list()
            result: list[AvailableModel] = []
            for item in listed:
                actions = (
                    getattr(item, "supported_actions", None)
                    or getattr(item, "supported_generation_methods", None)
                    or []
                )
                if not any(str(action).lower() == "generatecontent" for action in actions):
                    continue
                model_id = getattr(item, "base_model_id", None)
                if not model_id:
                    model_id = str(getattr(item, "name", "")).removeprefix("models/")
                if model_id:
                    result.append(
                        AvailableModel(
                            id=model_id,
                            display_name=getattr(item, "display_name", None) or model_id,
                        )
                    )
            return sorted(result, key=lambda model: model.display_name.casefold())
        except Exception as exc:
            raise self._convert_error(exc) from exc
        finally:
            self._close_client(client)

    def generate(self, system: str, user: str, **opts: object) -> LLMResult:
        requested_model = str(opts.get("model") or self.model)
        client = self._client(api_version="v1beta")
        try:
            try:
                return self._generate_with_retries(client, requested_model, system, user)
            except LLMError as primary_error:
                if (
                    requested_model != self.fallback_model
                    and self.fallback_model
                    and primary_error.code in {"model_unavailable", "provider_error", "timeout"}
                ):
                    log.warning(
                        "Gemini model unavailable; trying configured fallback model",
                        extra={"primary_model": requested_model, "fallback_model": self.fallback_model},
                    )
                    return self._generate_with_retries(client, self.fallback_model, system, user, retries=1)
                raise
        finally:
            self._close_client(client)

    def _generate_with_retries(
        self,
        client: object,
        model: str,
        system: str,
        user: str,
        retries: int = 3,
    ) -> LLMResult:
        for attempt in range(retries):
            try:
                thinking_config = (
                    types.ThinkingConfig(thinking_budget=0)
                    if model.casefold() == "gemini-2.5-flash"
                    else None
                )
                response = client.models.generate_content(
                    model=model,
                    contents=user,
                    config=types.GenerateContentConfig(
                        system_instruction=system,
                        temperature=self.temperature,
                        max_output_tokens=self.max_output_tokens,
                        thinking_config=thinking_config,
                    ),
                )
                if self._is_safety_block(response):
                    raise LLMError(
                        "safety_block",
                        "Gemini blocked this request or response for safety reasons.",
                        status_code=422,
                    )
                candidates = getattr(response, "candidates", None) or []
                finish_reason = getattr(candidates[0], "finish_reason", None) if candidates else None
                if finish_reason and "MAX_TOKENS" in str(finish_reason).upper():
                    raise LLMError(
                        "incomplete_response",
                        "Gemini reached its output limit before completing the answer.",
                        retryable=True,
                        status_code=502,
                    )
                text = getattr(response, "text", None)
                if not isinstance(text, str) or not text.strip():
                    raise LLMError(
                        "empty_response",
                        "Gemini returned no text for this request.",
                        retryable=True,
                        status_code=502,
                    )
                return LLMResult(text=text.strip(), model=model)
            except LLMError:
                raise
            except Exception as exc:
                error = self._convert_error(exc)
                if error.code == "rate_limited" and attempt + 1 < retries:
                    self._sleep(0.5 * (2**attempt))
                    continue
                raise error from exc
        raise LLMError("rate_limited", "Gemini is rate-limiting requests.", True, 429)

    @staticmethod
    def _is_safety_block(response: object) -> bool:
        feedback = getattr(response, "prompt_feedback", None)
        reason = getattr(feedback, "block_reason", None)
        if reason and "UNSPECIFIED" not in str(reason).upper():
            return True
        for candidate in getattr(response, "candidates", None) or []:
            reason = getattr(candidate, "finish_reason", None)
            if reason and any(token in str(reason).upper() for token in ("SAFETY", "BLOCKLIST", "PROHIBITED")):
                return True
        return False

    @staticmethod
    def _convert_error(exc: Exception) -> LLMError:
        if isinstance(exc, TimeoutError) or "timeout" in type(exc).__name__.lower():
            return LLMError("timeout", "Gemini did not respond before the configured timeout.", True, 504)
        provider_message = str(exc).lower()
        status = getattr(exc, "code", None) or getattr(exc, "status_code", None)
        response = getattr(exc, "response", None)
        status = status or getattr(response, "status_code", None)
        try:
            status = int(status)
        except (TypeError, ValueError):
            status = None
        if status == 429 or any(term in provider_message for term in ("quota exceeded", "resource_exhausted", "rate limit")):
            return LLMError("rate_limited", "Gemini quota or rate limit was reached.", True, 429)
        if status in (401, 403) or "api key not valid" in provider_message or "invalid api key" in provider_message:
            return LLMError("invalid_api_key", "Gemini rejected the configured API key or its permissions.", False, 401)
        if status == 404 or (status == 400 and "model" in provider_message and "not found" in provider_message):
            return LLMError("model_unavailable", "The requested Gemini model is unavailable to this API key.", False, 422)
        if status in (408, 504):
            return LLMError("timeout", "Gemini did not respond before the configured timeout.", True, 504)
        if status is not None and 400 <= status < 500:
            return LLMError("request_rejected", "Gemini rejected the request. Check the selected model and request configuration.", False, 422)
        return LLMError("provider_error", "Gemini could not complete the request.", status is None or status >= 500, 502)

    @staticmethod
    def _close_client(client: object) -> None:
        close = getattr(client, "close", None)
        if callable(close):
            close()
