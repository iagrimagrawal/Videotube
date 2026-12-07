import multer from "multer";
import mongoose from "mongoose";

import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";

const isHttpStatus = (value) => Number.isInteger(value) && value >= 400 && value <= 599;

function getErrorStatus(error) {
  if (error instanceof multer.MulterError) {
    return error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
  }
  if (error?.type === "entity.parse.failed") return 400;
  if (error?.code === 11000) return 409;
  if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) return 400;
  if (["JsonWebTokenError", "TokenExpiredError", "NotBeforeError"].includes(error?.name)) return 401;

  const status = error instanceof ApiError ? error.statusCode : error?.statusCode ?? error?.status;
  return isHttpStatus(status) ? status : 500;
}

function getPublicMessage(error, statusCode) {
  if (error instanceof ApiError && statusCode < 500 && statusCode !== 401) {
    return error.message;
  }

  if (error instanceof multer.MulterError) {
    return error.code === "LIMIT_FILE_SIZE"
      ? "Uploaded file exceeds the size limit."
      : "Invalid file upload.";
  }
  if (error?.type === "entity.parse.failed") return "Invalid JSON request body.";
  if (error?.code === 11000) return "A resource with these details already exists.";
  if (error instanceof mongoose.Error.ValidationError) return "Request validation failed.";
  if (error instanceof mongoose.Error.CastError) return "Invalid resource identifier.";

  switch (statusCode) {
    case 400: return "Invalid request.";
    case 401: return "Authentication is required or the session is invalid.";
    case 403: return "You are not allowed to perform this action.";
    case 404: return "Resource not found.";
    case 409: return "The request conflicts with the current resource state.";
    case 413: return "Request payload is too large.";
    case 422: return "Request validation failed.";
    case 429: return "Too many requests. Please try again later.";
    default: return "Something went wrong while processing the request.";
  }
}

export function notFoundHandler(req, res, next) {
  next(new ApiError(404, "Route not found"));
}

export function globalErrorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  const statusCode = getErrorStatus(error);
  if (statusCode >= 500 && !(error instanceof ApiError)) {
    // Record enough context to locate the failure without logging request data or secrets.
    console.error("Unhandled request error", {
      name: error?.name || "Error",
      method: req.method,
    });
  }

  return res
    .status(statusCode)
    .json(new ApiResponse(statusCode, null, getPublicMessage(error, statusCode)));
}
