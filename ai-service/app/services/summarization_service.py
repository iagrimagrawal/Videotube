"""Transcript-only summarization using Groq's OpenAI-compatible chat API."""

import json
import logging
from collections.abc import Sequence

from openai import APIError, APIStatusError, APITimeoutError, OpenAI, RateLimitError
from pydantic import ValidationError

from app.config import Settings
from app.schemas import SummaryContent, SummaryLength

logger = logging.getLogger(__name__)
CHUNK_CHAR_LIMIT = 12_000


class SummarizationError(Exception):
    """Base class for safe-to-map summarization failures."""


class SummarizationConfigurationError(SummarizationError):
    pass


class SummarizationTimeoutError(SummarizationError):
    pass


class SummarizationRateLimitError(SummarizationError):
    pass


class SummarizationProviderError(SummarizationError):
    pass


_LENGTH_GUIDANCE = {
    SummaryLength.SHORT: "Write a concise summary of 2-3 sentences and 3-5 key points.",
    SummaryLength.MEDIUM: "Write a clear summary of 1-3 short paragraphs and 4-7 key points.",
    SummaryLength.DETAILED: "Write a thorough, organized summary of 4-7 paragraphs and 6-10 key points.",
}
_GROQ_DEFAULT_BASE_URL = "https://api.groq.com/openai/v1"


def _create_llm_client(settings: Settings) -> OpenAI:
    """Build the selected OpenAI-compatible provider client in one provider-specific seam."""
    provider = settings.llm_provider.strip().lower()
    if provider != "groq":
        raise SummarizationConfigurationError("The configured LLM provider is not supported")
    if not settings.groq_api_key or not settings.groq_api_key.strip():
        raise SummarizationConfigurationError("Groq API credentials are not configured")
    if not settings.groq_model or not settings.groq_model.strip():
        raise SummarizationConfigurationError("Groq model is not configured")

    return OpenAI(
        api_key=settings.groq_api_key,
        base_url=(settings.groq_base_url or _GROQ_DEFAULT_BASE_URL).strip(),
        timeout=settings.groq_timeout_seconds,
    )


def _split_text(text: str, limit: int = CHUNK_CHAR_LIMIT) -> list[str]:
    """Split on word boundaries while keeping each provider input within a safe size."""
    chunks: list[str] = []
    current_words: list[str] = []
    current_length = 0
    for word in text.split():
        if len(word) > limit:
            if current_words:
                chunks.append(" ".join(current_words))
                current_words, current_length = [], 0
            for offset in range(0, len(word), limit):
                chunks.append(word[offset : offset + limit])
            continue
        extra = len(word) + (1 if current_words else 0)
        if current_length + extra > limit:
            chunks.append(" ".join(current_words))
            current_words, current_length = [word], len(word)
        else:
            current_words.append(word)
            current_length += extra
    if current_words:
        chunks.append(" ".join(current_words))
    return chunks


def _messages(source_text: str, language: str, length: SummaryLength, intermediate: bool) -> list[dict[str, str]]:
    if intermediate:
        task = (
            "Create compact notes for hierarchical summarization. Return a short factual summary and the most "
            "important key points. Do not produce a final video title."
        )
    else:
        task = (
            "Create the final video title and a readable summary covering the main topic, important points, "
            "key information, and the video's conclusion. "
            f"{_LENGTH_GUIDANCE[length]}"
        )
    return [
        {
            "role": "system",
            "content": (
                "You summarize video transcripts. Use only information explicitly supported by the supplied "
                "transcript or notes. Do not infer missing facts, add outside knowledge, or fabricate details. "
                "Return a JSON object with string fields title and summary and an array-of-strings field key_points. "
                "Write all output in the requested language."
            ),
        },
        {
            "role": "user",
            "content": f"Requested language: {language}\nTask: {task}\nTranscript or notes:\n{source_text}",
        },
    ]


