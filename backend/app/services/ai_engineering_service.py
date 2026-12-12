import copy
import json
import logging
import re
import threading
import time
from decimal import Decimal, InvalidOperation

from app.core import config
from app.services.llm import LLMError, LLMProvider
from app.services.llm.factory import create_provider, list_provider_models

log = logging.getLogger(__name__)

SYSTEM_PROMPT = """You are an F1 race engineer explaining telemetry computed by APEX.
You receive only VERIFIED JSON computed by Python. Use only evidence in that JSON.
Never invent, estimate, or infer a number. Do not introduce numbers that are absent
from the evidence JSON; do not number your recommendations. For every recommendation,
include these six labeled parts: Finding; Supporting telemetry evidence; Reference
driver; Potential impact; Confidence; Limitations. Label measured values, model
estimates, and assumptions distinctly. Keep answers concise: provide no more than
three prioritized recommendations total, with one short sentence per label. If
evidence is insufficient, say so instead of padding the answer."""

_NUMBER_PATTERN = re.compile(r"(?<![A-Za-z])[-+]?(?:\d+(?:\.\d*)?|\.\d+)%?")
_MODEL_CACHE_SECONDS = 600
_model_cache_lock = threading.Lock()
_model_cache: tuple[float, list[dict[str, str]]] | None = None


def _json_text(value: object) -> str:
    return json.dumps(value, default=str, ensure_ascii=False, separators=(",", ":"))


def _fit_evidence(evidence: dict, max_chars: int) -> tuple[dict, dict[str, int | bool]]:
    original_size = len(_json_text(evidence))
    trimmed = copy.deepcopy(evidence)
    removed_lap_meta = 0
    removed_opportunities = 0
    removed_limitations = 0

    def size() -> int:
        return len(_json_text(trimmed))

    if original_size <= max_chars:
        return trimmed, {
            "trimmed": False,
            "original_chars": original_size,
            "sent_chars": original_size,
            "removed_lap_meta": 0,
            "removed_opportunities": 0,
            "removed_limitations": 0,
        }

    lap_meta = trimmed.get("lap_meta")
    if isinstance(lap_meta, dict):
        team_drivers = set(trimmed.get("team_drivers", []))
        low_priority_drivers = [driver for driver in lap_meta if driver not in team_drivers]
        low_priority_drivers.extend(driver for driver in lap_meta if driver in team_drivers)
        for driver in low_priority_drivers:
            if size() <= max_chars:
                break
            lap_meta.pop(driver, None)
            removed_lap_meta += 1

    opportunities = trimmed.get("opportunities")
    while size() > max_chars and isinstance(opportunities, dict):
        candidates = [
            (driver, rows)
            for driver, rows in opportunities.items()
            if isinstance(rows, list) and rows
        ]
        if not candidates:
            break
        _driver, lowest_priority_rows = max(candidates, key=lambda candidate: len(candidate[1]))
        lowest_priority_rows.pop()
        removed_opportunities += 1

    limitations = trimmed.get("limitations")
    if isinstance(limitations, list):
        while size() > max_chars and limitations:
            limitations.pop()
            removed_limitations += 1

    final_size = size()
    if final_size > max_chars:
        raise LLMError(
            "evidence_too_large",
            "Verified evidence exceeds the configured Gemini input limit after prioritised trimming.",
            status_code=413,
        )

    return trimmed, {
        "trimmed": True,
        "original_chars": original_size,
        "sent_chars": final_size,
        "removed_lap_meta": removed_lap_meta,
        "removed_opportunities": removed_opportunities,
        "removed_limitations": removed_limitations,
    }


def _numbers(value: object) -> list[Decimal]:
    serialized = _json_text(value)
    found: list[Decimal] = []
    for token in _NUMBER_PATTERN.findall(serialized):
        normalized = token.rstrip("%")
        try:
            found.append(Decimal(normalized))
            if token.endswith("%"):
                found.append(Decimal(normalized) / Decimal(100))
        except InvalidOperation:
            continue
    return found


def find_ungrounded_numbers(answer: str, evidence: dict) -> list[str]:
    evidence_numbers = _numbers(evidence)
    ungrounded: list[str] = []
    seen: set[str] = set()
    for token in _NUMBER_PATTERN.findall(answer):
        if token in seen:
            continue
        seen.add(token)
        normalized = token.rstrip("%")
        try:
            candidate = Decimal(normalized)
        except InvalidOperation:
            ungrounded.append(token)
            continue
        comparable = [candidate]
        if token.endswith("%"):
            comparable.append(candidate / Decimal(100))
        tolerance = max(Decimal("0.005"), abs(candidate) * Decimal("0.00001"))
        if not any(
            abs(candidate_value - evidence_value) <= tolerance
            for candidate_value in comparable
            for evidence_value in evidence_numbers
        ):
            ungrounded.append(token)
    return ungrounded


def _available_models() -> list[dict[str, str]]:
    global _model_cache
    if not config.GEMINI_API_KEY:
        raise LLMError(
            "missing_api_key",
            "Set GEMINI_API_KEY in backend/.env to use Gemini features.",
            status_code=503,
        )
    with _model_cache_lock:
        now = time.monotonic()
        if _model_cache and now - _model_cache[0] < _MODEL_CACHE_SECONDS:
            return list(_model_cache[1])
        try:
            models = [
                {"id": item.id, "display_name": item.display_name}
                for item in list_provider_models()
            ]
        except LLMError as exc:
            log.warning("Gemini model discovery failed code=%s", exc.code)
            raise
        _model_cache = (now, models)
        return list(models)


def clear_model_cache() -> None:
    global _model_cache
    with _model_cache_lock:
        _model_cache = None


def models() -> dict:
    available = _available_models()
    return {
        "active_model": config.GEMINI_MODEL,
        "fallback_model": config.GEMINI_FALLBACK_MODEL,
        "models": [
            {
                **item,
                "active": item["id"] == config.GEMINI_MODEL,
            }
            for item in available
        ],
    }


def ask(question: str, evidence: dict, model: str | None = None) -> dict:
    if not config.GEMINI_API_KEY:
        raise LLMError(
            "missing_api_key",
            "Set GEMINI_API_KEY in backend/.env to use Gemini features.",
            status_code=503,
        )
    if model is not None:
        valid_models = {item["id"] for item in _available_models()}
        if model not in valid_models:
            raise LLMError(
                "invalid_model",
                "The selected model is not available to the configured Gemini API key.",
                status_code=422,
            )

    input_evidence, trimming = _fit_evidence(evidence, config.GEMINI_MAX_EVIDENCE_CHARS)
    user_prompt = (
        "VERIFIED EVIDENCE JSON:\n"
        f"{_json_text(input_evidence)}\n\n"
        f"QUESTION:\n{question}"
    )
    provider: LLMProvider = create_provider()
    try:
        result = provider.generate(SYSTEM_PROMPT, user_prompt, model=model)
    except LLMError as exc:
        log.warning("Gemini generation failed code=%s retryable=%s", exc.code, exc.retryable)
        raise

    ungrounded_numbers = find_ungrounded_numbers(result.text, input_evidence)
    return {
        "llm": True,
        "answer": result.text,
        "model": result.model,
        "evidence": evidence,
        "evidence_trimming": trimming,
        "ungrounded_numbers": ungrounded_numbers,
    }
