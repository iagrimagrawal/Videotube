import json
import logging
from types import SimpleNamespace

from fastapi.testclient import TestClient
from httpx2 import Request, Response
from openai import APIError, APIStatusError, APITimeoutError, RateLimitError

from app.config import Settings
from app.main import app
from app.routes import summarization as summarization_route
from app.services import summarization_service

client = TestClient(app, headers={"X-AI-Service-Token": "test-ai-service-token-0123456789abcdef0123456789abcdef"})
SUMMARY = {
    "title": "How Solar Panels Generate Electricity",
    "summary": "The transcript explains how photovoltaic cells convert sunlight into electricity.",
    "key_points": [
        "Photovoltaic cells absorb sunlight.",
        "The cells convert light into electrical current.",
        "An inverter makes the electricity usable.",
    ],
}


class FakeOpenAI:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.create))
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        content = json.dumps(SUMMARY)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])


def setup_settings(monkeypatch, api_key="test-key"):
    settings = Settings(groq_api_key=api_key, groq_model="test-model")
    monkeypatch.setattr(summarization_route, "get_settings", lambda: settings)
    fake_instances = []

    def fake_constructor(**kwargs):
        instance = FakeOpenAI(**kwargs)
        fake_instances.append(instance)
        return instance

    monkeypatch.setattr(summarization_service, "OpenAI", fake_constructor)
    return fake_instances


def test_successful_summarization_returns_expected_structure_without_logging_sensitive_text(monkeypatch, caplog):
    clients = setup_settings(monkeypatch)
    transcript = "PRIVATE TRANSCRIPT TEXT must not appear in logs."
    with caplog.at_level(logging.INFO):
        response = client.post(
            "/api/v1/summarize",
            json={"transcript": transcript, "language": "en", "summary_length": "medium"},
        )
    assert response.status_code == 200
    assert response.json() == {"success": True, "data": {**SUMMARY, "language": "en"}}
    assert clients[0].kwargs["api_key"] == "test-key"
    assert clients[0].kwargs["base_url"] == "https://api.groq.com/openai/v1"
    assert clients[0].kwargs["timeout"] == 60.0
    assert clients[0].calls[0]["model"] == "test-model"
    assert transcript not in caplog.text
    assert "test-key" not in caplog.text


def test_empty_transcript_is_rejected():
    response = client.post("/api/v1/summarize", json={"transcript": "   "})
    assert response.status_code == 422


def test_invalid_summary_length_is_rejected():
    response = client.post(
        "/api/v1/summarize",
        json={"transcript": "Some transcript.", "summary_length": "huge"},
    )
    assert response.status_code == 422


def test_missing_api_key_returns_service_unavailable(monkeypatch):
    setup_settings(monkeypatch, api_key=None)
    response = client.post("/api/v1/summarize", json={"transcript": "Some transcript."})
    assert response.status_code == 503
    assert response.json() == {"detail": "Groq API credentials are not configured"}


def test_groq_settings_defaults():
    settings = Settings(_env_file=None)
    assert settings.llm_provider == "groq"
    assert settings.groq_base_url == "https://api.groq.com/openai/v1"
    assert settings.groq_model == "openai/gpt-oss-20b"
    assert settings.groq_timeout_seconds == 60.0


def test_provider_failure_returns_sanitized_bad_gateway(monkeypatch):
    setup_settings(monkeypatch)

    class FailingClient(FakeOpenAI):
        def create(self, **kwargs):
            raise APIError(
                "provider unavailable",
                request=Request("POST", "https://api.groq.com/openai/v1/chat/completions"),
                body={"secret": "do not expose"},
            )

    monkeypatch.setattr(summarization_service, "OpenAI", lambda **kwargs: FailingClient(**kwargs))
    response = client.post("/api/v1/summarize", json={"transcript": "Some transcript."})
    assert response.status_code == 502
    assert response.json() == {"detail": "The summarization provider request failed"}
    assert "provider unavailable" not in response.text
    assert "do not expose" not in response.text


