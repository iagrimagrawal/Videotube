"""Combined video transcription and transcript summarization endpoint."""

import logging
import shutil
import sys
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from app.config import get_settings
from app.schemas import (
    AnalyzeVideoResponse,
    ErrorResponse,
    SummaryLength,
)
from app.services.summarization_service import (
    SummarizationConfigurationError,
    SummarizationProviderError,
    SummarizationRateLimitError,
    SummarizationTimeoutError,
    summarize_transcript,
)
from app.services.transcription_service import TranscriptionError, transcribe_video
from app.services.video_service import AudioExtractionError
from app.service_auth import verify_ai_service_token
from app.utils.file_handler import FileValidationError, save_upload

router = APIRouter(tags=["video analysis"], dependencies=[Depends(verify_ai_service_token)])
logger = logging.getLogger(__name__)


@router.post(
    "/analyze-video",
    response_model=AnalyzeVideoResponse,
    responses={
        400: {"model": ErrorResponse, "description": "Invalid video upload"},
        413: {"model": ErrorResponse, "description": "Video exceeds the configured upload size"},
        422: {"model": ErrorResponse, "description": "Video is invalid or has no extractable audio"},
        429: {"model": ErrorResponse, "description": "Groq rate limit reached; retry later"},
        500: {"model": ErrorResponse, "description": "Transcription failed"},
        502: {"model": ErrorResponse, "description": "Summarization provider failed"},
        503: {"model": ErrorResponse, "description": "Summarization provider configuration is missing or invalid"},
        504: {"model": ErrorResponse, "description": "Summarization provider timed out"},
    },
    summary="Transcribe and summarize a video",
    description=(
        "Upload a video to extract its audio with FFmpeg, transcribe it with Faster-Whisper, and summarize "
        "the transcript with the configured Groq-compatible LLM. Returns the transcript, timestamped segments, "
        "summary, title, key points, language, and duration."
    ),
)
async def analyze_video(
    file: UploadFile = File(..., description="MP4, MOV, MKV, or WEBM video file"),
    summary_length: SummaryLength = Form(SummaryLength.MEDIUM),
    language: str | None = Form(default=None, min_length=2, max_length=35),
) -> AnalyzeVideoResponse:
    settings = get_settings()
    if language is not None:
        language = language.strip()
        if not language:
            raise HTTPException(status_code=422, detail="Language preference must not be blank")
    temp_dir = Path(tempfile.mkdtemp(prefix="videotube-analysis-"))
    video_path = temp_dir / "upload"
    logger.info("Video analysis started (summary_length=%s, language_preference=%s)", summary_length.value, language or "auto")

    try:
        try:
            await save_upload(file, video_path, max_bytes=settings.max_upload_bytes)
        except FileValidationError as exc:
            logger.exception("Video analysis file validation failed")
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Video analysis upload could not be saved")
            raise HTTPException(status_code=500, detail="The uploaded video could not be processed") from exc

        try:
            logger.info("Video analysis transcription stage started")
            transcription = await run_in_threadpool(transcribe_video, video_path, settings, language)
            logger.info("Video analysis transcription stage completed")
        except TranscriptionError as exc:
            if isinstance(exc.__cause__, AudioExtractionError):
                raise HTTPException(status_code=422, detail=str(exc.__cause__)) from exc
            raise HTTPException(status_code=500, detail="Transcription could not be completed") from exc
        except AudioExtractionError as exc:
            logger.exception("Video analysis audio extraction failed")
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Unexpected video analysis transcription failure")
            raise HTTPException(status_code=500, detail="Transcription could not be completed") from exc

        summary_language = language or transcription["language"]
        try:
            logger.info("Video analysis summarization stage started (language=%s, length=%s)", summary_language, summary_length.value)
            summary = await run_in_threadpool(
                summarize_transcript,
                transcription["transcript"],
                summary_language,
                summary_length,
                settings,
            )
            logger.info("Video analysis summarization stage completed")
        except SummarizationConfigurationError as exc:
            logger.exception("Video analysis summarization configuration failure")
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except SummarizationTimeoutError as exc:
            logger.exception("Video analysis Groq request timed out")
            raise HTTPException(status_code=504, detail=str(exc)) from exc
        except SummarizationRateLimitError as exc:
            logger.exception("Video analysis Groq rate limit reached")
            raise HTTPException(status_code=429, detail=str(exc)) from exc
        except SummarizationProviderError as exc:
            logger.exception("Video analysis summarization provider failure")
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Unexpected video analysis summarization failure")
            raise HTTPException(status_code=502, detail="The transcript could not be summarized") from exc

        response_data = {
            "success": True,
            "data": {
                "transcript": transcription["transcript"],
                "segments": transcription["segments"],
                "duration": transcription["duration"],
                "language": summary_language,
                "title": summary["title"],
                "summary": summary["summary"],
                "key_points": summary["key_points"],
            },
        }
        logger.info("Video analysis response assembled")
        return AnalyzeVideoResponse.model_validate(response_data)
    finally:
        active_error = sys.exc_info()[0] is not None
        cleanup_failed = False
        logger.info("Video analysis temporary file cleanup started")
        try:
            await file.close()
        except Exception:
            logger.exception("Video analysis upload handle cleanup failed")
            cleanup_failed = True
        try:
            shutil.rmtree(temp_dir)
        except Exception:
            logger.exception("Video analysis temporary file cleanup failed")
            cleanup_failed = True
        if cleanup_failed and not active_error:
            raise HTTPException(status_code=500, detail="Request cleanup could not be completed")
        if not cleanup_failed:
            logger.info("Video analysis temporary file cleanup completed")
