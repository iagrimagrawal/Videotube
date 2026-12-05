import assert from "node:assert/strict";
import test from "node:test";

import {
  buildInterestProfile,
  createRecommendationService,
  normalizeWatchHistory,
  scoreRecommendation,
} from "../src/services/recommendation.service.js";

const ids = {
  watchedOld: "64b000000000000000000101",
  watchedRecent: "64b000000000000000000102",
  current: "64b000000000000000000103",
  candidateA: "64b000000000000000000104",
  candidateB: "64b000000000000000000105",
  owner: "64b000000000000000000106",
};

const date = (daysAgo = 0) => new Date(Date.now() - daysAgo * 86_400_000);

const video = (id, overrides = {}) => ({
  _id: id,
  title: "Everyday video",
  description: "General information for viewers.",
  thumbnail: "https://example.invalid/thumb.jpg",
  duration: 60,
  views: 10,
  createdAt: date(2),
  isPublished: true,
  owner: { _id: ids.owner, username: "creator", fullName: "Video Creator", avatar: "avatar.jpg" },
  ...overrides,
});

function makeQuery(resolve) {
  return {
    sortValue: null,
    limitValue: null,
    select() { return this; },
    populate() { return this; },
    sort(value) { this.sortValue = value; return this; },
    limit(value) { this.limitValue = value; return this; },
    lean() { return Promise.resolve(resolve(this)); },
  };
}

function makeModels({ current = null, history = [], recent = [], popular = [], watched = [], analyses = [] } = {}) {
  const calls = { one: [], find: [], aggregate: [] };
  const VideoModel = {
    findOne(filter) {
      calls.one.push(filter);
      return makeQuery(() => current);
    },
    find(filter) {
      calls.find.push(filter);
      return makeQuery((query) => {
        if (filter.isPublished === true && filter._id?.$in) return watched;
        if (filter.isPublished === true && !filter._id?.$in) {
          return query.sortValue?.views
            ? popular.slice(0, query.limitValue)
            : recent.slice(0, query.limitValue);
        }
        if (filter._id?.$in) return history;
        return [];
      });
    },
  };
  const VideoAnalysisModel = {
    async aggregate(pipeline) {
      calls.aggregate.push(pipeline);
      return analyses;
    },
  };
  return { VideoModel, VideoAnalysisModel, calls };
}

test("normalizes both object and legacy raw-ID watch-history entries", () => {
  const history = normalizeWatchHistory([
    ids.watchedOld,
    { video: ids.watchedRecent, watchedAt: date(1) },
  ]);
  assert.equal(history.length, 2);
  assert.equal(history[0].videoId, ids.watchedRecent);
  assert.equal(history[0].weight, 1);
  assert.ok(history[1].weight < history[0].weight);
});

test("more recent watches contribute more weight to the interest profile", () => {
  const profile = buildInterestProfile([
    { video: { title: "coffee brewing", description: "coffee" }, weight: 1 },
    { video: { title: "garden planting", description: "garden" }, weight: 0.2 },
  ]);
  assert.ok(profile.get("coffee") > profile.get("garden"));
});

test("saved AI analysis improves similarity for otherwise generic metadata", () => {
  const profile = buildInterestProfile([
    { video: { title: "espresso", description: "coffee grinder technique" }, weight: 1 },
  ]);
  const candidate = video(ids.candidateA, { title: "A tutorial", description: "A general guide." });
  const noAnalysisScore = scoreRecommendation(candidate, null, profile, { now: Date.now(), maxViews: 10 });
  const withAnalysisScore = scoreRecommendation(candidate, {
    title: "Coffee preparation",
    summary: "Espresso brewing and grinder settings.",
    key_points: ["Coffee beans", "Espresso"],
    transcriptSample: "The video explains grinding coffee for espresso.",
  }, profile, { now: Date.now(), maxViews: 10 });
  assert.ok(withAnalysisScore > noAnalysisScore);
});

