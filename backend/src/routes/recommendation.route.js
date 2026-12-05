import { Router } from "express";

import { getRecommendations } from "../controllers/recommendation.controller.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";

const router = Router();

router.use(verifyJWT);
router.get("/", getRecommendations);

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  const statusCode = Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600
    ? error.statusCode
    : 500;
  const message = error instanceof ApiError ? error.message : "Recommendations could not be fetched";
  return res.status(statusCode).json(new ApiResponse(statusCode, null, message));
});

export default router;
