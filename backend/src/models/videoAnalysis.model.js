import mongoose from "mongoose";

const segmentSchema = new mongoose.Schema(
  {
    start: { type: Number, required: true, min: 0 },
    end: { type: Number, required: true, min: 0 },
    text: { type: String, required: true },
  },
  { _id: false },
);

const videoAnalysisSchema = new mongoose.Schema(
  {
    video: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Video",
      required: true,
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: ["processing", "completed"],
      default: "completed",
      required: true,
    },
    leaseToken: { type: String, select: false },
    leaseExpiresAt: { type: Date },
    transcript: {
      type: String,
      required: function () { return this.status === "completed"; },
    },
    segments: { type: [segmentSchema], default: [] },
    duration: {
      type: Number,
      required: function () { return this.status === "completed"; },
      min: 0,
    },
    language: {
      type: String,
      required: function () { return this.status === "completed"; },
    },
    title: {
      type: String,
      required: function () { return this.status === "completed"; },
    },
    summary: {
      type: String,
      required: function () { return this.status === "completed"; },
    },
    key_points: { type: [String], default: [] },
  },
  { timestamps: true },
);

videoAnalysisSchema.index({ video: 1 }, { unique: true });

export const VideoAnalysis = mongoose.model("VideoAnalysis", videoAnalysisSchema);
