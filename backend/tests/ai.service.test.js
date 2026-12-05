import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeVideo,
  answerTranscriptQuestion,
  AIServiceError,
  VideoTooLargeError,
} from "../src/services/ai.service.js";

const cloudinaryURL = "https://res.cloudinary.com/example/video/upload/v123/folder/sample.mp4";
const config = {
  CLOUDINARY_CLOUD_NAME: "example",
  AI_SERVICE_URL: "http://127.0.0.1:8001",
  AI_SERVICE_TOKEN: "test-ai-service-token-0123456789abcdef0123456789abcdef",
  AI_VIDEO_MAX_BYTES: "1024",
  AI_VIDEO_DOWNLOAD_TIMEOUT_MS: "5000",
  AI_SERVICE_TIMEOUT_MS: "5000",
  AI_SERVICE_MAX_RESPONSE_BYTES: "4096",
};
const analysis = {
  transcript: "Transcript",
  segments: [{ start: 0, end: 1, text: "Transcript" }],
  duration: 1,
  language: "en",
  title: "Title",
  summary: "Summary",
  key_points: ["Point"],
};

test("streams Cloudinary video to FastAPI as multipart file and returns analysis", async () => {
  const calls = [];
  const fetchMock = async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) {
      return new Response(Buffer.from("sample video bytes"), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    }

    const multipartChunks = [];
    for await (const chunk of options.body) multipartChunks.push(Buffer.from(chunk));
    calls[1].multipart = Buffer.concat(multipartChunks).toString("utf8");
    return Response.json({ success: true, data: analysis });
  };

  const result = await analyzeVideo(cloudinaryURL, {
    summaryLength: "detailed",
    language: "fr",
    env: config,
    fetchImpl: fetchMock,
  });

  assert.deepEqual(result, analysis);
  assert.equal(calls[0].url, "https://res.cloudinary.com/example/video/upload/v123/folder/sample.mp4");
  assert.equal(calls[0].options.headers?.["X-AI-Service-Token"], undefined);
  assert.equal(calls[1].url, "http://127.0.0.1:8001/api/v1/analyze-video");
  assert.equal(calls[1].options.headers["X-AI-Service-Token"], config.AI_SERVICE_TOKEN);
  assert.equal(calls[1].options.duplex, "half");
  assert.match(calls[1].options.headers["content-type"], /^multipart\/form-data; boundary=/);
  assert.match(calls[1].multipart, /name="file"; filename="sample\.mp4"/);
  assert.match(calls[1].multipart, /name="summary_length"\r\n\r\ndetailed/);
  assert.match(calls[1].multipart, /name="language"\r\n\r\nfr/);
  assert.match(calls[1].multipart, /sample video bytes/);
});

test("aborts the outgoing request and cancels the Cloudinary stream after FastAPI rejects", async () => {
  let sourceCancelled = false;
  let outgoingOptions;
  const source = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("video bytes")); },
    cancel() { sourceCancelled = true; },
  });
  const fetchMock = async (_url, options) => {
    if (options.method === "GET") return new Response(source, { status: 200 });
    outgoingOptions = options;
    return new Response("provider error", { status: 503 });
  };
  await assert.rejects(analyzeVideo(cloudinaryURL, { env: config, fetchImpl: fetchMock }),
    (error) => error instanceof AIServiceError && error.statusCode === 502);
  assert.equal(outgoingOptions.signal.aborted, true);
  assert.equal(sourceCancelled, true);
});

test("aborts a completed upload request when FastAPI rejects after consuming the body", async () => {
  let outgoingOptions;
  const fetchMock = async (_url, options) => {
    if (options.method === "GET") return new Response(Buffer.from("video bytes"), { status: 200 });
    outgoingOptions = options;
    for await (const _chunk of options.body) { /* Simulate FastAPI consuming the full upload before rejecting it. */ }
    return new Response("rejected", { status: 422 });
  };
  await assert.rejects(analyzeVideo(cloudinaryURL, { env: config, fetchImpl: fetchMock }),
    (error) => error instanceof AIServiceError && error.statusCode === 502);
  assert.equal(outgoingOptions.signal.aborted, true);
});

test("aborts the outgoing request and cancels the Cloudinary stream when the request fails", async () => {
  let sourceCancelled = false;
  let outgoingOptions;
  const source = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("video bytes")); },
    cancel() { sourceCancelled = true; },
  });
  const fetchMock = async (_url, options) => {
    if (options.method === "GET") return new Response(source, { status: 200 });
    outgoingOptions = options;
    throw new Error("connection reset");
  };
  await assert.rejects(analyzeVideo(cloudinaryURL, { env: config, fetchImpl: fetchMock }),
    (error) => error instanceof AIServiceError && error.statusCode === 502);
  assert.equal(outgoingOptions.signal.aborted, true);
  assert.equal(sourceCancelled, true);
});

