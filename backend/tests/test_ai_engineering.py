from types import SimpleNamespace

import pytest

from app.api.routes import api as routes
from app.core import config
from app.services import ai_engineering_service as ai
from app.services.llm.errors import LLMError
from app.services.llm.gemini import AvailableModel, GeminiProvider
from app.services.llm.interface import LLMResult


@pytest.fixture
def synthetic_evidence():
    """SYNTHETIC evidence fixture; never sent to a live provider."""
    return {
        "session": "SYNTHETIC Qualifying",
        "team_drivers": ["SYNTHETIC A01"],
        "opportunities": {
            "SYNTHETIC A01": [
                {"section": "Turn 1", "loss_to_best_s": 0.12, "reference": "SYNTHETIC C03"}
            ]
        },
        "limitations": ["SYNTHETIC telemetry only."],
        "lap_meta": {},
    }


class FakeProvider:
    def __init__(self, text="Finding: measured gap 0.12s.", model="gemini-synthetic-flash"):
        self.text = text
        self.model = model
        self.calls = []

    def generate(self, system, user, **opts):
        self.calls.append((system, user, opts))
        return LLMResult(self.text, self.model)


class FakeProviderError(Exception):
    def __init__(self, code):
        super().__init__("SYNTHETIC SDK error")
        self.code = code


class FakeModels:
    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []
        self.list_calls = 0

    def generate_content(self, **kwargs):
        self.calls.append(kwargs)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    def list(self):
        self.list_calls += 1
        return [
            SimpleNamespace(
                name="models/gemini-synthetic-flash",
                display_name="SYNTHETIC Flash",
                supported_actions=["generateContent"],
            ),
            SimpleNamespace(
                name="models/gemini-synthetic-embedding",
                display_name="SYNTHETIC Embedding",
                supported_actions=["embedContent"],
            ),
        ]


class FakeClient:
    def __init__(self, outcomes):
        self.models = FakeModels(outcomes)
        self.closed = False

    def close(self):
        self.closed = True


def _provider(client, fallback=None, sleep=lambda _delay: None):
    return GeminiProvider(
        api_key="SYNTHETIC_KEY",
        model="gemini-synthetic-primary",
        fallback_model=fallback,
        temperature=0.2,
        max_output_tokens=2048,
        timeout_s=60,
        client_factory=lambda **_kwargs: client,
        sleep=sleep,
    )


def test_missing_key_returns_structured_error(monkeypatch, synthetic_evidence):
    monkeypatch.setattr(config, "GEMINI_API_KEY", "")
    with pytest.raises(LLMError) as error:
        ai.ask("SYNTHETIC question", synthetic_evidence)
    assert error.value.as_dict() == {
        "code": "missing_api_key",
        "message": "Set GEMINI_API_KEY in backend/.env to use Gemini features.",
        "retryable": False,
    }


def test_success_uses_verified_evidence_and_returns_grounding_metadata(
    monkeypatch, synthetic_evidence
):
    monkeypatch.setattr(config, "GEMINI_API_KEY", "SYNTHETIC_KEY")
    provider = FakeProvider()
    monkeypatch.setattr(ai, "create_provider", lambda: provider)

    result = ai.ask("SYNTHETIC question", synthetic_evidence)

    assert result["llm"] is True
    assert result["model"] == "gemini-synthetic-flash"
    assert result["ungrounded_numbers"] == []
    assert result["evidence_trimming"]["trimmed"] is False
    assert "SYNTHETIC evidence JSON" not in provider.calls[0][1]
    assert '"loss_to_best_s":0.12' in provider.calls[0][1]
    assert provider.calls[0][0] == ai.SYSTEM_PROMPT


def test_429_retries_exponentially_then_succeeds():
    response = SimpleNamespace(text="SYNTHETIC response", prompt_feedback=None, candidates=[])
    client = FakeClient([FakeProviderError(429), FakeProviderError(429), response])
    delays = []
    provider = _provider(client, sleep=delays.append)

    result = provider.generate("SYNTHETIC system", "SYNTHETIC user")

    assert result.text == "SYNTHETIC response"
    assert len(client.models.calls) == 3
    assert delays == [0.5, 1.0]
    assert client.closed is True


def test_generation_uses_v1beta_for_system_instructions():
    response = SimpleNamespace(text="SYNTHETIC response", prompt_feedback=None, candidates=[])
    client = FakeClient([response])
    factory_options = {}

    def create_client(**kwargs):
        factory_options.update(kwargs)
        return client

    provider = GeminiProvider(
        api_key="SYNTHETIC_KEY",
        model="gemini-synthetic-primary",
        fallback_model=None,
        temperature=0.2,
        max_output_tokens=2048,
        timeout_s=60,
        client_factory=create_client,
    )
    provider.generate("SYNTHETIC system", "SYNTHETIC user")

    assert factory_options["http_options"].api_version == "v1beta"
    assert client.closed is True


def test_gemini_25_flash_reserves_tokens_for_the_answer():
    response = SimpleNamespace(text="SYNTHETIC complete response", prompt_feedback=None, candidates=[])
    client = FakeClient([response])
    provider = GeminiProvider(
        api_key="SYNTHETIC_KEY",
        model="gemini-2.5-flash",
        fallback_model=None,
        temperature=0.2,
        max_output_tokens=2048,
        timeout_s=60,
        client_factory=lambda **_kwargs: client,
    )

    provider.generate("SYNTHETIC system", "SYNTHETIC user")

    generation_config = client.models.calls[0]["config"]
    assert generation_config.thinking_config.thinking_budget == 0


