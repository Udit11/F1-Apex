from app.core import config
from app.services.llm.errors import LLMError
from app.services.llm.gemini import AvailableModel, GeminiProvider
from app.services.llm.interface import LLMProvider


def create_provider() -> LLMProvider:
    if config.LLM_PROVIDER != "gemini":
        raise LLMError(
            "provider_not_supported",
            "Only the Gemini provider is currently configured.",
            status_code=503,
        )
    return GeminiProvider(
        api_key=config.GEMINI_API_KEY,
        model=config.GEMINI_MODEL,
        fallback_model=config.GEMINI_FALLBACK_MODEL,
        temperature=config.GEMINI_TEMPERATURE,
        max_output_tokens=config.GEMINI_MAX_OUTPUT_TOKENS,
        timeout_s=config.GEMINI_TIMEOUT_S,
    )


def list_provider_models() -> list[AvailableModel]:
    if config.LLM_PROVIDER != "gemini":
        raise LLMError(
            "provider_not_supported",
            "Model discovery is only available for the Gemini provider.",
            status_code=503,
        )
    provider = create_provider()
    if not isinstance(provider, GeminiProvider):
        raise LLMError("provider_not_supported", "The configured provider cannot list models.", status_code=503)
    return provider.list_models()
