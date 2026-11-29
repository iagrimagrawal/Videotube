import mongoose from "mongoose";

import { VideoAnalysis } from "../models/videoAnalysis.model.js";
import { Video } from "../models/video.model.js";
import { analyzeVideo as runAIAnalysis, AIServiceError } from "../services/ai.service.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const SUMMARY_LENGTHS = new Set(["short", "medium", "detailed"]);

const isOwner = (video, user) => video.owner?.toString() === user?._id?.toString();

const validateVideoId = (videoId) => {
  if (!mongoose.isValidObjectId(videoId)) {
    throw new ApiError(400, "Invalid video id");
  }
};

const sendAnalysis = (res, data, message) =>
  res.status(200).json(new ApiResponse(200, data, message));

export function createAIController({
  VideoModel = Video,
  VideoAnalysisModel = VideoAnalysis,
  aiAnalysisService = runAIAnalysis,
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

    const cachedAnalysis = await VideoAnalysisModel.findOne({ video: videoId });
    if (cachedAnalysis) return sendAnalysis(res, cachedAnalysis, "Cached video analysis fetched successfully");

    let analysisData;
    try {
      analysisData = await aiAnalysisService(video.videoFile, {
        summaryLength,
        language: normalizedLanguage,
      });
    } catch (error) {
      if (error instanceof AIServiceError) {
        throw new ApiError(error.statusCode, error.message);
      }
      throw new ApiError(502, "AI service could not analyze this video");
    }

    try {
      const savedAnalysis = await VideoAnalysisModel.create({
        video: video._id,
        owner: video.owner,
        transcript: analysisData.transcript,
        segments: analysisData.segments,
        duration: analysisData.duration,
        language: analysisData.language,
        title: analysisData.title,
        summary: analysisData.summary,
        key_points: analysisData.key_points,
      });
      return sendAnalysis(res, savedAnalysis, "Video analyzed successfully");
    } catch (error) {
      // Another request may have completed analysis between the cache lookup and save.
      if (error?.code === 11000) {
        const existingAnalysis = await VideoAnalysisModel.findOne({ video: videoId });
        if (existingAnalysis) return sendAnalysis(res, existingAnalysis, "Cached video analysis fetched successfully");
      }
      throw error;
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
    return sendAnalysis(res, analysis, "Video analysis fetched successfully");
  });

  return { analyzeVideo, getVideoAnalysis };
}

const { analyzeVideo, getVideoAnalysis } = createAIController();

export { analyzeVideo, getVideoAnalysis };
