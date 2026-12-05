import mongoose from "mongoose";

import { Video } from "../models/video.model.js";
import { VideoAnalysis } from "../models/videoAnalysis.model.js";
import { ApiError } from "../utils/ApiError.js";

export const DEFAULT_RECOMMENDATION_LIMIT = 12;
export const MAX_RECOMMENDATION_LIMIT = 30;
export const MAX_HISTORY_ITEMS = 30;
export const MAX_CANDIDATE_POOL = 100;
export const TRANSCRIPT_SAMPLE_CHARS = 2_000;

const VIDEO_PROJECTION = "_id title description thumbnail duration views createdAt owner isPublished";
const OWNER_PROJECTION = "username fullName avatar";
const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "are", "because", "been", "before", "being", "but", "can",
  "could", "did", "does", "for", "from", "get", "got", "had", "has", "have", "how", "into", "its",
  "just", "like", "more", "most", "not", "our", "out", "over", "same", "she", "should", "some", "such",
  "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "those", "through",
  "too", "under", "very", "was", "were", "what", "when", "where", "which", "while", "who", "will",
  "with", "would", "you", "your", "video", "videos", "speaker", "says",
]);

const idString = (value) => (value == null ? "" : value.toString());

function toObjectId(value) {
  if (!mongoose.isValidObjectId(value)) return null;
  return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(value);
}

function parseWatchedAt(value) {
  if (value == null) return null;
  const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function normalizeWatchHistory(history = [], maxItems = MAX_HISTORY_ITEMS) {
  const tail = Array.isArray(history) ? history.slice(-maxItems) : [];
  const entries = tail.map((entry, index) => {
    const rawVideoId = entry && typeof entry === "object" && !(entry instanceof mongoose.Types.ObjectId)
      ? entry.video?._id ?? entry.video ?? entry._id
      : entry;
    const objectId = toObjectId(rawVideoId);
    return objectId
      ? { videoId: objectId.toString(), watchedAt: parseWatchedAt(entry?.watchedAt), position: index }
      : null;
  }).filter(Boolean);

  // New history entries have timestamps; legacy raw IDs retain their array ordering.
  if (entries.length && entries.every((entry) => entry.watchedAt !== null)) {
    entries.sort((first, second) => second.watchedAt - first.watchedAt || second.position - first.position);
  } else {
    entries.sort((first, second) => second.position - first.position);
  }

  const seen = new Set();
  return entries
    .filter((entry) => {
      if (seen.has(entry.videoId)) return false;
      seen.add(entry.videoId);
      return true;
    })
    .map((entry, rank) => ({ ...entry, weight: 0.82 ** rank }));
}

function tokenize(value) {
  if (typeof value !== "string") return [];
  return value.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu)?.filter((token) => !STOP_WORDS.has(token)) || [];
}

function addFieldToVector(vector, value, fieldWeight) {
  const tokens = tokenize(value);
  if (!tokens.length) return;

  const termCounts = new Map();
  for (const token of tokens) termCounts.set(token, (termCounts.get(token) || 0) + 1);
  const lengthScale = Math.sqrt(tokens.length);
  for (const [token, count] of termCounts) {
    vector.set(token, (vector.get(token) || 0) + (count / lengthScale) * fieldWeight);
  }
}

function normalizeVector(vector) {
  const magnitude = Math.sqrt([...vector.values()].reduce((sum, value) => sum + value * value, 0));
  if (magnitude > 0) {
    for (const [token, value] of vector) vector.set(token, value / magnitude);
  }
  return vector;
}

export function buildVideoTextVector(video, analysis = null) {
  const vector = new Map();
  addFieldToVector(vector, video?.title, 3);
  addFieldToVector(vector, video?.description, 1);
  addFieldToVector(vector, analysis?.title, 2);
  addFieldToVector(vector, analysis?.summary, 2);
  addFieldToVector(vector, Array.isArray(analysis?.key_points) ? analysis.key_points.join(" ") : "", 1.75);
  addFieldToVector(vector, analysis?.transcriptSample, 0.35);
  return normalizeVector(vector);
}

