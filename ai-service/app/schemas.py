from enum import Enum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class SummaryLength(str, Enum):
    SHORT = "short"
    MEDIUM = "medium"
    DETAILED = "detailed"


class SummarizeRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "transcript": "The video explains how solar panels convert sunlight into electricity...",
                    "language": "en",
                    "summary_length": "medium",
                }
            ]
        }
    )

    transcript: str = Field(
        min_length=1,
        max_length=500_000,
        description="Transcript text to summarize. Transcript contents are not logged.",
    )
    language: str = Field(default="en", min_length=2, max_length=35)
    summary_length: SummaryLength = SummaryLength.MEDIUM

    @field_validator("transcript")
    @classmethod
    def transcript_must_contain_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Transcript must contain non-whitespace text")
        return value.strip()


class AnswerQuestionContext(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    summary: str | None = Field(default=None, max_length=3_000)
    key_points: list[Annotated[str, Field(min_length=1, max_length=500)]] = Field(
        default_factory=list,
        max_length=10,
    )


class QuestionConversationMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=1_000)

    @field_validator("content")
    @classmethod
    def message_must_contain_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Conversation messages must contain non-whitespace text")
        return value.strip()


class AnswerQuestionRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "transcript": "The speaker explains that solar panels convert sunlight into electricity.",
                    "question": "How do solar panels make electricity?",
                    "language": "en",
                    "video_context": {
                        "title": "How Solar Panels Work",
                        "summary": "The video explains how photovoltaic cells produce electricity.",
                        "key_points": ["Photovoltaic cells convert sunlight into electrical current."],
                    },
                    "conversation": [
                        {"role": "user", "content": "What does the speaker say about solar panels?"},
                        {"role": "assistant", "content": "The speaker says they convert sunlight into electricity."},
                    ],
                }
            ]
        }
    )

    transcript: str = Field(
        min_length=1,
        max_length=500_000,
        description="Previously saved transcript text. Transcript contents are not logged.",
    )
    question: str = Field(
        min_length=1,
        max_length=1_000,
        description="Question to answer using only the supplied transcript.",
    )
    language: str = Field(default="en", min_length=2, max_length=35)
    video_context: AnswerQuestionContext | None = None
    conversation: list[QuestionConversationMessage] = Field(default_factory=list, max_length=20)

    @field_validator("transcript")
    @classmethod
    def transcript_must_contain_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Transcript must contain non-whitespace text")
        return value.strip()

    @field_validator("question")
    @classmethod
    def question_must_contain_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Question must contain non-whitespace text")
        return value.strip()


class SummaryContent(BaseModel):
    title: str = Field(min_length=1)
    summary: str = Field(min_length=1)
    key_points: list[str] = Field(min_length=1)


class SummaryData(SummaryContent):
    language: str


class TranscriptSegment(BaseModel):
    start: float
    end: float
    text: str


class AnalyzeVideoData(SummaryData):
    transcript: str
    segments: list[TranscriptSegment]
    duration: float


class AnalyzeVideoResponse(BaseModel):
    success: bool = True
    data: AnalyzeVideoData


class SummarizeResponse(BaseModel):
    success: bool = True
    data: SummaryData

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "success": True,
                    "data": {
                        "title": "How Solar Panels Generate Electricity",
                        "summary": "The video describes how photovoltaic cells turn sunlight into electrical energy.",
                        "key_points": [
                            "Photovoltaic cells absorb sunlight.",
                            "The cells convert light into electrical current.",
                            "An inverter makes the electricity usable by appliances.",
                        ],
                        "language": "en",
                    },
                }
            ]
        }
    )


class AnswerQuestionData(BaseModel):
    answer: str = Field(min_length=1)
    language: str


class AnswerQuestionResponse(BaseModel):
    success: bool = True
    data: AnswerQuestionData

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "success": True,
                    "data": {
                        "answer": "The speaker says solar panels convert sunlight into electricity.",
                        "language": "en",
                    },
                }
            ]
        }
    )


class ErrorResponse(BaseModel):
    detail: str
