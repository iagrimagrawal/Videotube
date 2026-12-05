import logging
import shutil
import sys
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from app.config import get_settings
from app.services.transcription_service import TranscriptionError, transcribe_video
from app.services.video_service import AudioExtractionError
from app.service_auth import verify_ai_service_token
from app.utils.file_handler import FileValidationError, save_upload

router = APIRouter(tags=["transcription"], dependencies=[Depends(verify_ai_service_token)])
logger = logging.getLogger(__name__)


@router.post("/transcribe")
async def transcribe(file: UploadFile = File(...)) -> dict:
    settings = get_settings()
    logger.info("Transcription request temporary directory setup started")
    temp_dir = Path(tempfile.mkdtemp(prefix="videotube-ai-"))
    logger.info("Transcription request temporary directory setup completed")
    video_path = temp_dir / "upload"
    try:
        try:
            await save_upload(file, video_path, max_bytes=settings.max_upload_bytes)
        except FileValidationError as exc:
            logger.exception("File validation failed")
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("File validation or upload saving failed")
            raise HTTPException(status_code=500, detail="The uploaded file could not be processed") from exc

        try:
            logger.info("Video transcription processing stage started")
            data = await run_in_threadpool(transcribe_video, video_path, settings)
        except TranscriptionError as exc:
            if isinstance(exc.__cause__, AudioExtractionError):
                raise HTTPException(status_code=422, detail=str(exc.__cause__)) from exc
            raise HTTPException(status_code=500, detail="Transcription could not be completed") from exc
        except AudioExtractionError as exc:
            logger.exception("FFmpeg audio extraction failed")
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Unexpected transcription request failure")
            raise HTTPException(status_code=500, detail="Transcription could not be completed") from exc

        logger.info("Video transcription processing stage completed")
        logger.info("API response serialization stage started")
        response_data = {"success": True, "data": data}
        logger.info("API response serialization stage completed")
        return response_data
    finally:
        active_error = sys.exc_info()[0] is not None
        cleanup_failed = False
        logger.info("Temporary file cleanup stage started")
        try:
            await file.close()
        except Exception:
            logger.exception("Temporary upload handle cleanup failed")
            cleanup_failed = True
        try:
            shutil.rmtree(temp_dir)
        except Exception:
            logger.exception("Temporary file cleanup failed")
            cleanup_failed = True
        if cleanup_failed and not active_error:
            raise HTTPException(status_code=500, detail="Request cleanup could not be completed")
        if not cleanup_failed:
            logger.info("Temporary file cleanup stage completed")
