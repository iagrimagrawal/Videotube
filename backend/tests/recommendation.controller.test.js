import assert from "node:assert/strict";
import test from "node:test";

import { createRecommendationController, parseRecommendationLimit } from "../src/controllers/recommendation.controller.js";
import recommendationRouter from "../src/routes/recommendation.route.js";
import { verifyJWT } from "../src/middlewares/auth.middleware.js";
import { DEFAULT_RECOMMENDATION_LIMIT, MAX_RECOMMENDATION_LIMIT } from "../src/services/recommendation.service.js";

const authenticatedUserId = "64b000000000000000000011";
const clientSuppliedUserId = "64b000000000000000000022";

function invoke(handler, req) {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  return new Promise((resolve, reject) => {
    res.json = function (body) {
      this.body = body;
      resolve(this);
      return this;
    };
    handler(req, res, reject);
  });
}

test("recommendation route requires the existing JWT middleware", () => {
  assert.equal(recommendationRouter.stack[0].handle, verifyJWT);
  assert.equal(recommendationRouter.stack[1].route.path, "/");
  assert.equal(recommendationRouter.stack[1].route.methods.get, true);
});

test("missing JWT is rejected by the existing authentication middleware", async () => {
  const error = await new Promise((resolve) => {
    verifyJWT({ cookies: {}, header: () => undefined }, {}, resolve);
  });
  assert.equal(error.statusCode, 401);
});

test("controller uses req.user identity and ignores a client userId", async () => {
  let serviceArgs;
  const recommendation = { _id: "64b000000000000000000033", title: "A public video" };
  const controller = createRecommendationController({
    recommendationService: async (args) => {
      serviceArgs = args;
      return [recommendation];
    },
  });
  const result = await invoke(controller, {
    query: { userId: clientSuppliedUserId, videoId: "64b000000000000000000044", limit: "8" },
    user: { _id: authenticatedUserId, watchHistory: ["64b000000000000000000055"] },
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data[0], recommendation);
  assert.equal(serviceArgs.userId, authenticatedUserId);
  assert.deepEqual(serviceArgs.watchHistory, ["64b000000000000000000055"]);
  assert.equal(serviceArgs.videoId, "64b000000000000000000044");
  assert.equal(serviceArgs.limit, 8);
});

test("controller applies the default and maximum recommendation limits", async () => {
  const seenLimits = [];
  const controller = createRecommendationController({
    recommendationService: async ({ limit }) => { seenLimits.push(limit); return []; },
  });
  await invoke(controller, { query: {}, user: { _id: authenticatedUserId } });
  await invoke(controller, { query: { limit: "500" }, user: { _id: authenticatedUserId } });
  assert.deepEqual(seenLimits, [DEFAULT_RECOMMENDATION_LIMIT, MAX_RECOMMENDATION_LIMIT]);
  assert.ok(MAX_RECOMMENDATION_LIMIT < 100);
});

test("controller rejects invalid video IDs and limits before running recommendations", async () => {
  let serviceCalls = 0;
  const controller = createRecommendationController({
    recommendationService: async () => { serviceCalls += 1; return []; },
  });
  for (const query of [{ videoId: "not-an-id" }, { limit: "0" }, { limit: "1.5" }, { limit: "many" }]) {
    const error = await invoke(controller, { query, user: { _id: authenticatedUserId } }).catch((caught) => caught);
    assert.equal(error.statusCode, 400);
  }
  assert.equal(serviceCalls, 0);
});

test("limit parser accepts positive integers and clamps values above the configured maximum", () => {
  assert.equal(parseRecommendationLimit(undefined), DEFAULT_RECOMMENDATION_LIMIT);
  assert.equal(parseRecommendationLimit("4"), 4);
  assert.equal(parseRecommendationLimit(String(MAX_RECOMMENDATION_LIMIT + 1)), MAX_RECOMMENDATION_LIMIT);
});
