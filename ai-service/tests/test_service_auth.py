import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.main import app
from app.routes import analyze_video, answer_question, summarization, transcription
from app.service_auth import AI_SERVICE_TOKEN_HEADER

TEST_TOKEN = "test-ai-service-token-0123456789abcdef0123456789abcdef"
client = TestClient(app, headers={AI_SERVICE_TOKEN_HEADER: TEST_TOKEN})

PROTECTED_REQUESTS = [
    ("/api/v1/transcribe", {"files": {"file": ("clip.mp4", b"video", "video/mp4")}}),
    (
        "/api/v1/analyze-video",
        {"files": {"file": ("clip.mp4", b"video", "video/mp4")}, "data": {"summary_length": "short"}},
    ),
    ("/api/v1/summarize", {"json": {"transcript": "Transcript text."}}),
    (
        "/api/v1/answer-question",
        {"json": {"transcript": "Transcript text.", "question": "What is said?"}},
    ),
]


@pytest.mark.parametrize("path,request_kwargs", PROTECTED_REQUESTS)
def test_protected_ai_routes_reject_missing_token(path, request_kwargs):
    response = client.post(path, headers={AI_SERVICE_TOKEN_HEADER: ""}, **request_kwargs)
    assert response.status_code == 401
    assert response.json() == {"detail": "AI service token is required"}


@pytest.mark.parametrize("path,request_kwargs", PROTECTED_REQUESTS)
def test_protected_ai_routes_reject_incorrect_token(path, request_kwargs):
    response = client.post(path, headers={AI_SERVICE_TOKEN_HEADER: "incorrect-token-value-0123456789abcdef"}, **request_kwargs)
    assert response.status_code == 403
    assert response.json() == {"detail": "AI service token is invalid"}


def test_protected_ai_routes_accept_configured_token(monkeypatch):
    async def save_upload(_file, _destination, max_bytes):
        assert max_bytes > 0
        return 5

    transcript_data = {"language": "en", "duration": 1.0, "transcript": "Transcript text.", "segments": []}
    monkeypatch.setattr(transcription, "save_upload", save_upload)
    monkeypatch.setattr(transcription, "transcribe_video", lambda *_args: transcript_data)
    monkeypatch.setattr(analyze_video, "save_upload", save_upload)
    monkeypatch.setattr(analyze_video, "transcribe_video", lambda *_args: transcript_data)
    monkeypatch.setattr(analyze_video, "summarize_transcript", lambda *_args: {
        "title": "Title", "summary": "Summary", "key_points": ["Point"],
    })
    monkeypatch.setattr(summarization, "summarize_transcript", lambda *_args: {
        "title": "Title", "summary": "Summary", "key_points": ["Point"], "language": "en",
    })
    monkeypatch.setattr(answer_question, "answer_transcript_question", lambda *_args, **_kwargs: {
        "answer": "Transcript answer.", "language": "en",
    })

    for path, request_kwargs in PROTECTED_REQUESTS:
        response = client.post(path, **request_kwargs)
        assert response.status_code == 200, (path, response.text)


def test_missing_server_token_fails_closed(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_TOKEN", "")
    get_settings.cache_clear()
    response = client.post(
        "/api/v1/answer-question",
        json={"transcript": "Transcript text.", "question": "What is said?"},
    )
    assert response.status_code == 503
    assert response.json() == {"detail": "AI service authentication is not configured"}


def test_health_endpoint_remains_public():
    response = TestClient(app).get("/health")
    assert response.status_code == 200


def test_swagger_exposes_service_token_header_for_each_protected_route():
    schema = client.get("/openapi.json").json()
    scheme = schema["components"]["securitySchemes"]["AIServiceToken"]
    assert scheme["type"] == "apiKey"
    assert scheme["in"] == "header"
    assert scheme["name"] == AI_SERVICE_TOKEN_HEADER
    for path in (
        "/api/v1/analyze-video",
        "/api/v1/transcribe",
        "/api/v1/summarize",
        "/api/v1/answer-question",
    ):
        assert schema["paths"][path]["post"]["security"] == [{"AIServiceToken": []}]
