import pytest

from app.config import get_settings

TEST_AI_SERVICE_TOKEN = "test-ai-service-token-0123456789abcdef0123456789abcdef"


@pytest.fixture(autouse=True)
def configure_ai_service_auth(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_TOKEN", TEST_AI_SERVICE_TOKEN)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()
