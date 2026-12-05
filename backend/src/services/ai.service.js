import { randomBytes } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";

const DEFAULT_AI_SERVICE_URL = "http://127.0.0.1:8001";
const DEFAULT_MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
const MIN_AI_SERVICE_TOKEN_LENGTH = 32;
const CLOUDINARY_HOST = "res.cloudinary.com";
const VIDEO_TYPES = new Map([
  [".mp4", "video/mp4"],
  [".mov", "video/quicktime"],
  [".mkv", "video/x-matroska"],
  [".webm", "video/webm"],
]);

export class AIServiceError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = "AIServiceError";
    this.statusCode = statusCode;
  }
}

export class AIRequestTimeoutError extends AIServiceError {
  constructor(message = "AI analysis request timed out") {
    super(message, 504);
    this.name = "AIRequestTimeoutError";
  }
}

export class VideoTooLargeError extends AIServiceError {
  constructor() {
    super("Video exceeds the configured AI analysis size limit", 413);
    this.name = "VideoTooLargeError";
  }
}

function positiveInteger(value, fallback, name) {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new AIServiceError(`Invalid ${name} configuration`, 503);
  }
  return number;
}

function getConfiguration(env = process.env) {
  const serviceToken = typeof env.AI_SERVICE_TOKEN === "string" ? env.AI_SERVICE_TOKEN.trim() : "";
  if (serviceToken.length < MIN_AI_SERVICE_TOKEN_LENGTH) {
    throw new AIServiceError("AI service authentication is not configured", 503);
  }

  const serviceURL = env.AI_SERVICE_URL || DEFAULT_AI_SERVICE_URL;
  let parsedServiceURL;
  try {
    parsedServiceURL = new URL(serviceURL);
  } catch {
    throw new AIServiceError("AI service URL is not configured correctly", 503);
  }
  if (
    !["http:", "https:"].includes(parsedServiceURL.protocol) ||
    parsedServiceURL.username ||
    parsedServiceURL.password ||
    parsedServiceURL.search ||
    parsedServiceURL.hash
  ) {
    throw new AIServiceError("AI service URL is not configured correctly", 503);
  }

  return {
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    analyzeURL: `${serviceURL.replace(/\/+$/, "")}/api/v1/analyze-video`,
    answerQuestionURL: `${serviceURL.replace(/\/+$/, "")}/api/v1/answer-question`,
    serviceToken,
    maxVideoBytes: positiveInteger(env.AI_VIDEO_MAX_BYTES, DEFAULT_MAX_VIDEO_BYTES, "AI_VIDEO_MAX_BYTES"),
    downloadTimeoutMs: positiveInteger(env.AI_VIDEO_DOWNLOAD_TIMEOUT_MS, DEFAULT_DOWNLOAD_TIMEOUT_MS, "AI_VIDEO_DOWNLOAD_TIMEOUT_MS"),
    requestTimeoutMs: positiveInteger(env.AI_SERVICE_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, "AI_SERVICE_TIMEOUT_MS"),
    maxResponseBytes: positiveInteger(env.AI_SERVICE_MAX_RESPONSE_BYTES, DEFAULT_MAX_RESPONSE_BYTES, "AI_SERVICE_MAX_RESPONSE_BYTES"),
  };
}

function validateCloudinaryVideoURL(value, cloudName) {
  if (!cloudName) {
    throw new AIServiceError("Cloudinary is not configured", 503);
  }

  let videoURL;
  try {
    videoURL = new URL(value);
  } catch {
    throw new AIServiceError("Stored video URL is invalid", 502);
  }

  const pathParts = videoURL.pathname.split("/").filter(Boolean);
  let accountName;
  try {
    accountName = decodeURIComponent(pathParts[0] || "");
  } catch {
    throw new AIServiceError("Stored video URL is invalid", 502);
  }

  if (
    !["http:", "https:"].includes(videoURL.protocol) ||
    videoURL.hostname !== CLOUDINARY_HOST ||
    videoURL.username ||
    videoURL.password ||
    videoURL.port ||
    videoURL.hash ||
    accountName !== cloudName ||
    pathParts[1] !== "video" ||
    pathParts[2] !== "upload"
  ) {
    throw new AIServiceError("Stored video URL is not from the configured Cloudinary account", 502);
  }

  const encodedFilename = pathParts.at(-1) || "";
  let filename;
  try {
    filename = path.basename(decodeURIComponent(encodedFilename)).replace(/[^a-zA-Z0-9._-]/g, "_");
  } catch {
    throw new AIServiceError("Stored video URL has an invalid filename", 502);
  }
  const extension = path.extname(filename).toLowerCase();
  if (!VIDEO_TYPES.has(extension)) {
    throw new AIServiceError("Stored video format is not supported for AI analysis", 422);
  }

  videoURL.protocol = "https:";
  return { url: videoURL.toString(), filename, extension };
}

