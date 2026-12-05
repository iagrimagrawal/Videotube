import logging
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app
from app.routes import analyze_video as analyze_route
from app.services.summarization_service import (
    SummarizationProviderError,
    SummarizationTimeoutError,
)
from app.services.transcription_service import TranscriptionError
from app.services.video_service import AudioExtractionError

client = TestClient(app, headers={"X-AI-Service-Token": "test-ai-service-token-0123456789abcdef0123456789abcdef"})
TRANSCRIPTION = {
    "transcript": "The video explains how plants use sunlight.",
    "segments": [{"start": 0.0, "end": 5.0, "text": "The video explains how plants use sunlight."}],
    "duration": 5.0,
    "language": "en",
}
SUMMARY = {
    "title": "How Plants Use Sunlight",
    "summary": "Plants use sunlight to support growth.",
    "key_points": ["Sunlight supports plant growth."],
    "language": "fr",
}


def setup_route(monkeypatch, transcription=None, summary=None):
    settings = Settings(_env_file=None)
    monkeypatch.setattr(analyze_route, "get_settings", lambda: settings)
    if transcription is not None:
        monkeypatch.setattr(analyze_route, "transcribe_video", transcription)
    if summary is not None:
        monkeypatch.setattr(analyze_route, "summarize_transcript", summary)
    return settings


def track_temp_dirs(monkeypatch):
    original_mkdtemp = tempfile.mkdtemp
    created = []

    def tracked_mkdtemp(*args, **kwargs):
        path = original_mkdtemp(*args, **kwargs)
        created.append(path)
        return path

    monkeypatch.setattr(analyze_route.tempfile, "mkdtemp", tracked_mkdtemp)
    return created


def test_analyze_video_runs_transcription_then_summary_and_cleans_up(monkeypatch):
    calls = {}
    created_dirs = track_temp_dirs(monkeypatch)

    def fake_transcribe(video_path, settings, language):
        calls["video_exists"] = video_path.is_file()
        calls["language"] = language
        calls["settings"] = settings
        return TRANSCRIPTION

    def fake_summarize(transcript, language, summary_length, settings):
        calls["summarize"] = (transcript, language, summary_length, settings)
        return SUMMARY

    settings = setup_route(monkeypatch, fake_transcribe, fake_summarize)
    response = client.post(
        "/api/v1/analyze-video",
        data={"summary_length": "detailed", "language": "fr"},
        files={"file": ("clip.mp4", b"video bytes", "video/mp4")},
    )

    assert response.status_code == 200
    assert response.json() == {
        "success": True,
        "data": {
            **TRANSCRIPTION,
            "title": SUMMARY["title"],
            "summary": SUMMARY["summary"],
            "key_points": SUMMARY["key_points"],
            "language": "fr",
        },
    }
    assert calls["video_exists"] is True
    assert calls["language"] == "fr"
    assert calls["summarize"] == (TRANSCRIPTION["transcript"], "fr", analyze_route.SummaryLength.DETAILED, settings)
    assert created_dirs and not Path(created_dirs[0]).exists()


def test_analyze_video_defaults_to_detected_language(monkeypatch):
    received = {}
    setup_route(
        monkeypatch,
        lambda video_path, settings, language: TRANSCRIPTION,
        lambda transcript, language, summary_length, settings: received.update(language=language) or SUMMARY,
    )
    response = client.post(
        "/api/v1/analyze-video",
        data={"summary_length": "short"},
        files={"file": ("clip.mp4", b"video bytes", "video/mp4")},
    )
    assert response.status_code == 200
    assert received["language"] == "en"
    assert response.json()["data"]["language"] == "en"


def test_analyze_video_rejects_invalid_file_and_cleans_temp_dir(monkeypatch):
    created_dirs = track_temp_dirs(monkeypatch)
    setup_route(monkeypatch)
    response = client.post(
        "/api/v1/analyze-video",
        files={"file": ("clip.avi", b"video bytes", "video/x-msvideo")},
    )
    assert response.status_code == 400
    assert created_dirs and not Path(created_dirs[0]).exists()


def test_analyze_video_without_audio_returns_422_and_cleans_up(monkeypatch):
    created_dirs = track_temp_dirs(monkeypatch)

    def no_audio(*args):
        try:
            raise AudioExtractionError("The uploaded file contains no extractable audio")
        except AudioExtractionError as exc:
            raise TranscriptionError("FFmpeg audio extraction failed") from exc

    setup_route(monkeypatch, no_audio, lambda *args: SUMMARY)
    response = client.post(
        "/api/v1/analyze-video",
        files={"file": ("clip.mp4", b"invalid video", "video/mp4")},
    )
    assert response.status_code == 422
    assert "no extractable audio" in response.json()["detail"]
    assert created_dirs and not Path(created_dirs[0]).exists()


def test_analyze_video_transcription_failure_returns_500(monkeypatch):
    setup_route(
        monkeypatch,
        lambda *args: (_ for _ in ()).throw(TranscriptionError("Whisper inference failed")),
        lambda *args: SUMMARY,
    )
    response = client.post(
        "/api/v1/analyze-video",
        files={"file": ("clip.mp4", b"video bytes", "video/mp4")},
    )
    assert response.status_code == 500
    assert response.json() == {"detail": "Transcription could not be completed"}


def test_analyze_video_groq_timeout_returns_504_and_cleans_up(monkeypatch):
    created_dirs = track_temp_dirs(monkeypatch)
    setup_route(
        monkeypatch,
        lambda *args: TRANSCRIPTION,
        lambda *args: (_ for _ in ()).throw(SummarizationTimeoutError("provider timed out")),
    )
    response = client.post(
        "/api/v1/analyze-video",
        files={"file": ("clip.mp4", b"video bytes", "video/mp4")},
    )
    assert response.status_code == 504
    assert created_dirs and not Path(created_dirs[0]).exists()


def test_analyze_video_groq_failure_returns_502(monkeypatch, caplog):
    setup_route(
        monkeypatch,
        lambda *args: TRANSCRIPTION,
        lambda *args: (_ for _ in ()).throw(SummarizationProviderError("provider failed")),
    )
    with caplog.at_level(logging.ERROR):
        response = client.post(
            "/api/v1/analyze-video",
            files={"file": ("clip.mp4", b"video bytes", "video/mp4")},
        )
    assert response.status_code == 502
    assert response.json() == {"detail": "provider failed"}
    assert TRANSCRIPTION["transcript"] not in caplog.text


def test_swagger_documents_multipart_analysis_fields():
    document = client.get("/openapi.json").json()
    operation = document["paths"]["/api/v1/analyze-video"]["post"]
    assert operation["requestBody"]["content"]["multipart/form-data"]
    schema_ref = operation["requestBody"]["content"]["multipart/form-data"]["schema"]["$ref"]
    form_schema = document["components"]["schemas"][schema_ref.rsplit("/", 1)[-1]]
    assert set(form_schema["properties"]) == {"file", "summary_length", "language"}