test("service excludes current and recent-history videos and queries only published candidates", async () => {
  const currentVideo = video(ids.current, { title: "Coffee setup", description: "Espresso grinder" });
  const historyVideo = video(ids.watchedRecent, { title: "Coffee brewing" });
  const candidate = video(ids.candidateA, { title: "Coffee equipment" });
  const { VideoModel, VideoAnalysisModel, calls } = makeModels({
    current: currentVideo,
    history: [historyVideo],
    recent: [candidate],
    popular: [candidate],
    analyses: [],
  });
  const getRecommendations = createRecommendationService({ VideoModel, VideoAnalysisModel });
  const results = await getRecommendations({
    userId: ids.owner,
    videoId: ids.current,
    watchHistory: [ids.watchedRecent],
    limit: 1,
  });

  assert.deepEqual(results.map((item) => item._id), [ids.candidateA]);
  assert.ok(calls.one[0].$or.some((clause) => clause.isPublished === true));
  assert.ok(calls.one[0].$or.some((clause) => clause.owner?.toString() === ids.owner));
  const candidateFilters = calls.find.filter((filter) => (
    filter.isPublished === true && Array.isArray(filter._id?.$nin)
  ));
  assert.ok(candidateFilters.length > 0);
  assert.ok(candidateFilters.every((filter) => (
    filter._id.$nin.some((id) => id.toString() === ids.current) &&
    filter._id.$nin.some((id) => id.toString() === ids.watchedRecent)
  )));
  assert.equal(results[0].owner.username, "creator");
  assert.equal("score" in results[0], false);
  assert.equal("transcript" in results[0], false);
});

test("unpublished candidates are discarded and watched videos fill only when unseen options are scarce", async () => {
  const watchedPublic = video(ids.watchedOld, { title: "Previously watched", isPublished: true });
  const unpublished = video(ids.candidateB, { isPublished: false });
  const { VideoModel, VideoAnalysisModel } = makeModels({
    history: [watchedPublic],
    recent: [unpublished],
    popular: [unpublished],
    watched: [watchedPublic],
  });
  const getRecommendations = createRecommendationService({ VideoModel, VideoAnalysisModel });
  const results = await getRecommendations({
    userId: ids.owner,
    watchHistory: [ids.watchedOld],
    limit: 2,
  });
  assert.deepEqual(results.map((item) => item._id), [ids.watchedOld]);
});

test("current video is validated for published access or ownership", async () => {
  const { VideoModel, VideoAnalysisModel } = makeModels({ current: null });
  const getRecommendations = createRecommendationService({ VideoModel, VideoAnalysisModel });
  await assert.rejects(
    getRecommendations({ userId: ids.owner, videoId: ids.current, watchHistory: [], limit: 5 }),
    (error) => error.statusCode === 404,
  );
});

test("videos without saved analysis remain eligible and empty history uses recency/popularity fallback", async () => {
  const newest = video(ids.candidateA, { title: "New upload", views: 1, createdAt: date(1) });
  const popular = video(ids.candidateB, { title: "Popular upload", views: 1_000, createdAt: date(120) });
  const { VideoModel, VideoAnalysisModel, calls } = makeModels({
    recent: [newest, popular],
    popular: [popular, newest],
    analyses: [],
  });
  const getRecommendations = createRecommendationService({ VideoModel, VideoAnalysisModel });
  const results = await getRecommendations({ userId: ids.owner, watchHistory: [], limit: 2 });
  assert.equal(results.length, 2);
  assert.equal(results.some((item) => item._id === ids.candidateA), true);
  assert.equal(results.some((item) => item._id === ids.candidateB), true);
  assert.equal(calls.aggregate.length, 1);
});

test("candidate analysis projection caps transcript text and excludes processing records", async () => {
  const candidate = video(ids.candidateA);
  const { VideoModel, VideoAnalysisModel, calls } = makeModels({ recent: [candidate], popular: [candidate] });
  const getRecommendations = createRecommendationService({ VideoModel, VideoAnalysisModel });
  await getRecommendations({ userId: ids.owner, watchHistory: [], limit: 1 });
  const pipeline = calls.aggregate[0];
  assert.deepEqual(pipeline[0].$match.status, { $ne: "processing" });
  assert.deepEqual(pipeline[1].$project.transcriptSample.$substrCP[1], 0);
  assert.equal(pipeline[1].$project.transcriptSample.$substrCP[2], 2_000);
});
