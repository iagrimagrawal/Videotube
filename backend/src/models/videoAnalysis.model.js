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
    transcript: { type: String, required: true },
    segments: { type: [segmentSchema], default: [] },
    duration: { type: Number, required: true, min: 0 },
    language: { type: String, required: true },
    title: { type: String, required: true },
    summary: { type: String, required: true },
    key_points: { type: [String], default: [] },
  },
  { timestamps: true },
);

videoAnalysisSchema.index({ video: 1 }, { unique: true });

export const VideoAnalysis = mongoose.model("VideoAnalysis", videoAnalysisSchema);