test("uses the configured deployed AI_SERVICE_URL", async () => {
  const calls = [];
  const fetchMock = async (url, options) => {
    calls.push({ url, options });
    if (options.method === "GET") return new Response(Buffer.from("video"), { status: 200 });
    for await (const _chunk of options.body) { /* Drain the upload stream. */ }
    return Response.json({ success: true, data: analysis });
  };
  await analyzeVideo(cloudinaryURL, {
    env: { ...config, AI_SERVICE_URL: "https://ai.example.com/" }, fetchImpl: fetchMock,
  });
  assert.equal(calls[1].url, "https://ai.example.com/api/v1/analyze-video");
});

test("rejects Cloudinary URLs outside the configured host or account before fetching", async () => {
  let fetchCalled = false;
  await assert.rejects(
    analyzeVideo("https://example.com/steal.mp4", { env: config, fetchImpl: async () => { fetchCalled = true; } }),
    (error) => error instanceof AIServiceError && error.statusCode === 502,
  );
  await assert.rejects(
    analyzeVideo("https://res.cloudinary.com/another-account/video/upload/sample.mp4", {
      env: config,
      fetchImpl: async () => { fetchCalled = true; },
    }),
    (error) => error instanceof AIServiceError && error.statusCode === 502,
  );
  assert.equal(fetchCalled, false);
});

test("rejects oversized Cloudinary content by streamed byte count", async () => {
  const fetchMock = async (_url, options) => {
    if (options.method === "GET") return new Response(Buffer.alloc(1100), { status: 200 });
    for await (const _chunk of options.body) { /* Consume to trigger the streaming limit. */ }
    throw new Error("Request should have failed while streaming");
  };
  await assert.rejects(
    analyzeVideo(cloudinaryURL, { env: config, fetchImpl: fetchMock }),
    (error) => error instanceof VideoTooLargeError && error.statusCode === 413,
  );
});

test("maps Cloudinary download and AI service timeouts to safe errors", async () => {
  await assert.rejects(
    analyzeVideo(cloudinaryURL, {
      env: config,
      fetchImpl: async () => { throw new DOMException("timed out", "TimeoutError"); },
    }),
    (error) => error instanceof AIServiceError && error.statusCode === 504,
  );
});

test("maps timeout while reading the AI service response to 504", async () => {
  const fetchMock = async (_url, options) => {
    if (options.method === "GET") return new Response(Buffer.from("video"), { status: 200 });
    for await (const _chunk of options.body) { /* Drain streamed multipart request. */ }
    const body = new ReadableStream({
      start(controller) {
        controller.error(new DOMException("timed out", "TimeoutError"));
      },
    });
    return new Response(body, { status: 200 });
  };
  await assert.rejects(
    analyzeVideo(cloudinaryURL, { env: config, fetchImpl: fetchMock }),
    (error) => error instanceof AIServiceError && error.statusCode === 504,
  );
});

test("maps FastAPI failures without exposing its response body", async () => {
  const fetchMock = async (_url, options) => {
    if (options.method === "GET") return new Response(Buffer.from("video"), { status: 200 });
    for await (const _chunk of options.body) { /* Drain streamed multipart request. */ }
    return new Response("internal stack trace and private transcript", { status: 500 });
  };
  await assert.rejects(
    analyzeVideo(cloudinaryURL, { env: config, fetchImpl: fetchMock }),
    (error) => error instanceof AIServiceError && error.statusCode === 502 && !error.message.includes("private"),
  );
});

test("rejects malformed FastAPI responses without exposing response content", async () => {
  const fetchMock = async (_url, options) => {
    if (options.method === "GET") return new Response(Buffer.from("video"), { status: 200 });
    for await (const _chunk of options.body) { /* Drain the multipart upload. */ }
    return Response.json({ success: true, data: { transcript: "secret transcript" } });
  };
  await assert.rejects(
    analyzeVideo(cloudinaryURL, { env: config, fetchImpl: fetchMock }),
    (error) => error instanceof AIServiceError && error.statusCode === 502 && !error.message.includes("secret transcript"),
  );
});

