import logging
import subprocess
from pathlib import Path


class AudioExtractionError(Exception):
    """Raised when FFmpeg cannot extract a valid audio stream."""


logger = logging.getLogger(__name__)


def extract_audio(video_path: Path, audio_path: Path, ffmpeg_binary: str = "ffmpeg") -> float:
    logger.info("FFmpeg audio extraction stage started (executable=%s)", ffmpeg_binary)
    command = [
        ffmpeg_binary, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
        "-i", str(video_path), "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", str(audio_path),
    ]
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=False, timeout=60 * 60)
    except FileNotFoundError as exc:
        logger.exception("FFmpeg audio extraction failed: executable not found")
        raise AudioExtractionError("FFmpeg is not installed or is not available on PATH") from exc
    except subprocess.TimeoutExpired as exc:
        logger.exception("FFmpeg audio extraction timed out")
        raise AudioExtractionError("Audio extraction timed out") from exc
    if result.returncode != 0 or not audio_path.is_file():
        try:
            raise AudioExtractionError("The uploaded file is invalid or contains no extractable audio")
        except AudioExtractionError:
            logger.exception("FFmpeg audio extraction failed with exit code %s", result.returncode)
            raise
    try:
        duration = probe_duration(video_path, ffmpeg_binary)
    except AudioExtractionError:
        logger.exception("FFmpeg media duration probe failed")
        raise
    logger.info("FFmpeg audio extraction stage completed (duration=%.3f seconds)", duration)
    return duration


def probe_duration(video_path: Path, ffmpeg_binary: str = "ffmpeg") -> float:
    # FFmpeg's input metadata is sufficient for a best-effort duration without adding ffprobe.
    command = [ffmpeg_binary, "-hide_banner", "-i", str(video_path)]
    logger.info("FFmpeg duration probe stage started (executable=%s)", ffmpeg_binary)
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=False, timeout=30)
    except (FileNotFoundError, subprocess.TimeoutExpired) as exc:
        logger.exception("FFmpeg media duration probe failed")
        raise AudioExtractionError("Unable to read media duration") from exc
    import re

    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", result.stderr)
    if not match:
        logger.error("FFmpeg media duration probe did not return a readable duration")
        raise AudioExtractionError("Unable to read media duration")
    hours, minutes, seconds = match.groups()
    duration = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    logger.info("FFmpeg duration probe stage completed (duration=%.3f seconds)", duration)
    return duration
