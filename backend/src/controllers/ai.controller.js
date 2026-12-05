import mongoose from "mongoose";

import { VideoAnalysis } from "../models/videoAnalysis.model.js";
import { Video } from "../models/video.model.js";
import {
  analyzeVideo as runAIAnalysis,
  answerTranscriptQuestion as runQuestionAnswer,
  AIServiceError,
} from "../services/ai.service.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const SUMMARY_LENGTHS = new Set(["short", "medium", "detailed"]);
const DEFAULT_ANALYSIS_LEASE_MS = 15 * 60 * 1000;

const isOwner = (video, user) => video.owner?.toString() === user?._id?.toString();

const validateVideoId = (videoId) => {
  if (!mongoose.isValidObjectId(videoId)) {
    throw new ApiError(400, "Invalid video id");
  }
};

const validateQuestionConversation = (value) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw new ApiError(400, "conversation must contain no more than 20 messages");
  }

  return value.map((message) => {
    const content = typeof message?.content === "string" ? message.content.trim() : "";
    if (!new Set(["user", "assistant"]).has(message?.role) || !content || Array.from(content).length > 1_000) {
      throw new ApiError(400, "conversation messages must have a valid role and contain 1 to 1000 characters");
    }
    return { role: message.role, content };
  });
};

const publicAnalysis = (analysis) => {
  if (!analysis || (!analysis.status && !analysis.leaseToken && !analysis.leaseExpiresAt)) return analysis;
  const result = typeof analysis.toObject === "function" ? analysis.toObject() : { ...analysis };
  delete result.status;
  delete result.leaseToken;
  delete result.leaseExpiresAt;
  return result;
};

const sendAnalysis = (res, data, message) =>
  res.status(200).json(new ApiResponse(200, publicAnalysis(data), message));

const leaseDuration = () => {
  const download = Number(process.env.AI_VIDEO_DOWNLOAD_TIMEOUT_MS) || 120_000;
  const request = Number(process.env.AI_SERVICE_TIMEOUT_MS) || 600_000;
  const configured = Number(process.env.AI_ANALYSIS_LEASE_MS) || DEFAULT_ANALYSIS_LEASE_MS;
  return Math.max(configured, download + request + 60_000);
};

const acquireAnalysisLease = async (AnalysisModel, videoId, ownerId) => {
  const now = new Date();
  const token = new mongoose.Types.ObjectId().toString();
  const expiresAt = new Date(now.getTime() + leaseDuration());
  const existing = await AnalysisModel.findOne({ video: videoId });

  if (existing && (existing.status === "completed" || existing.status == null)) {
    return { cached: existing };
  }
  if (existing?.status === "processing" && existing.leaseExpiresAt && existing.leaseExpiresAt > now) {
    throw new ApiError(409, "Video analysis is already being processed");
  }

  if (existing) {
    const recovered = await AnalysisModel.findOneAndUpdate(
      {
        _id: existing._id,
        status: "processing",
        $or: [
          { leaseExpiresAt: { $lte: now } },
          { leaseExpiresAt: { $exists: false } },
          { leaseExpiresAt: null },
        ],
      },
      { $set: { owner: ownerId, leaseToken: token, leaseExpiresAt: expiresAt } },
      { new: true },
    );
    if (recovered) return { lock: recovered, token };
    throw new ApiError(409, "Video analysis is already being processed");
  }

  try {
    const lock = await AnalysisModel.create({
      video: videoId,
      owner: ownerId,
      status: "processing",
      leaseToken: token,
      leaseExpiresAt: expiresAt,
    });
    return { lock, token };
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const racedRecord = await AnalysisModel.findOne({ video: videoId });
    if (racedRecord?.status === "completed" || racedRecord?.status == null) return { cached: racedRecord };
    throw new ApiError(409, "Video analysis is already being processed");
  }
};