function createMultipartBody({ boundary, videoBody, filename, contentType, summaryLength, language, maxVideoBytes }) {
  let sourceStream;
  let streamError;
  let completed = false;
  const line = "\r\n";

  const body = (async function* () {
    const field = (name, value) => Buffer.from(
      `--${boundary}${line}Content-Disposition: form-data; name="${name}"${line}${line}${value}${line}`,
    );

    yield field("summary_length", summaryLength);
    if (language) yield field("language", language);
    yield Buffer.from(
      `--${boundary}${line}Content-Disposition: form-data; name="file"; filename="${filename}"${line}` +
      `Content-Type: ${contentType}${line}${line}`,
    );

    let bytesRead = 0;
    try {
      sourceStream = Readable.fromWeb(videoBody);
      for await (const chunk of sourceStream) {
        bytesRead += chunk.length;
        if (bytesRead > maxVideoBytes) throw new VideoTooLargeError();
        yield chunk;
      }
    } catch (error) {
      streamError = error;
      throw error;
    } finally {
      // Destroy without an error argument; iteration above owns and observes stream errors.
      if (sourceStream && !sourceStream.destroyed) sourceStream.destroy();
    }

    if (bytesRead === 0) {
      streamError = new AIServiceError("Cloudinary returned an empty video", 502);
      throw streamError;
    }
    yield Buffer.from(`${line}--${boundary}--${line}`);
    completed = true;
  })();

  return {
    body,
    get completed() { return completed; },
    get streamError() { return streamError; },
    async cancel() {
      if (sourceStream && !sourceStream.destroyed) {
        sourceStream.destroy();
      } else if (!videoBody.locked) {
        await videoBody.cancel().catch(() => {});
      }
      try {
        await body.return();
      } catch {
        // Cancellation can close an active async iterator with a stream error; its request owns it.
      }
    },
  };
}

async function readJSONResponse(response, maxBytes) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new AIServiceError("AI service response exceeded the configured limit", 502);
  }
  if (!response.body) throw new AIServiceError("AI service returned an empty response", 502);

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AIServiceError("AI service response exceeded the configured limit", 502);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  try {
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } catch {
    throw new AIServiceError("AI service returned an invalid response", 502);
  }
}

function isTimeoutError(error) {
  return error?.name === "TimeoutError" || error?.name === "AbortError";
}

export async function analyzeVideo(videoURL, {
  summaryLength = "medium",
  language,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!["short", "medium", "detailed"].includes(summaryLength)) {
    throw new AIServiceError("summary_length must be short, medium, or detailed", 400);
  }
  if (language !== undefined && (typeof language !== "string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language))) {
    throw new AIServiceError("language must be a valid language code", 400);
  }

  const config = getConfiguration(env);
  const cloudinaryVideo = validateCloudinaryVideoURL(videoURL, config.cloudName);
  const downloadSignal = AbortSignal.timeout(config.downloadTimeoutMs);

  let downloadResponse;
  try {
    downloadResponse = await fetchImpl(cloudinaryVideo.url, {
      method: "GET",
      redirect: "manual",
      signal: downloadSignal,
    });
  } catch (error) {
    if (isTimeoutError(error) || downloadSignal.aborted) throw new AIRequestTimeoutError("Video download timed out");
    throw new AIServiceError("Video could not be retrieved from Cloudinary", 502);
  }

  if (downloadResponse.status >= 300 && downloadResponse.status < 400) {
    await downloadResponse.body?.cancel().catch(() => {});
    throw new AIServiceError("Cloudinary redirects are not accepted for AI analysis", 502);
  }
  if (!downloadResponse.ok || !downloadResponse.body) {
    await downloadResponse.body?.cancel().catch(() => {});
    throw new AIServiceError("Video could not be retrieved from Cloudinary", 502);
  }

  const contentLength = Number(downloadResponse.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > config.maxVideoBytes) {
    await downloadResponse.body.cancel().catch(() => {});
    throw new VideoTooLargeError();
  }

  const remoteContentType = downloadResponse.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const acceptedTypes = new Set([...VIDEO_TYPES.values(), "application/octet-stream"]);
  const contentType = acceptedTypes.has(remoteContentType) ? remoteContentType : VIDEO_TYPES.get(cloudinaryVideo.extension);
  const boundary = `videotube-${randomBytes(18).toString("hex")}`;
  const multipart = createMultipartBody({
    boundary,
    videoBody: downloadResponse.body,
    filename: cloudinaryVideo.filename,
    contentType,
    summaryLength,
    language,
    maxVideoBytes: config.maxVideoBytes,
  });
  const requestController = new AbortController();
  const requestTimeoutSignal = AbortSignal.timeout(config.requestTimeoutMs);
  const requestSignal = AbortSignal.any([requestController.signal, requestTimeoutSignal]);
  const abortOutgoingRequest = async () => {
    if (!requestController.signal.aborted) requestController.abort();
    await multipart.cancel();
  };

  let succeeded = false;
  try {
    let aiResponse;
    try {
      aiResponse = await fetchImpl(config.analyzeURL, {
        method: "POST",
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "X-AI-Service-Token": config.serviceToken,
        },
        body: multipart.body,
        duplex: "half",
        redirect: "error",
        signal: requestSignal,
      });
    } catch (error) {
      if (multipart.streamError instanceof VideoTooLargeError) throw multipart.streamError;
      if (multipart.streamError instanceof AIServiceError) throw multipart.streamError;
      if (isTimeoutError(error) || requestTimeoutSignal.aborted || downloadSignal.aborted) {
        throw new AIRequestTimeoutError(downloadSignal.aborted ? "Video download timed out" : "AI service request timed out");
      }
      throw new AIServiceError("AI service request failed", 502);
    }

    if (!aiResponse.ok) {
      await aiResponse.body?.cancel().catch(() => {});
      throw new AIServiceError("AI service could not analyze the video", 502);
    }

    let payload;
    try {
      payload = await readJSONResponse(aiResponse, config.maxResponseBytes);
    } catch (error) {
      if (error instanceof AIServiceError) throw error;
      if (isTimeoutError(error) || requestTimeoutSignal.aborted) {
        throw new AIRequestTimeoutError("AI service request timed out");
      }
      throw new AIServiceError("AI service response could not be read", 502);
    }
    if (
      payload?.success !== true ||
      typeof payload.data?.transcript !== "string" ||
      !Array.isArray(payload.data?.segments) ||
      typeof payload.data?.duration !== "number" ||
      typeof payload.data?.language !== "string" ||
      typeof payload.data?.title !== "string" ||
      typeof payload.data?.summary !== "string" ||
      !Array.isArray(payload.data?.key_points)
    ) {
      throw new AIServiceError("AI service returned an invalid analysis response", 502);
    }
    succeeded = true;
    return payload.data;
  } finally {
    if (!succeeded || !multipart.completed) await abortOutgoingRequest();
  }
}