export function buildInterestProfile(contexts = []) {
  const profile = new Map();
  for (const context of contexts) {
    const weight = Number(context.weight) || 0;
    if (weight <= 0) continue;
    const videoVector = buildVideoTextVector(context.video, context.analysis);
    for (const [token, value] of videoVector) {
      profile.set(token, (profile.get(token) || 0) + value * weight);
    }
  }
  return normalizeVector(profile);
}

export function cosineSimilarity(firstVector, secondVector) {
  if (!firstVector?.size || !secondVector?.size) return 0;
  let similarity = 0;
  const [smaller, larger] = firstVector.size < secondVector.size
    ? [firstVector, secondVector]
    : [secondVector, firstVector];
  for (const [token, value] of smaller) similarity += value * (larger.get(token) || 0);
  return Math.max(0, Math.min(1, similarity));
}

function recentness(video, now) {
  const createdAt = parseWatchedAt(video?.createdAt);
  if (createdAt === null) return 0;
  const ageInDays = Math.max(0, (now - createdAt) / 86_400_000);
  return Math.exp(-ageInDays / 180);
}

export function scoreRecommendation(video, analysis, profile, { maxViews = 0, now = Date.now() } = {}) {
  const popularity = maxViews > 0
    ? Math.log1p(Math.max(0, Number(video?.views) || 0)) / Math.log1p(maxViews)
    : 0;
  const freshness = recentness(video, now);
  if (!profile?.size) return (0.55 * popularity) + (0.45 * freshness);

  const similarity = cosineSimilarity(profile, buildVideoTextVector(video, analysis));
  return (0.78 * similarity) + (0.12 * freshness) + (0.10 * popularity);
}

function buildVideoQuery(query) {
  return query
    .select(VIDEO_PROJECTION)
    .populate("owner", OWNER_PROJECTION)
    .lean();
}

async function findVideoPool(VideoModel, filter, sort, limit = MAX_CANDIDATE_POOL) {
  return buildVideoQuery(VideoModel.find(filter).sort(sort).limit(limit));
}

function toPublicVideo(video) {
  const ownerId = video.owner?._id || video.owner;
  return {
    _id: video._id,
    title: video.title,
    thumbnail: video.thumbnail,
    duration: video.duration,
    views: video.views || 0,
    createdAt: video.createdAt,
    owner: video.owner && typeof video.owner === "object"
      ? {
          _id: ownerId,
          username: video.owner.username,
          fullName: video.owner.fullName,
          avatar: video.owner.avatar,
        }
      : ownerId
        ? { _id: ownerId }
        : null,
  };
}

async function getAnalysisByVideoId(VideoAnalysisModel, videoIds) {
  if (!videoIds.length) return new Map();
  const rows = await VideoAnalysisModel.aggregate([
    {
      $match: {
        video: { $in: videoIds },
        status: { $ne: "processing" },
      },
    },
    {
      $project: {
        video: 1,
        title: 1,
        summary: 1,
        key_points: 1,
        transcriptSample: {
          $substrCP: [{ $ifNull: ["$transcript", ""] }, 0, TRANSCRIPT_SAMPLE_CHARS],
        },
      },
    },
  ]);
  return new Map(rows.map((row) => [idString(row.video), row]));
}