def _request_summary(client: OpenAI, model: str, source_text: str, language: str, length: SummaryLength, intermediate: bool) -> SummaryContent:
    logger.info("LLM summary request started (intermediate=%s, input_chars=%d)", intermediate, len(source_text))
    try:
        completion = client.chat.completions.create(
            model=model,
            messages=_messages(source_text, language, length, intermediate),
            response_format={"type": "json_object"},
            temperature=0.2,
            max_tokens=1500,
        )
        content = completion.choices[0].message.content
        if not content:
            raise ValueError("Provider returned an empty completion")
        result = SummaryContent.model_validate(json.loads(content))
    except (APITimeoutError, TimeoutError) as exc:
        logger.exception("LLM summary request timed out")
        raise SummarizationTimeoutError("The summarization provider timed out") from exc
    except RateLimitError as exc:
        logger.exception("Groq rate limit reached")
        raise SummarizationRateLimitError("The Groq rate limit was reached; retry later") from exc
    except APIStatusError as exc:
        if exc.status_code in (400, 404):
            logger.exception("Groq rejected the configured model or request")
            raise SummarizationConfigurationError("The configured Groq model or request is invalid") from exc
        logger.exception("LLM provider returned an unsuccessful status")
        raise SummarizationProviderError("The summarization provider request failed") from exc
    except APIError as exc:
        logger.exception("LLM provider request failed")
        raise SummarizationProviderError("The summarization provider request failed") from exc
    except (json.JSONDecodeError, ValidationError, IndexError, AttributeError, TypeError, ValueError) as exc:
        logger.exception("LLM provider returned an invalid summary response")
        raise SummarizationProviderError("The summarization provider returned an invalid response") from exc
    except Exception as exc:
        logger.exception("Unexpected LLM summarization failure")
        raise SummarizationProviderError("The summarization provider request failed") from exc
    logger.info("LLM summary request completed (key_points=%d)", len(result.key_points))
    return result


def _notes_text(summaries: Sequence[SummaryContent]) -> str:
    return "\n".join(
        f"Summary: {item.summary}\nKey points:\n" + "\n".join(f"- {point}" for point in item.key_points)
        for item in summaries
    )


def summarize_transcript(
    transcript: str,
    language: str,
    summary_length: SummaryLength,
    settings: Settings,
) -> dict:
    logger.info(
        "Transcript summarization started (provider=%s, input_chars=%d, length=%s)",
        settings.llm_provider, len(transcript), summary_length.value,
    )
    try:
        client = _create_llm_client(settings)
    except SummarizationConfigurationError:
        raise
    except Exception as exc:
        logger.exception("LLM provider client initialization failed")
        raise SummarizationProviderError("The summarization provider client could not be initialized") from exc

    try:
        if len(transcript) <= CHUNK_CHAR_LIMIT:
            result = _request_summary(client, settings.groq_model, transcript, language, summary_length, False)
        else:
            logger.info("Long transcript chunking started")
            chunks = _split_text(transcript)
            logger.info("Long transcript split into %d chunks", len(chunks))
            notes = [
                _request_summary(client, settings.groq_model, chunk, language, summary_length, True)
                for chunk in chunks
            ]
            reduction_levels = 0
            while len(_notes_text(notes)) > CHUNK_CHAR_LIMIT:
                reduction_levels += 1
                if reduction_levels > 8:
                    raise SummarizationProviderError("The transcript summary could not be reduced to a safe size")
                note_chunks = _split_text(_notes_text(notes))
                notes = [
                    _request_summary(client, settings.groq_model, note_chunk, language, summary_length, True)
                    for note_chunk in note_chunks
                ]
            logger.info("Hierarchical transcript reduction completed")
            result = _request_summary(client, settings.groq_model, _notes_text(notes), language, summary_length, False)
    except SummarizationError:
        raise
    except Exception as exc:
        logger.exception("Transcript summarization failed")
        raise SummarizationProviderError("The transcript could not be summarized") from exc

    logger.info("Transcript summarization completed")
    return {
        "title": result.title,
        "summary": result.summary,
        "key_points": result.key_points,
        "language": language,
    }
