from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_does_not_load_model(monkeypatch):
    from app.services import transcription_service

    def unexpected_load(*args, **kwargs):
        raise AssertionError("health check must not load Whisper")

    monkeypatch.setattr(transcription_service, "get_model", unexpected_load)
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "healthy", "service": "VideoTube AI", "version": "1.0.0"}