export async function answerTranscriptQuestion(transcript, question, language = "en", {
  env = process.env,
  fetchImpl = globalThis.fetch,
  videoContext = {},
  conversation = [],
} = {}) {
  const normalizedQuestion = typeof question === "string" ? question.trim() : "";
  if (!normalizedQuestion || Array.from(normalizedQuestion).length > 1_000) {
    throw new AIServiceError("Question must contain 1 to 1000 characters", 400);
  }
  if (typeof transcript !== "string" || !transcript.trim()) {
    throw new AIServiceError("A saved transcript is required", 404);
  }

  const normalizedVideoContext = {
    title: typeof videoContext?.title === "string" ? videoContext.title.slice(0, 300) : "",
    summary: typeof videoContext?.summary === "string" ? videoContext.summary.slice(0, 3_000) : "",
    key_points: Array.isArray(videoContext?.key_points)
      ? videoContext.key_points
        .filter((point) => typeof point === "string" && point.trim())
        .slice(0, 10)
        .map((point) => point.trim().slice(0, 500))
      : [],
  };
  const normalizedConversation = Array.isArray(conversation)
    ? conversation
      .filter((message) => (
        (message?.role === "user" || message?.role === "assistant") &&
        typeof message.content === "string" && message.content.trim()
      ))
      .slice(-10)
      .map((message) => ({ role: message.role, content: message.content.trim().slice(0, 1_000) }))
    : [];

  const config = getConfiguration(env);
  const timeoutSignal = AbortSignal.timeout(config.requestTimeoutMs);
  let response;
  try {
    response = await fetchImpl(config.answerQuestionURL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-AI-Service-Token": config.serviceToken,
      },
      body: JSON.stringify({
        transcript,
        question: normalizedQuestion,
        language,
        video_context: normalizedVideoContext,
        conversation: normalizedConversation,
      }),
      redirect: "error",
      signal: timeoutSignal,
    });
  } catch (error) {
    if (isTimeoutError(error) || timeoutSignal.aborted) {
      throw new AIRequestTimeoutError("AI service request timed out");
    }
    throw new AIServiceError("AI service request failed", 502);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) {
      throw new AIServiceError("AI provider rate limit was reached; retry later", 429);
    }
    if (response.status === 503) {
      throw new AIServiceError("AI service configuration is unavailable", 503);
    }
    if (response.status === 504) {
      throw new AIRequestTimeoutError("AI service request timed out");
    }
    throw new AIServiceError("AI service could not answer the question", 502);
  }

  let payload;
  try {
    payload = await readJSONResponse(response, config.maxResponseBytes);
  } catch (error) {
    if (error instanceof AIServiceError) throw error;
    if (isTimeoutError(error) || timeoutSignal.aborted) {
      throw new AIRequestTimeoutError("AI service request timed out");
    }
    throw new AIServiceError("AI service response could not be read", 502);
  }

  if (
    payload?.success !== true ||
    typeof payload.data?.answer !== "string" ||
    !payload.data.answer.trim() ||
    typeof payload.data?.language !== "string"
  ) {
    throw new AIServiceError("AI service returned an invalid answer response", 502);
  }

  return { answer: payload.data.answer, language: payload.data.language };
}
