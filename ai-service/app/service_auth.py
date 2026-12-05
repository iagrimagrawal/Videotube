"""Service-to-service authentication for internal AI endpoints."""

import hmac

from fastapi import HTTPException, Security
from fastapi.security import APIKeyHeader

from app.config import get_settings

AI_SERVICE_TOKEN_HEADER = "X-AI-Service-Token"
MIN_AI_SERVICE_TOKEN_LENGTH = 32

ai_service_token_header = APIKeyHeader(
    name=AI_SERVICE_TOKEN_HEADER,
    scheme_name="AIServiceToken",
    description="Shared service token configured between Express and FastAPI.",
    auto_error=False,
)


async def verify_ai_service_token(
    provided_token: str | None = Security(ai_service_token_header),
) -> None:
    configured_token = (get_settings().ai_service_token or "").strip()
    if len(configured_token) < MIN_AI_SERVICE_TOKEN_LENGTH:
        raise HTTPException(status_code=503, detail="AI service authentication is not configured")
    if not provided_token:
        raise HTTPException(status_code=401, detail="AI service token is required")
    if not hmac.compare_digest(provided_token.encode("utf-8"), configured_token.encode("utf-8")):
        raise HTTPException(status_code=403, detail="AI service token is invalid")
