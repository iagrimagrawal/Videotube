import logging
from pathlib import Path

from fastapi import UploadFile

ALLOWED_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm"}
ALLOWED_CONTENT_TYPES = {
    "video/mp4", "video/quicktime", "video/x-matroska", "video/webm", "application/octet-stream",
}
CHUNK_SIZE = 1024 * 1024
logger = logging.getLogger(__name__)


class FileValidationError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


def validate_upload(file: UploadFile) -> None:
    logger.info("File validation stage started")
    try:
        suffix = Path(file.filename or "").suffix.lower()
        if suffix not in ALLOWED_EXTENSIONS:
            raise FileValidationError("Unsupported file extension. Use MP4, MOV, MKV, or WEBM.")
        if file.content_type and file.content_type.lower() not in ALLOWED_CONTENT_TYPES:
            raise FileValidationError("Unsupported video content type.")
    except Exception:
        logger.exception("File validation stage failed")
        raise
    logger.info("File validation stage completed")


async def save_upload(file: UploadFile, destination: Path, max_bytes: int) -> int:
    validate_upload(file)
    size = 0
    logger.info("Upload save stage started")
    try:
        with destination.open("wb") as output:
            while chunk := await file.read(CHUNK_SIZE):
                size += len(chunk)
                if size > max_bytes:
                    raise FileValidationError("Upload exceeds the configured size limit.", 413)
                output.write(chunk)
    except Exception:
        logger.exception("Upload save stage failed")
        destination.unlink(missing_ok=True)
        raise
    if size == 0:
        destination.unlink(missing_ok=True)
        raise FileValidationError("Uploaded file is empty.")
    logger.info("Upload save stage completed")
    return size