def test_long_transcript_uses_hierarchical_chunking(monkeypatch):
    clients = setup_settings(monkeypatch)
    monkeypatch.setattr(summarization_service, "CHUNK_CHAR_LIMIT", 2_000)
    transcript = "Solar panels convert sunlight into power. " * 80
    response = client.post(
        "/api/v1/summarize",
        json={"transcript": transcript, "language": "en", "summary_length": "short"},
    )
    assert response.status_code == 200
    assert len(clients[0].calls) > 1
    assert all(
        "Create compact notes" in call["messages"][1]["content"]
        for call in clients[0].calls[:-1]
    )
    assert "Create the final video title" in clients[0].calls[-1]["messages"][1]["content"]


def test_all_summary_lengths_are_included_in_provider_prompt(monkeypatch):
    clients = setup_settings(monkeypatch)
    instructions = {
        "short": "2-3 sentences and 3-5 key points",
        "medium": "1-3 short paragraphs and 4-7 key points",
        "detailed": "4-7 paragraphs and 6-10 key points",
    }
    for length, instruction in instructions.items():
        response = client.post(
            "/api/v1/summarize",
            json={"transcript": "A transcript grounded in the video.", "summary_length": length},
        )
        assert response.status_code == 200
        prompt = clients[-1].calls[-1]["messages"][1]["content"]
        assert instruction in prompt
        assert "main topic" in prompt
        assert "conclusion" in prompt


def test_empty_model_configuration_returns_service_unavailable(monkeypatch):
    settings = Settings(groq_api_key="test-key", groq_model=" ")
    monkeypatch.setattr(summarization_route, "get_settings", lambda: settings)
    response = client.post("/api/v1/summarize", json={"transcript": "Some transcript."})
    assert response.status_code == 503
    assert "model is not configured" in response.json()["detail"]


def test_timeout_returns_gateway_timeout(monkeypatch):
    setup_settings(monkeypatch)

    class TimeoutClient(FakeOpenAI):
        def create(self, **kwargs):
            raise APITimeoutError(request=Request("POST", "https://api.groq.com/openai/v1/chat/completions"))

    monkeypatch.setattr(summarization_service, "OpenAI", lambda **kwargs: TimeoutClient(**kwargs))
    response = client.post("/api/v1/summarize", json={"transcript": "Some transcript."})
    assert response.status_code == 504


def test_rate_limit_returns_too_many_requests(monkeypatch):
    setup_settings(monkeypatch)

    class LimitedClient(FakeOpenAI):
        def create(self, **kwargs):
            response = Response(429, request=Request("POST", "https://api.groq.com/openai/v1/chat/completions"))
            raise RateLimitError("rate limited", response=response, body={})

    monkeypatch.setattr(summarization_service, "OpenAI", lambda **kwargs: LimitedClient(**kwargs))
    response = client.post("/api/v1/summarize", json={"transcript": "Some transcript."})
    assert response.status_code == 429


def test_invalid_provider_model_response_returns_configuration_error(monkeypatch):
    setup_settings(monkeypatch)

    class InvalidModelClient(FakeOpenAI):
        def create(self, **kwargs):
            response = Response(404, request=Request("POST", "https://api.groq.com/openai/v1/chat/completions"))
            raise APIStatusError("model not found", response=response, body={})

    monkeypatch.setattr(summarization_service, "OpenAI", lambda **kwargs: InvalidModelClient(**kwargs))
    response = client.post("/api/v1/summarize", json={"transcript": "Some transcript."})
    assert response.status_code == 503
    assert response.json() == {"detail": "The configured Groq model or request is invalid"}


def test_swagger_documents_summarize_request_and_response():
    document = client.get("/openapi.json").json()
    operation = document["paths"]["/api/v1/summarize"]["post"]
    assert "Generate a transcript-grounded title" in operation["description"]
    assert "application/json" in operation["requestBody"]["content"]
    assert "200" in operation["responses"]
    request_schema = operation["requestBody"]["content"]["application/json"]["schema"]
    assert request_schema["$ref"].endswith("SummarizeRequest")
    summary_length = document["components"]["schemas"]["SummaryLength"]
    assert summary_length["enum"] == ["short", "medium", "detailed"]
