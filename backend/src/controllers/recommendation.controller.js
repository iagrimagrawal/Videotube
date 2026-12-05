import mongoose from "mongoose";

import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import {
  DEFAULT_RECOMMENDATION_LIMIT,
  MAX_RECOMMENDATION_LIMIT,
} from "../services/recommendation.service.js";
import { getRecommendations as runRecommendations } from "../services/recommendation.service.js";

export function parseRecommendationLimit(value) {
  if (value === undefined) return DEFAULT_RECOMMENDATION_LIMIT;
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new ApiError(400, "limit must be a positive integer");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ApiError(400, "limit must be a positive integer");
  }
  return Math.min(parsed, MAX_RECOMMENDATION_LIMIT);
}

export function createRecommendationController({ recommendationService = runRecommendations } = {}) {
  return asyncHandler(async (req, res) => {
    const userId = req.user?._id;
    if (!userId) throw new ApiError(401, "Authentication is required");

    const { videoId } = req.query;
    if (videoId !== undefined && (typeof videoId !== "string" || !mongoose.isValidObjectId(videoId))) {
      throw new ApiError(400, "Invalid video id");
    }
    const limit = parseRecommendationLimit(req.query.limit);

    const recommendations = await recommendationService({
      userId,
      watchHistory: req.user.watchHistory || [],
      videoId,
      limit,
    });

    return res.status(200).json(
      new ApiResponse(200, recommendations, "Video recommendations fetched successfully"),
    );
  });
}

const getRecommendations = createRecommendationController();

export { getRecommendations };