def test_max_token_finish_is_reported_as_incomplete():
    truncated = SimpleNamespace(
        text="SYNTHETIC partial answer",
        prompt_feedback=None,
        candidates=[SimpleNamespace(finish_reason="MAX_TOKENS")],
    )

    with pytest.raises(LLMError) as error:
        _provider(FakeClient([truncated])).generate("SYNTHETIC system", "SYNTHETIC user")

    assert error.value.code == "incomplete_response"
    assert error.value.retryable is True


def test_fallback_model_is_used_when_primary_is_unavailable():
    response = SimpleNamespace(text="SYNTHETIC fallback response", prompt_feedback=None, candidates=[])
    client = FakeClient([FakeProviderError(404), response])
    provider = _provider(client, fallback="gemini-synthetic-fallback")

    result = provider.generate("SYNTHETIC system", "SYNTHETIC user")

    assert result.model == "gemini-synthetic-fallback"
    assert [call["model"] for call in client.models.calls] == [
        "gemini-synthetic-primary",
        "gemini-synthetic-fallback",
    ]


def test_safety_block_is_reported_without_answer():
    blocked = SimpleNamespace(
        text=None,
        prompt_feedback=SimpleNamespace(block_reason="SAFETY"),
        candidates=[],
    )
    with pytest.raises(LLMError) as error:
        _provider(FakeClient([blocked])).generate("SYNTHETIC system", "SYNTHETIC user")
    assert error.value.code == "safety_block"


def test_ungrounded_number_detection_allows_rounding(synthetic_evidence):
    answer = "Measured loss is 0.120s; an unsupported estimate is 9.0s."
    assert ai.find_ungrounded_numbers(answer, synthetic_evidence) == ["9.0"]


def test_model_override_is_validated(monkeypatch, synthetic_evidence):
    monkeypatch.setattr(config, "GEMINI_API_KEY", "SYNTHETIC_KEY")
    monkeypatch.setattr(
        ai,
        "list_provider_models",
        lambda: [AvailableModel("gemini-synthetic-flash", "SYNTHETIC Flash")],
    )
    ai.clear_model_cache()
    provider = FakeProvider(model="gemini-synthetic-flash")
    monkeypatch.setattr(ai, "create_provider", lambda: provider)

    with pytest.raises(LLMError) as error:
        ai.ask("SYNTHETIC question", synthetic_evidence, model="gemini-synthetic-unknown")
    assert error.value.code == "invalid_model"

    result = ai.ask("SYNTHETIC question", synthetic_evidence, model="gemini-synthetic-flash")
    assert provider.calls[-1][2]["model"] == "gemini-synthetic-flash"
    assert result["model"] == "gemini-synthetic-flash"


def test_models_endpoint_filters_and_caches_results(monkeypatch):
    monkeypatch.setattr(config, "GEMINI_API_KEY", "SYNTHETIC_KEY")
    monkeypatch.setattr(config, "GEMINI_MODEL", "gemini-synthetic-flash")
    client = FakeClient([])
    provider = _provider(client)
    monkeypatch.setattr(
        ai,
        "list_provider_models",
        lambda: provider.list_models(),
    )
    ai.clear_model_cache()

    first = routes.ai_models()
    second = routes.ai_models()

    assert first == second
    assert client.models.list_calls == 1
    assert first["models"] == [
        {"id": "gemini-synthetic-flash", "display_name": "SYNTHETIC Flash", "active": True}
    ]


def test_ai_ask_route_passes_optional_model(monkeypatch):
    monkeypatch.setattr(routes, "_ctx", lambda *_args: ({}, {}, []))
    monkeypatch.setattr(routes.ca, "analyse_field", lambda *_args: [])
    monkeypatch.setattr(
        routes.ca,
        "rank_opportunities",
        lambda *_args: [{"rank": index} for index in range(1, 6)],
    )
    monkeypatch.setattr(routes.ca, "fairness_notes", lambda *_args: [])
    captured = {}

    def fake_ask(question, evidence, model=None):
        captured.update(question=question, evidence=evidence, model=model)
        return {"llm": True}

    monkeypatch.setattr(routes.ai, "ask", fake_ask)
    result = routes.ask(
        routes.AskReq(
            year=2025,
            gp="SYNTHETIC Grand Prix",
            team="SYNTHETIC A01",
            question="SYNTHETIC question",
            session="SYNTHETIC Qualifying",
            model="gemini-synthetic-flash",
        )
    )

    assert result == {"llm": True}
    assert captured["model"] == "gemini-synthetic-flash"
    assert captured["evidence"]["opportunities"]["SYNTHETIC A01"] == [
        {"rank": 1},
        {"rank": 2},
        {"rank": 3},
    ]


def test_evidence_trim_preserves_ranked_opportunities():
    evidence = {
        "session": "SYNTHETIC Qualifying",
        "team_drivers": ["SYNTHETIC A01"],
        "opportunities": {
            "SYNTHETIC A01": [
                {"rank": 1, "finding": "SYNTHETIC top opportunity"},
                {"rank": 2, "finding": "SYNTHETIC second opportunity"},
            ]
        },
        "limitations": [],
        "lap_meta": {"SYNTHETIC A01": "SYNTHETIC" * 100},
    }
    trimmed, info = ai._fit_evidence(evidence, 300)
    assert info["trimmed"] is True
    assert info["removed_lap_meta"] == 1
    assert info["removed_opportunities"] == 0
    assert [row["rank"] for row in trimmed["opportunities"]["SYNTHETIC A01"]] == [1, 2]
