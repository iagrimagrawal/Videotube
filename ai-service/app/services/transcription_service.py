import logging
from pathlib import Path
from threading import Lock

from faster_whisper import WhisperModel

from app.config import Settings
from app.services.video_service import extract_audio

_model: WhisperModel | None = None
_model_lock = Lock()
logger = logging.getLogger(__name__)


class TranscriptionError(Exception):
    """Raised when inference cannot complete."""


def get_model(settings: Settings) -> WhisperModel:
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                logger.info("Whisper model initialization stage started (model=%s, device=%s, compute_type=%s)", settings.whisper_model, settings.whisper_device, settings.whisper_compute_type)
                try:
                    _model = WhisperModel(
                        settings.whisper_model,
                        device=settings.whisper_device,
                        compute_type=settings.whisper_compute_type,
                    )
                except Exception as exc:
                    logger.exception("Whisper model initialization failed")
                    raise TranscriptionError("Whisper model initialization failed") from exc
                logger.info("Whisper model initialization stage completed")
    else:
        logger.info("Whisper model initialization stage completed (reusing loaded model)")
    return _model


def transcribe_video(video_path: Path, settings: Settings, language: str | None = None) -> dict:
    audio_path = video_path.with_name("audio.wav")
    logger.info("FFmpeg audio extraction stage started")
    try:
        duration = extract_audio(video_path, audio_path, settings.ffmpeg_binary)
    except Exception as exc:
        logger.exception("FFmpeg audio extraction failed")
        raise TranscriptionError("FFmpeg audio extraction failed") from exc
    logger.info("FFmpeg audio extraction stage completed")

    try:
        logger.info("Whisper model initialization stage started")
        model = get_model(settings)
    except Exception as exc:
        # get_model logs the original exception with its traceback; this adds stage context here.
        logger.exception("Whisper model initialization stage failed")
        raise TranscriptionError("Whisper model initialization failed") from exc

    try:
        logger.info("Whisper inference stage started")
        transcription_options = {"beam_size": 1, "vad_filter": True}
        if language:
            transcription_options["language"] = language
        segments_iter, info = model.transcribe(str(audio_path), **transcription_options)
        segments = [{"start": float(item.start), "end": float(item.end), "text": item.text.strip()} for item in segments_iter]
    except Exception as exc:
        logger.exception("Whisper inference failed")
        raise TranscriptionError("Whisper inference failed") from exc
    logger.info("Whisper inference stage completed (segments=%d)", len(segments))
    logger.info("Transcription response assembly stage started")
    response_data = {
        "language": info.language,
        "duration": float(duration),
        "transcript": " ".join(item["text"] for item in segments).strip(),
        "segments": segments,
    }
    logger.info("Transcription response assembly stage completed")
    return response_data
