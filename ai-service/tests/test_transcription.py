from pathlib import Path
from types import SimpleNamespace
import logging
import shutil
import subprocess

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.routes import transcription as transcription_route
from app.services.video_service import AudioExtractionError, extract_audio
from app.utils.file_handler import FileValidationError, validate_upload

client = TestClient(app, headers={"X-AI-Service-Token": "test-ai-service-token-0123456789abcdef0123456789abcdef"})


def test_rejects_unsupported_extension():
    with pytest.raises(FileValidationError):
        validate_upload(SimpleNamespace(filename="movie.avi", content_type="video/x-msvideo"))


def test_rejects_mismatched_content_type():
    with pytest.raises(FileValidationError):
        validate_upload(SimpleNamespace(filename="movie.mp4", content_type="text/plain"))


def test_missing_ffmpeg_is_reported(tmp_path, caplog):
    with caplog.at_level(logging.ERROR), pytest.raises(AudioExtractionError, match="FFmpeg"):
        extract_audio(tmp_path / "video.mp4", tmp_path / "audio.wav", "missing-ffmpeg-binary")
    assert "FFmpeg audio extraction failed" in caplog.text


def test_ffmpeg_nonzero_exit_is_reported(monkeypatch, tmp_path, caplog):
    monkeypatch.setattr(
        "app.services.video_service.subprocess.run",
        lambda *args, **kwargs: subprocess.CompletedProcess(args[0], 1, "", "invalid media"),
    )
    with caplog.at_level(logging.ERROR), pytest.raises(AudioExtractionError, match="invalid"):
        extract_audio(tmp_path / "video.mp4", tmp_path / "audio.wav")
    assert "FFmpeg audio extraction failed" in caplog.text


def test_successful_audio_extraction_with_sample(tmp_path):
    sample = Path(__file__).resolve().parents[2] / "sample-5s-720p.mp4"
    assert sample.is_file(), f"sample fixture missing: {sample}"
    audio = tmp_path / "audio.wav"
    duration = extract_audio(sample, audio)
    assert audio.is_file()
    assert 4.0 <= duration <= 6.0


def test_transcription_response_structure(monkeypatch):
    def fake_transcribe(video_path, settings):
        return {
            "language": "en", "duration": 2.5, "transcript": "Hello world",
            "segments": [{"start": 0.0, "end": 2.5, "text": "Hello world"}],
        }

    monkeypatch.setattr(transcription_route, "transcribe_video", fake_transcribe)
    response = client.post("/api/v1/transcribe", files={"file": ("clip.mp4", b"video", "video/mp4")})
    assert response.status_code == 200
    assert response.json() == {"success": True, "data": {
        "language": "en", "duration": 2.5, "transcript": "Hello world",
        "segments": [{"start": 0.0, "end": 2.5, "text": "Hello world"}],
    }}


def test_successful_transcription_consumes_mocked_segment_generator(monkeypatch, tmp_path):
    from app.config import get_settings
    from app.services import transcription_service

    class FakeModel:
        def transcribe(self, audio_path, **kwargs):
            assert audio_path == str(tmp_path / "audio.wav")
            assert kwargs == {"beam_size": 1, "vad_filter": True}

            def segments():
                yield SimpleNamespace(start=0.0, end=1.25, text=" Hello")
                yield SimpleNamespace(start=1.25, end=2.5, text=" world ")

            return segments(), SimpleNamespace(language="en")

    monkeypatch.setattr(transcription_service, "extract_audio", lambda *args: 2.5)
    monkeypatch.setattr(transcription_service, "get_model", lambda settings: FakeModel())
    result = transcription_service.transcribe_video(tmp_path / "upload", get_settings())
    assert result == {
        "language": "en",
        "duration": 2.5,
        "transcript": "Hello world",
        "segments": [
            {"start": 0.0, "end": 1.25, "text": "Hello"},
            {"start": 1.25, "end": 2.5, "text": "world"},
        ],
    }


