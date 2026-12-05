"""Answer questions using an existing video transcript, without processing video or audio."""

import logging

from fastapi import APIRouter, Depends, HTTPException
from starlette.concurrency import run_in_threadpool

from app.config import get_settings
from app.schemas import AnswerQuestionRequest, AnswerQuestionResponse, ErrorResponse
from app.service_auth import verify_ai_service_token
from app.services.question_answering_service import (
    QuestionAnsweringConfigurationError,
    QuestionAnsweringProviderError,
    QuestionAnsweringRateLimitError,
    QuestionAnsweringTimeoutError,
    answer_transcript_question,
)

router = APIRouter(tags=["video questions"], dependencies=[Depends(verify_ai_service_token)])
logger = logging.getLogger(__name__)


@router.post(
    "/answer-question",
    response_model=AnswerQuestionResponse,
    responses={
        422: {"model": ErrorResponse, "description": "Invalid question or transcript"},
        429: {"model": ErrorResponse, "description": "Groq rate limit reached; retry later"},
        502: {"model": ErrorResponse, "description": "Question-answering provider failed"},
        503: {"model": ErrorResponse, "description": "Question-answering provider configuration is missing or invalid"},
        504: {"model": ErrorResponse, "description": "Question-answering provider timed out"},
    },
    summary="Answer a question about an existing video transcript",
    description=(
        "Answers a question using only the supplied saved transcript. Long transcripts are split into question-aware "
        "chunks; exact transcript excerpts are verified before the final answer is generated. This endpoint does not "
        "upload videos, extract audio, or run transcription."
    ),
)
async def answer_question(request: AnswerQuestionRequest) -> AnswerQuestionResponse:
    logger.info(
        "Video question received (transcript_chars=%d, question_chars=%d, conversation_messages=%d, language=%s)",
        len(request.transcript), len(request.question), len(request.conversation), request.language,
    )
    try:
        data = await run_in_threadpool(
            answer_transcript_question,
            request.transcript,
            request.question,
            request.language,
            get_settings(),
            video_context=request.video_context.model_dump(exclude_none=True) if request.video_context else None,
            conversation=[message.model_dump() for message in request.conversation],
        )
    except QuestionAnsweringConfigurationError as exc:
        logger.exception("Question-answering configuration failure")
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except QuestionAnsweringTimeoutError as exc:
        logger.exception("Question-answering request timed out")
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except QuestionAnsweringRateLimitError as exc:
        logger.exception("Question-answering rate limit reached")
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except QuestionAnsweringProviderError as exc:
        logger.exception("Question-answering provider failure")
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return AnswerQuestionResponse(success=True, data=data)
