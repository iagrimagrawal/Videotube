import logging

from fastapi import APIRouter, Depends, HTTPException
from starlette.concurrency import run_in_threadpool

from app.config import get_settings
from app.schemas import ErrorResponse, SummarizeRequest, SummarizeResponse
from app.service_auth import verify_ai_service_token
from app.services.summarization_service import (
    SummarizationConfigurationError,
    SummarizationProviderError,
    SummarizationRateLimitError,
    SummarizationTimeoutError,
    summarize_transcript,
)

router = APIRouter(tags=["summarization"], dependencies=[Depends(verify_ai_service_token)])
logger = logging.getLogger(__name__)


@router.post(
    "/summarize",
    response_model=SummarizeResponse,
    responses={
        503: {"model": ErrorResponse, "description": "Summarization provider configuration is missing or invalid"},
        504: {"model": ErrorResponse, "description": "Summarization provider timed out"},
        429: {"model": ErrorResponse, "description": "Groq rate limit reached; retry later"},
        502: {"model": ErrorResponse, "description": "Summarization provider failed"},
    },
    summary="Summarize a video transcript",
    description=(
        "Generate a transcript-grounded title, summary, and key points. Long transcripts are summarized in "
        "chunks and combined hierarchically. No video upload or Whisper transcription is performed by this endpoint."
    ),
)
async def summarize(request: SummarizeRequest) -> SummarizeResponse:
    logger.info(
        "Summarization request received (transcript_chars=%d, language=%s, length=%s)",
        len(request.transcript), request.language, request.summary_length.value,
    )
    try:
        data = await run_in_threadpool(
            summarize_transcript,
            request.transcript,
            request.language,
            request.summary_length,
            get_settings(),
        )
    except SummarizationConfigurationError as exc:
        logger.exception("Summarization configuration failure")
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except SummarizationTimeoutError as exc:
        logger.exception("Summarization request timed out")
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except SummarizationRateLimitError as exc:
        logger.exception("Groq rate limit reached")
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except SummarizationProviderError as exc:
        logger.exception("Summarization provider failure")
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return SummarizeResponse(success=True, data=data)
