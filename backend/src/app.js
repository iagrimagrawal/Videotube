import express from "express";
import cors from "cors"
import cookieParser from "cookie-parser"
const app = express();

app.use(
  cors({
    origin: process.env.CORS_ORIGIN,
    credentials: true,
  })
)

app.use(express.json({
    limit:"16kb", 
}))

app.use(express.urlencoded({extended:true,limit:"16kb"}));

app.use(express.static("public"));

app.use(cookieParser());

// routes

import userRouter from './routes/user.routes.js'
import videoRouter from './routes/video.route.js'
import commentRouter from './routes/comment.route.js'
import tweetRouter from './routes/tweet.route.js'
import playlistRouter from './routes/playlist.route.js'
import likeRouter from './routes/like.route.js'
import subscriptionRouter from './routes/subscription.route.js'
import dashboardRouter from './routes/dashboard.route.js'
import healthcheckRouter from './routes/healthcheck.route.js'
import aiRouter from './routes/ai.route.js'
import recommendationRouter from './routes/recommendation.route.js'
import { globalErrorHandler, notFoundHandler } from './middlewares/error.middleware.js'

// routes declaration
app.get("/", (req, res) => {
    res.status(200).json({
        status: "ok",
        message: "VideoTube API is running",
        healthcheck: "/api/v1/healthcheck"
    });
});

app.use("/api/v1/healthcheck",healthcheckRouter);
app.use("/healthcheck",healthcheckRouter);
app.use("/api/v1/users",userRouter);
app.use("/api/v1/video",videoRouter);
app.use("/api/v1/videos",videoRouter);
app.use("/api/v1/comments",commentRouter);
app.use("/api/v1/tweet",tweetRouter);
app.use("/api/v1/playlist",playlistRouter);
app.use("/api/v1/like",likeRouter);
app.use("/api/v1/subscription",subscriptionRouter);
app.use("/api/v1/dashboard",dashboardRouter);
app.use("/api/v1/ai", aiRouter);
app.use("/api/v1/recommendations", recommendationRouter);

// Normalize unknown paths and errors after every route has had a chance to handle them.
app.use(notFoundHandler)
app.use(globalErrorHandler)

export {app}