export function createAIController({
  VideoModel = Video,
  VideoAnalysisModel = VideoAnalysis,
  aiAnalysisService = runAIAnalysis,
  questionAnsweringService = runQuestionAnswer,
} = {}) {
  const analyzeVideo = asyncHandler(async (req, res) => {
    const { videoId } = req.params;
    validateVideoId(videoId);

    const summaryLength = req.body?.summary_length ?? "medium";
    if (!SUMMARY_LENGTHS.has(summaryLength)) {
      throw new ApiError(400, "summary_length must be short, medium, or detailed");
    }
    const language = req.body?.language;
    const normalizedLanguage = typeof language === "string" ? language.trim() : language;
    if (language !== undefined && (typeof normalizedLanguage !== "string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(normalizedLanguage))) {
      throw new ApiError(400, "language must be a valid language code");
    }

    const video = await VideoModel.findById(videoId).select("owner videoFile isPublished");
    if (!video) throw new ApiError(404, "Video not found");
    if (!isOwner(video, req.user)) throw new ApiError(403, "Only the video owner can start AI analysis");

    const lease = await acquireAnalysisLease(VideoAnalysisModel, videoId, video.owner);
    if (lease.cached) return sendAnalysis(res, lease.cached, "Cached video analysis fetched successfully");

    try {
      const analysisData = await aiAnalysisService(video.videoFile, {
        summaryLength,
        language: normalizedLanguage,
      });
      const savedAnalysis = await VideoAnalysisModel.findOneAndUpdate(
        { _id: lease.lock._id, status: "processing", leaseToken: lease.token },
        {
          $set: {
            status: "completed",
            transcript: analysisData.transcript,
            segments: analysisData.segments,
            duration: analysisData.duration,
            language: analysisData.language,
            title: analysisData.title,
            summary: analysisData.summary,
            key_points: analysisData.key_points,
          },
          $unset: { leaseToken: 1, leaseExpiresAt: 1 },
        },
        { new: true, runValidators: true },
      );
      if (!savedAnalysis) throw new ApiError(409, "Video analysis lock expired before completion; retry the request");
      return sendAnalysis(res, savedAnalysis, "Video analyzed successfully");
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof AIServiceError) throw new ApiError(error.statusCode, error.message);
      throw new ApiError(502, "AI service could not analyze this video");
    } finally {
      try {
        await VideoAnalysisModel.deleteOne({ _id: lease.lock._id, status: "processing", leaseToken: lease.token });
      } catch {
        // The lease expiry makes a failed release recoverable after a server/database interruption.
        console.error("Failed to release video analysis lease");
      }
    }
  });

  const getVideoAnalysis = asyncHandler(async (req, res) => {
    const { videoId } = req.params;
    validateVideoId(videoId);

    const video = await VideoModel.findById(videoId).select("owner isPublished");
    if (!video) throw new ApiError(404, "Video not found");
    if (!isOwner(video, req.user) && video.isPublished !== true) {
      throw new ApiError(403, "Video analysis is available only to the owner or viewers of a published video");
    }

    const analysis = await VideoAnalysisModel.findOne({ video: videoId });
    if (!analysis) throw new ApiError(404, "Video analysis not found");
    if (analysis.status === "processing") {
      throw new ApiError(409, "Video analysis is still being processed");
    }
    return sendAnalysis(res, analysis, "Video analysis fetched successfully");
  });

  const askAboutVideo = asyncHandler(async (req, res) => {
    const { videoId } = req.params;
    validateVideoId(videoId);

    const rawQuestion = req.body?.question;
    const question = typeof rawQuestion === "string" ? rawQuestion.trim() : "";
    if (!question) throw new ApiError(400, "Question is required");
    if (Array.from(question).length > 1_000) {
      throw new ApiError(400, "Question must not exceed 1000 characters");
    }
    const conversation = validateQuestionConversation(req.body?.conversation);

    const video = await VideoModel.findById(videoId).select("owner isPublished");
    if (!video) throw new ApiError(404, "Video not found");
    if (!isOwner(video, req.user) && video.isPublished !== true) {
      throw new ApiError(403, "Video questions are available only to the owner or viewers of a published video");
    }

    const analysis = await VideoAnalysisModel.findOne({ video: videoId });
    if (analysis?.status === "processing") {
      throw new ApiError(409, "Video analysis is still processing");
    }
    if (!analysis || (analysis.status && analysis.status !== "completed") || typeof analysis.transcript !== "string" || !analysis.transcript.trim()) {
      throw new ApiError(404, "A completed video transcript is not available");
    }

    try {
      const answer = await questionAnsweringService(
        analysis.transcript,
        question,
        analysis.language || "en",
        {
          videoContext: {
            title: analysis.title || "",
            summary: analysis.summary || "",
            key_points: Array.isArray(analysis.key_points) ? analysis.key_points : [],
          },
          conversation,
        },
      );
      return res.status(200).json(new ApiResponse(200, answer, "Video question answered successfully"));
    } catch (error) {
      if (error instanceof AIServiceError) throw new ApiError(error.statusCode, error.message);
      throw new ApiError(502, "AI service could not answer this question");
    }
  });

  return { analyzeVideo, getVideoAnalysis, askAboutVideo };
}

const { analyzeVideo, getVideoAnalysis, askAboutVideo } = createAIController();

export { analyzeVideo, getVideoAnalysis, askAboutVideo };
