from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import get_settings
from app.routes.health import router as health_router
from app.routes.analyze_video import router as analyze_video_router
from app.routes.answer_question import router as answer_question_router
from app.routes.summarization import router as summarization_router
from app.routes.transcription import router as transcription_router

settings = get_settings()
app = FastAPI(title=settings.service_name, version=settings.service_version)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-AI-Service-Token"],
)
app.include_router(health_router)
app.include_router(transcription_router, prefix="/api/v1")
app.include_router(summarization_router, prefix="/api/v1")
app.include_router(analyze_video_router, prefix="/api/v1")
app.include_router(answer_question_router, prefix="/api/v1")
