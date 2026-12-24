import type { Orientation, StatusResponseBody } from "./types";

export type MotionProviderName = "generic" | "fal" | "replicate" | "kling";

export interface SubmitMotionJobInput {
  imageUrl: string;
  videoUrl: string;
  orientation: Orientation;
  prompt?: string;
}

export class MotionProviderError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = "MotionProviderError";
    this.statusCode = statusCode;
  }
}

const REQUEST_TIMEOUT_MS = 30_000;

function getProviderConfig() {
  const apiUrl = process.env.MOTION_API_URL?.trim();
  const apiKey = process.env.MOTION_API_KEY?.trim();
  const provider = (
    process.env.MOTION_PROVIDER?.trim() || "generic"
  ).toLowerCase() as MotionProviderName;

  if (!apiUrl || !apiKey) {
    throw new MotionProviderError(
      "Missing MOTION_API_URL or MOTION_API_KEY environment variables.",
      500
    );
  }

  return { apiUrl: apiUrl.replace(/\/+$/, ""), apiKey, provider };
}

function buildAuthHeaders(provider: MotionProviderName, apiKey: string): HeadersInit {
  if (provider === "fal") {
    return {
      "Content-Type": "application/json",
      Authorization: `Key ${apiKey}`,
    };
  }
  // Works for generic, Replicate, and most Kling API aggregators
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };
}

/**
 * Maps our app's normalized input into the upstream provider's request body.
 * Swap or customize a branch here when switching providers.
 */
function buildGeneratePayload(
  provider: MotionProviderName,
  input: SubmitMotionJobInput
): Record<string, unknown> {
  switch (provider) {
    case "fal":
      return {
        image_url: input.imageUrl,
        video_url: input.videoUrl,
        character_orientation: input.orientation === "match_image" ? "image" : "video",
        ...(input.prompt ? { prompt: input.prompt } : {}),
      };
    case "replicate":
      return {
        input: {
          image: input.imageUrl,
          video: input.videoUrl,
          orientation: input.orientation,
          ...(input.prompt ? { prompt: input.prompt } : {}),
        },
      };
    case "kling":
      return {
        character_image_url: input.imageUrl,
        reference_video_url: input.videoUrl,
        character_orientation: input.orientation === "match_image" ? "image" : "video",
        ...(input.prompt ? { prompt: input.prompt } : {}),
      };
    case "generic":
    default:
      return {
        imageUrl: input.imageUrl,
        videoUrl: input.videoUrl,
        orientation: input.orientation,
        ...(input.prompt ? { prompt: input.prompt } : {}),
      };
  }
}

function extractJobId(data: Record<string, unknown>): string | null {
  const candidate =
    data.jobId ??
    data.job_id ??
    data.id ??
    data.request_id ??
    (typeof data.data === "object" && data.data !== null
      ? (data.data as Record<string, unknown>).id ??
        (data.data as Record<string, unknown>).task_id
      : undefined);

  return typeof candidate === "string" && candidate.trim() ? candidate : null;
}

function buildStatusUrl(
  provider: MotionProviderName,
  apiUrl: string,
  jobId: string
): string {
  const encodedId = encodeURIComponent(jobId);
  if (provider === "fal") {
    return `${apiUrl}/requests/${encodedId}/status`;
  }
  // Replicate, Kling aggregators, and generic REST APIs commonly use /<id> or /status/<id>
  return `${apiUrl}/${encodedId}`;
}

function normalizeStatus(
  raw: unknown
): Exclude<StatusResponseBody["status"], "idle" | "uploading"> {
  const value = typeof raw === "string" ? raw.toLowerCase() : "";
  if (["completed", "succeeded", "success", "done", "finish"].includes(value)) {
    return "completed";
  }
  if (["failed", "error", "canceled", "cancelled"].includes(value)) {
    return "failed";
  }
  if (
    ["processing", "in_progress", "running", "starting", "rendering"].includes(
      value
    )
  ) {
    return "processing";
  }
  return "queued";
}

function extractVideoUrl(data: Record<string, unknown>): string | null {
  const nestedOutput =
    typeof data.output === "object" && data.output !== null
      ? (data.output as Record<string, unknown>)
      : null;
  const nestedVideo =
    typeof data.video === "object" && data.video !== null
      ? (data.video as Record<string, unknown>)
      : null;

  const candidate =
    data.videoUrl ??
    data.video_url ??
    (typeof data.output === "string" ? data.output : undefined) ??
    nestedOutput?.video_url ??
    nestedOutput?.video ??
    nestedVideo?.url;

  return typeof candidate === "string" && candidate.trim() ? candidate : null;
}

function extractProgress(
  data: Record<string, unknown>,
  status: StatusResponseBody["status"]
): number {
  if (status === "completed") return 100;
  if (typeof data.progress === "number" && Number.isFinite(data.progress)) {
    return Math.max(0, Math.min(100, Math.round(data.progress)));
  }
  return status === "processing" ? 50 : status === "queued" ? 10 : 0;
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new MotionProviderError(
        "The motion API request timed out. Please try again.",
        504
      );
    }
    throw new MotionProviderError(
      `Could not reach the motion API: ${err instanceof Error ? err.message : "Network error"}`,
      502
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const messageFromBody =
      body && typeof body === "object"
        ? (body as Record<string, unknown>).error ??
          (body as Record<string, unknown>).message ??
          (body as Record<string, unknown>).detail
        : undefined;
    const detail =
      typeof messageFromBody === "string"
        ? messageFromBody
        : `Upstream motion API responded with HTTP ${response.status}.`;
    throw new MotionProviderError(detail, response.status >= 500 ? 502 : response.status);
  }

  if (!body || typeof body !== "object") {
    throw new MotionProviderError("Motion API returned an invalid JSON payload.", 502);
  }

  return body as Record<string, unknown>;
}

export async function submitMotionJob(
  input: SubmitMotionJobInput
): Promise<{ jobId: string; status: "queued" }> {
  const { apiUrl, apiKey, provider } = getProviderConfig();
  const payload = buildGeneratePayload(provider, input);

  const data = await fetchJsonWithTimeout(apiUrl, {
    method: "POST",
    headers: buildAuthHeaders(provider, apiKey),
    body: JSON.stringify(payload),
  });

  const jobId = extractJobId(data);
  if (!jobId) {
    throw new MotionProviderError(
      "Motion API response did not include a job ID.",
      502
    );
  }

  return { jobId, status: "queued" };
}

export async function getMotionJobStatus(
  jobId: string
): Promise<StatusResponseBody> {
  const { apiUrl, apiKey, provider } = getProviderConfig();
  const statusUrl = buildStatusUrl(provider, apiUrl, jobId);

  const data = await fetchJsonWithTimeout(statusUrl, {
    method: "GET",
    headers: buildAuthHeaders(provider, apiKey),
  });

  const root =
    typeof data.data === "object" && data.data !== null
      ? (data.data as Record<string, unknown>)
      : data;

  const status = normalizeStatus(root.status ?? data.status);
  const progress = extractProgress(root, status);
  const videoUrl = extractVideoUrl(root) ?? extractVideoUrl(data);
  const rawError = root.error ?? data.error ?? root.message;
  const error =
    status === "failed"
      ? typeof rawError === "string" && rawError.trim()
        ? rawError
        : "Generation failed upstream."
      : null;

  return { id: jobId, status, progress, videoUrl, error };
}