test("defaults to FastAPI on local port 8001 when AI_SERVICE_URL is omitted", async () => {
  const calls = [];
  const fetchMock = async (url, options) => {
    calls.push(url);
    if (options.method === "GET") return new Response(Buffer.from("video"), { status: 200 });
    for await (const _chunk of options.body) { /* Drain the multipart upload. */ }
    return Response.json({ success: true, data: analysis });
  };
  const { AI_SERVICE_URL, ...env } = config;
  await analyzeVideo(cloudinaryURL, { env, fetchImpl: fetchMock });
  assert.equal(calls[1], "http://127.0.0.1:8001/api/v1/analyze-video");
});

test("posts saved transcript, question, and language to FastAPI without downloading video", async () => {
  let call;
  const value = {
    transcript: "Saved transcript text",
    question: "What did the speaker say?",
    language: "fr",
  };
  const videoContext = {
    title: "Saved title",
    summary: "Saved summary",
    key_points: ["Saved point"],
  };
  const conversation = [
    { role: "user", content: "Previous question?" },
    { role: "assistant", content: "Previous answer." },
  ];
  const result = await answerTranscriptQuestion(
    value.transcript,
    value.question,
    value.language,
    {
      env: config,
      videoContext,
      conversation,
      fetchImpl: async (url, options) => {
        call = { url, options };
        return Response.json({ success: true, data: { answer: "Réponse", language: "fr" } });
      },
    },
  );
  assert.deepEqual(result, { answer: "Réponse", language: "fr" });
  assert.equal(call.url, "http://127.0.0.1:8001/api/v1/answer-question");
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.headers["content-type"], "application/json");
  assert.equal(call.options.headers["X-AI-Service-Token"], config.AI_SERVICE_TOKEN);
  assert.deepEqual(JSON.parse(call.options.body), {
    ...value,
    video_context: videoContext,
    conversation,
  });
  assert.equal(call.options.signal.aborted, false);
});

test("maps FastAPI question-answering rate limits, configuration, provider, and timeout errors safely", async () => {
  for (const [status, expectedStatus] of [[429, 429], [503, 503], [504, 504], [500, 502]]) {
    await assert.rejects(
      answerTranscriptQuestion("Saved transcript", "Question?", "en", {
        env: config,
        fetchImpl: async () => new Response("private transcript and provider details", { status }),
      }),
      (error) => error instanceof AIServiceError && error.statusCode === expectedStatus
        && !error.message.includes("private transcript"),
    );
  }
});

test("maps FastAPI request timeout and invalid answer responses safely", async () => {
  await assert.rejects(
    answerTranscriptQuestion("Saved transcript", "Question?", "en", {
      env: config,
      fetchImpl: async () => { throw new DOMException("provider timeout", "TimeoutError"); },
    }),
    (error) => error instanceof AIServiceError && error.statusCode === 504,
  );
  await assert.rejects(
    answerTranscriptQuestion("Saved transcript", "Question?", "en", {
      env: config,
      fetchImpl: async () => Response.json({ success: true, data: { answer: "", language: "en" } }),
    }),
    (error) => error instanceof AIServiceError && error.statusCode === 502,
  );
});

test("validates question size and maps invalid AI service configuration", async () => {
  await assert.rejects(
    answerTranscriptQuestion("Saved transcript", " ".repeat(2), "en", { env: config, fetchImpl: async () => {} }),
    (error) => error instanceof AIServiceError && error.statusCode === 400,
  );
  await assert.rejects(
    answerTranscriptQuestion("Saved transcript", "q".repeat(1_001), "en", { env: config, fetchImpl: async () => {} }),
    (error) => error instanceof AIServiceError && error.statusCode === 400,
  );
  await assert.rejects(
    answerTranscriptQuestion("Saved transcript", "Question?", "en", {
      env: { ...config, AI_SERVICE_URL: "not-a-url" },
      fetchImpl: async () => { throw new Error("must not run"); },
    }),
    (error) => error instanceof AIServiceError && error.statusCode === 503,
  );
});

test("requires a sufficiently long service token without making a network request", async () => {
  let fetchCalled = false;
  await assert.rejects(
    analyzeVideo(cloudinaryURL, {
      env: { ...config, AI_SERVICE_TOKEN: "" },
      fetchImpl: async () => { fetchCalled = true; },
    }),
    (error) => error instanceof AIServiceError && error.statusCode === 503
      && error.message === "AI service authentication is not configured",
  );
  await assert.rejects(
    answerTranscriptQuestion("Transcript", "Question?", "en", {
      env: { ...config, AI_SERVICE_TOKEN: "too-short" },
      fetchImpl: async () => { fetchCalled = true; },
    }),
    (error) => error instanceof AIServiceError && error.statusCode === 503,
  );
  assert.equal(fetchCalled, false);
});