def test_transcription_passes_optional_language_to_whisper(monkeypatch, tmp_path):
    from app.config import get_settings
    from app.services import transcription_service

    class LanguageModel:
        def transcribe(self, audio_path, **kwargs):
            assert kwargs == {"beam_size": 1, "vad_filter": True, "language": "fr"}
            return iter(()), SimpleNamespace(language="fr")

    monkeypatch.setattr(transcription_service, "extract_audio", lambda *args: 1.0)
    monkeypatch.setattr(transcription_service, "get_model", lambda settings: LanguageModel())
    result = transcription_service.transcribe_video(tmp_path / "upload", get_settings(), "fr")
    assert result["language"] == "fr"


def test_invalid_media_returns_422(monkeypatch):
    def fail(*args, **kwargs):
        raise AudioExtractionError("The uploaded file is invalid")

    monkeypatch.setattr(transcription_route, "transcribe_video", fail)
    response = client.post("/api/v1/transcribe", files={"file": ("clip.mp4", b"not a video", "video/mp4")})
    assert response.status_code == 422


def test_validation_failure_is_logged_and_response_is_safe(caplog):
    with caplog.at_level(logging.ERROR):
        response = client.post(
            "/api/v1/transcribe",
            files={"file": ("secret-path.avi", b"video", "video/x-msvideo")},
        )
    assert response.status_code == 400
    assert "File validation failed" in caplog.text
    assert "Traceback" in caplog.text
    assert "secret-path" not in response.text


def test_model_initialization_failure_is_logged_with_traceback(monkeypatch, caplog):
    from app.services import transcription_service
    from app.config import get_settings

    transcription_service._model = None

    def fail_model(*args, **kwargs):
        raise RuntimeError("private model cache path")

    monkeypatch.setattr(transcription_service, "WhisperModel", fail_model)
    with caplog.at_level(logging.ERROR), pytest.raises(transcription_service.TranscriptionError):
        transcription_service.get_model(get_settings())
    assert "Whisper model initialization failed" in caplog.text
    assert "Traceback" in caplog.text
    assert "private model cache path" in caplog.text


def test_inference_failure_is_logged_and_api_response_is_sanitized(monkeypatch, tmp_path, caplog):
    from app.config import get_settings
    from app.services import transcription_service

    class BrokenModel:
        def transcribe(self, *args, **kwargs):
            raise RuntimeError("private file path C:\\secret\\audio.wav")

    monkeypatch.setattr(transcription_service, "extract_audio", lambda *args: 1.0)
    monkeypatch.setattr(transcription_service, "get_model", lambda settings: BrokenModel())
    with caplog.at_level(logging.ERROR), pytest.raises(transcription_service.TranscriptionError):
        transcription_service.transcribe_video(tmp_path / "upload", get_settings())
    assert "Whisper inference failed" in caplog.text
    assert "Traceback" in caplog.text

    monkeypatch.setattr(
        transcription_route,
        "transcribe_video",
        lambda *args: (_ for _ in ()).throw(transcription_service.TranscriptionError("private file path")),
    )
    response = client.post("/api/v1/transcribe", files={"file": ("clip.mp4", b"video", "video/mp4")})
    assert response.status_code == 500
    assert response.json() == {"detail": "Transcription could not be completed"}
    assert "private file path" not in response.text


def test_cleanup_failure_is_logged_and_client_response_is_safe(monkeypatch, caplog):
    original_rmtree = shutil.rmtree
    removed_paths = []

    def fail_cleanup(path, *args, **kwargs):
        removed_paths.append(path)
        raise OSError("private temporary path")

    monkeypatch.setattr(transcription_route.shutil, "rmtree", fail_cleanup)
    monkeypatch.setattr(
        transcription_route,
        "transcribe_video",
        lambda *args: {
            "language": "en", "duration": 1.0, "transcript": "ok", "segments": [],
        },
    )
    try:
        with caplog.at_level(logging.ERROR):
            response = client.post("/api/v1/transcribe", files={"file": ("clip.mp4", b"video", "video/mp4")})
        assert response.status_code == 500
        assert response.json() == {"detail": "Request cleanup could not be completed"}
        assert "Temporary file cleanup failed" in caplog.text
        assert "Traceback" in caplog.text
    finally:
        monkeypatch.setattr(transcription_route.shutil, "rmtree", original_rmtree)
        for path in removed_paths:
            original_rmtree(path, ignore_errors=True)
