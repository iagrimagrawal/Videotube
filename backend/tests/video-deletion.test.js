import assert from "node:assert/strict";
import test from "node:test";

import { deleteVideoAfterPrimaryRemoval } from "../src/controllers/video.controller.js";

test("video analysis and related-record cleanup starts only after video deletion succeeds", async () => {
  const events = [];
  let finishVideoDelete;
  const videoDelete = new Promise((resolve) => { finishVideoDelete = resolve; });
  const operation = deleteVideoAfterPrimaryRemoval({
    async deleteOne() {
      events.push("video-delete-started");
      await videoDelete;
      events.push("video-deleted");
    },
  }, async () => { events.push("analysis-record-deleted"); }, async () => {
    events.push("other-related-records-deleted");
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["video-delete-started"]);
  finishVideoDelete();
  await operation;
  assert.deepEqual(events, ["video-delete-started", "video-deleted", "analysis-record-deleted", "other-related-records-deleted"]);
});

test("failed video deletion leaves related records and analysis untouched", async () => {
  let cleanupCalled = false;
  await assert.rejects(deleteVideoAfterPrimaryRemoval({
    async deleteOne() { throw new Error("database delete failed"); },
  }, async () => { cleanupCalled = true; }, async () => { cleanupCalled = true; }));
  assert.equal(cleanupCalled, false);
});