export function createRecommendationService({ VideoModel = Video, VideoAnalysisModel = VideoAnalysis } = {}) {
  return async function getRecommendations({ userId, watchHistory = [], videoId = null, limit = DEFAULT_RECOMMENDATION_LIMIT }) {
    const authenticatedUserId = toObjectId(userId);
    if (!authenticatedUserId) throw new ApiError(401, "Authentication is required");

    const currentObjectId = videoId ? toObjectId(videoId) : null;
    let currentVideo = null;
    if (videoId) {
      currentVideo = await buildVideoQuery(VideoModel.findOne({
        _id: currentObjectId,
        $or: [{ isPublished: true }, { owner: authenticatedUserId }],
      }));
      if (!currentVideo) throw new ApiError(404, "Video not found");
    }

    const normalizedHistory = normalizeWatchHistory(watchHistory);
    const historyWithoutCurrent = normalizedHistory.filter((entry) => entry.videoId !== idString(currentObjectId));
    const historyObjectIds = historyWithoutCurrent.map((entry) => new mongoose.Types.ObjectId(entry.videoId));
    const historyVideos = historyObjectIds.length
      ? await buildVideoQuery(VideoModel.find({ _id: { $in: historyObjectIds } }))
      : [];

    const excludeIds = [...new Set([
      ...historyObjectIds.map((id) => id.toString()),
      ...(currentObjectId ? [currentObjectId.toString()] : []),
    ])].map((id) => new mongoose.Types.ObjectId(id));
    const unseenFilter = { isPublished: true };
    if (excludeIds.length) unseenFilter._id = { $nin: excludeIds };

    const [recentCandidates, popularCandidates] = await Promise.all([
      findVideoPool(VideoModel, unseenFilter, { createdAt: -1 }),
      findVideoPool(VideoModel, unseenFilter, { views: -1, createdAt: -1 }),
    ]);

    const uniqueCandidates = new Map();
    for (const candidate of [...recentCandidates, ...popularCandidates].filter((item) => item.isPublished === true)) {
      uniqueCandidates.set(idString(candidate._id), candidate);
    }
    let candidates = [...uniqueCandidates.values()];

    // The recent query is bounded above the maximum requested result count. If it returns
    // fewer than the requested count, there are not enough unseen published alternatives.
    if (recentCandidates.length < limit && historyObjectIds.length) {
      const watchedCandidates = await buildVideoQuery(VideoModel.find({
        isPublished: true,
        _id: { $in: historyObjectIds, ...(currentObjectId ? { $ne: currentObjectId } : {}) },
      }).sort({ views: -1, createdAt: -1 }).limit(MAX_HISTORY_ITEMS));
      for (const candidate of watchedCandidates.filter((item) => item.isPublished === true)) {
        if (!currentObjectId || idString(candidate._id) !== currentObjectId.toString()) {
          uniqueCandidates.set(idString(candidate._id), candidate);
        }
      }
      candidates = [...uniqueCandidates.values()];
    }

    if (!candidates.length) return [];

    const historyVideosById = new Map(historyVideos.map((item) => [idString(item._id), item]));
    const contextVideos = historyWithoutCurrent
      .map((entry) => ({ video: historyVideosById.get(entry.videoId), weight: entry.weight }))
      .filter((context) => context.video);
    if (currentVideo) contextVideos.unshift({ video: currentVideo, weight: 1.25 });

    const analysisVideoIds = [...new Set([
      ...contextVideos.map((context) => idString(context.video._id)),
      ...candidates.map((candidate) => idString(candidate._id)),
    ])].map((id) => new mongoose.Types.ObjectId(id));
    const analysisByVideoId = await getAnalysisByVideoId(VideoAnalysisModel, analysisVideoIds);
    const profile = buildInterestProfile(contextVideos.map((context) => ({
      ...context,
      analysis: analysisByVideoId.get(idString(context.video._id)),
    })));
    const maxViews = Math.max(0, ...candidates.map((candidate) => Number(candidate.views) || 0));
    const now = Date.now();

    return candidates
      .map((video) => ({
        video,
        score: scoreRecommendation(video, analysisByVideoId.get(idString(video._id)), profile, { maxViews, now }),
      }))
      .sort((first, second) => (
        second.score - first.score ||
        (Number(second.video.views) || 0) - (Number(first.video.views) || 0) ||
        (parseWatchedAt(second.video.createdAt) || 0) - (parseWatchedAt(first.video.createdAt) || 0) ||
        idString(first.video._id).localeCompare(idString(second.video._id))
      ))
      .slice(0, limit)
      .map(({ video }) => toPublicVideo(video));
  };
}

export const getRecommendations = createRecommendationService();
