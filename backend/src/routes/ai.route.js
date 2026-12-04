import { Router } from "express";

import { analyzeVideo, askAboutVideo, getVideoAnalysis } from "../controllers/ai.controller.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";

const router = Router();

router.use(verifyJWT);
router.post("/:videoId/analyze", analyzeVideo);
router.get("/:videoId/analysis", getVideoAnalysis);
router.post("/:videoId/ask", askAboutVideo);

// Keep this route group's errors in the project's response shape without exposing stacks.
router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  const statusCode = Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600
    ? error.statusCode
    : 500;
  const message = error instanceof ApiError ? error.message : "AI request could not be completed";

  return res.status(statusCode).json(new ApiResponse(statusCode, null, message));
});

export default router;
