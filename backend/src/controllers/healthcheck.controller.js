import mongoose from "mongoose";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const healthcheck = asyncHandler(async (req, res) => {
    const isDatabaseConnected = mongoose.connection.readyState === 1;
    const statusCode = isDatabaseConnected ? 200 : 503;

    return res
        .status(statusCode)
        .json(
            new ApiResponse(
                statusCode,
                {
                    status: isDatabaseConnected ? "healthy" : "unhealthy",
                    database: isDatabaseConnected ? "connected" : "unavailable",
                    uptime: process.uptime(),
                    timestamp: new Date().toISOString(),
                    environment: process.env.NODE_ENV || "development"
                },
                isDatabaseConnected ? "Healthcheck passed" : "MongoDB is unavailable"
            )
        );
})

export {
    healthcheck
    }
    
