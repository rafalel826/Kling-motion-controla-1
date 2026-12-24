"use client";

import React, { useEffect, useRef, useState } from "react";
import type {
  ApiErrorBody,
  GenerateResponseBody,
  JobStatus,
  Orientation,
  StatusResponseBody,
  UploadKind,
} from "@/lib/types";
import {
  formatBytes,
  MAX_PROMPT_LENGTH,
  validateUploadMeta,
} from "@/lib/validation";

const POLL_INTERVAL_MS = 3000;

const STATUS_STEPS: JobStatus[] = [
  "idle",
  "uploading",
  "queued",
  "processing",
  "completed",
];

const STATUS_LABELS: Record<JobStatus, string> = {
  idle: "Ready",
  uploading: "Uploading media…",
  queued: "Queued on provider…",
  processing: "Generating motion video…",
  completed: "Completed",
  failed: "Failed",
};

interface PresignedApiResponse {
  mode: "presigned";
  uploadUrl: string;
  publicUrl: string;
  key: string;
  contentType: string;
  expiresIn: number;
}

async function readApiError(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as Partial<ApiErrorBody>;
    if (typeof data.error === "string" && data.error.trim()) {
      return data.error;
    }
  } catch {
    // ignore JSON parse failure
  }
  return `Request failed with status ${response.status}.`;
}

async function uploadFileViaPresignedUrl(
  file: File,
  kind: UploadKind,
  signal: AbortSignal
): Promise<string> {
  const presignRes = await fetch("/api/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind,
      filename: file.name,
      contentType: file.type,
      size: file.size,
    }),
    signal,
  });

  if (!presignRes.ok) {
    throw new Error(await readApiError(presignRes));
  }

  const presignData = (await presignRes.json()) as PresignedApiResponse;

  const putRes = await fetch(presignData.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": presignData.contentType },
    body: file,
    signal,
  });

  if (!putRes.ok) {
    throw new Error(
      `Storage upload failed (HTTP ${putRes.status}). Check your bucket CORS policy.`
    );
  }

  return presignData.publicUrl;
}

export default function HomePage() {
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);

  const [orientation, setOrientation] = useState<Orientation>("match_video");
  const [prompt, setPrompt] = useState("");

  const [status, setStatus] = useState<JobStatus>("idle");
  const [progress, setProgress] = useState<number>(0);
  const [jobId, setJobId] = useState<string | null>(null);
  const [resultVideoUrl, setResultVideoUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [dragTarget, setDragTarget] = useState<UploadKind | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isBusy =
    status === "uploading" || status === "queued" || status === "processing";

  // Clean up object URLs on change / unmount
  useEffect(() => {
    return () => {
      if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
    };
  }, [imagePreviewUrl]);

  useEffect(() => {
    return () => {
      if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    };
  }, [videoPreviewUrl]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, []);

  function stopActiveWork() {
    abortRef.current?.abort();
    abortRef.current = null;
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  function selectFile(kind: UploadKind, file: File | null) {
    if (!file) return;
    const validation = validateUploadMeta({
      kind,
      filename: file.name,
      contentType: file.type,
      size: file.size,
    });

    if (!validation.ok) {
      setError(validation.error);
      return;
    }

    setError(null);
    const objectUrl = URL.createObjectURL(file);

    if (kind === "image") {
      setImageFile(file);
      setImagePreviewUrl(objectUrl);
    } else {
      setVideoFile(file);
      setVideoPreviewUrl(objectUrl);
    }
  }

  function handleDrop(kind: UploadKind, event: React.DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragTarget(null);
    if (isBusy) return;
    const file = event.dataTransfer.files?.[0] ?? null;
    selectFile(kind, file);
  }

  function handleReset() {
    stopActiveWork();
    setImageFile(null);
    setVideoFile(null);
    setImagePreviewUrl(null);
    setVideoPreviewUrl(null);
    setPrompt("");
    setOrientation("match_video");
    setStatus("idle");
    setProgress(0);
    setJobId(null);
    setResultVideoUrl(null);
    setError(null);
  }

  function handleCancel() {
    stopActiveWork();
    setStatus("idle");
    setProgress(0);
    setJobId(null);
    setError("Generation canceled.");
  }

  async function pollStatus(id: string, controller: AbortController) {
    try {
      const res = await fetch(`/api/status?id=${encodeURIComponent(id)}`, {
        signal: controller.signal,
        cache: "no-store",
      });

      if (!res.ok) {
        throw new Error(await readApiError(res));
      }

      const data = (await res.json()) as StatusResponseBody;
      setStatus(data.status);
      setProgress(data.progress);

      if (data.status === "completed") {
        if (!data.videoUrl) {
          setStatus("failed");
          setError("Provider reported completion, but no video URL was returned.");
          return;
        }
        setResultVideoUrl(data.videoUrl);
        return;
      }

      if (data.status === "failed") {
        setError(data.error || "Motion video generation failed.");
        return;
      }

      pollTimerRef.current = setTimeout(() => {
        if (!controller.signal.aborted) {
          void pollStatus(id, controller);
        }
      }, POLL_INTERVAL_MS);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setStatus("failed");
      setError(
        err instanceof Error ? err.message : "Failed while checking job status."
      );
    }
  }

  async function handleGenerate(event: React.FormEvent) {
    event.preventDefault();
    if (!imageFile || !videoFile || isBusy) return;

    stopActiveWork();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setResultVideoUrl(null);
    setJobId(null);
    setStatus("uploading");
    setProgress(10);

    try {
      const [imageUrl, videoUrl] = await Promise.all([
        uploadFileViaPresignedUrl(imageFile, "image", controller.signal),
        uploadFileViaPresignedUrl(videoFile, "video", controller.signal),
      ]);

      setProgress(35);

      const genRes = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageUrl,
          videoUrl,
          orientation,
          prompt: prompt.trim() || undefined,
        }),
        signal: controller.signal,
      });

      if (!genRes.ok) {
        throw new Error(await readApiError(genRes));
      }

      const genData = (await genRes.json()) as GenerateResponseBody;
      setJobId(genData.jobId);
      setStatus("queued");
      setProgress(45);

      pollTimerRef.current = setTimeout(() => {
        if (!controller.signal.aborted) {
          void pollStatus(genData.jobId, controller);
        }
      }, POLL_INTERVAL_MS);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setStatus("failed");
      setError(
        err instanceof Error ? err.message : "Something went wrong during generation."
      );
    }
  }

  const activeStepIndex =
    status === "failed" ? -1 : STATUS_STEPS.indexOf(status);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <header className="mb-8">
        <div className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/80 px-3 py-1 text-xs font-medium text-zinc-300">
          <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
          Motion Transfer
        </div>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
          Animate a character with any reference motion
        </h1>
        <p className="mt-1.5 text-sm text-zinc-400">
          Upload a character image and a short reference video to transfer pose,
          timing, and camera movement.
        </p>
      </header>

      <form onSubmit={handleGenerate} className="space-y-6">
        {/* Upload Dropzones */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Character Image */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
              <span>Character Image</span>
              <span className="text-zinc-500">PNG, JPG, WebP · max 10MB</span>
            </div>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                if (!isBusy) setDragTarget("image");
              }}
              onDragLeave={() => setDragTarget(null)}
              onDrop={(e) => handleDrop("image", e)}
              className={[
                "group relative flex min-h-[210px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed p-3 text-center transition",
                dragTarget === "image"
                  ? "border-indigo-400 bg-indigo-500/10"
                  : "border-zinc-700 bg-zinc-900/60 hover:border-zinc-500",
                isBusy ? "pointer-events-none opacity-60" : "",
              ].join(" ")}
            >
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={isBusy}
                onChange={(e) => {
                  selectFile("image", e.target.files?.[0] ?? null);
                  e.target.value = "";
                }}
                className="sr-only"
              />
              {imagePreviewUrl && imageFile ? (
                <div className="flex w-full flex-col items-center gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={imagePreviewUrl}
                    alt="Character preview"
                    className="max-h-40 w-auto rounded-lg object-contain"
                  />
                  <span className="max-w-full truncate text-xs text-zinc-300">
                    {imageFile.name} · {formatBytes(imageFile.size)}
                  </span>
                </div>
              ) : (
                <div className="space-y-1.5 px-2">
                  <p className="text-sm font-medium text-zinc-200">
                    Drop image or click to browse
                  </p>
                  <p className="text-xs text-zinc-500">
                    Clear, well-lit character shot works best
                  </p>
                </div>
              )}
            </label>
          </div>

          {/* Reference Motion Video */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
              <span>Reference Motion Video</span>
              <span className="text-zinc-500">MP4, MOV, WebM · max 50MB</span>
            </div>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                if (!isBusy) setDragTarget("video");
              }}
              onDragLeave={() => setDragTarget(null)}
              onDrop={(e) => handleDrop("video", e)}
              className={[
                "group relative flex min-h-[210px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed p-3 text-center transition",
                dragTarget === "video"
                  ? "border-indigo-400 bg-indigo-500/10"
                  : "border-zinc-700 bg-zinc-900/60 hover:border-zinc-500",
                isBusy ? "pointer-events-none opacity-60" : "",
              ].join(" ")}
            >
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/webm"
                disabled={isBusy}
                onChange={(e) => {
                  selectFile("video", e.target.files?.[0] ?? null);
                  e.target.value = "";
                }}
                className="sr-only"
              />
              {videoPreviewUrl && videoFile ? (
                <div className="flex w-full flex-col items-center gap-2">
                  <video
                    src={videoPreviewUrl}
                    muted
                    playsInline
                    controls
                    onClick={(e) => e.stopPropagation()}
                    className="max-h-40 w-full rounded-lg bg-black object-contain"
                  />
                  <span className="max-w-full truncate text-xs text-zinc-300">
                    {videoFile.name} · {formatBytes(videoFile.size)}
                  </span>
                </div>
              ) : (
                <div className="space-y-1.5 px-2">
                  <p className="text-sm font-medium text-zinc-200">
                    Drop video or click to browse
                  </p>
                  <p className="text-xs text-zinc-500">
                    Short single-subject clip with clear motion
                  </p>
                </div>
              )}
            </label>
          </div>
        </div>

        {/* Optional Controls */}
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 sm:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="orientation"
              className="text-xs font-medium text-zinc-300"
            >
              Orientation / Framing
            </label>
            <select
              id="orientation"
              value={orientation}
              disabled={isBusy}
              onChange={(e) => setOrientation(e.target.value as Orientation)}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-400 disabled:opacity-60"
            >
              <option value="match_video">Match video (match_video)</option>
              <option value="match_image">Match image (match_image)</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <div className="flex items-center justify-between">
              <label
                htmlFor="prompt"
                className="text-xs font-medium text-zinc-300"
              >
                Optional Prompt Notes
              </label>
              <span className="text-[11px] text-zinc-500">
                {prompt.length}/{MAX_PROMPT_LENGTH}
              </span>
            </div>
            <input
              id="prompt"
              type="text"
              maxLength={MAX_PROMPT_LENGTH}
              disabled={isBusy}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. Warm sunset lighting, soft studio background"
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-indigo-400 disabled:opacity-60"
            />
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={!imageFile || !videoFile || isBusy}
            className="inline-flex flex-1 items-center justify-center rounded-xl bg-indigo-500 px-5 py-3 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500 sm:flex-none"
          >
            {isBusy ? STATUS_LABELS[status] : "Generate Motion Video"}
          </button>

          {isBusy ? (
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-xl border border-zinc-700 px-4 py-3 text-sm font-medium text-zinc-300 transition hover:border-zinc-500 hover:text-white"
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={handleReset}
              className="rounded-xl border border-zinc-800 px-4 py-3 text-sm font-medium text-zinc-400 transition hover:border-zinc-600 hover:text-zinc-200"
            >
              Reset
            </button>
          )}
        </div>
      </form>

      {/* Status & Progress */}
      <section
        aria-live="polite"
        className="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-zinc-200">
            Status:{" "}
            <span
              className={
                status === "completed"
                  ? "text-emerald-400"
                  : status === "failed"
                    ? "text-rose-400"
                    : isBusy
                      ? "text-indigo-300"
                      : "text-zinc-400"
              }
            >
              {STATUS_LABELS[status]}
            </span>
          </span>
          {jobId && (
            <span className="font-mono text-[11px] text-zinc-500">
              Job: {jobId}
            </span>
          )}
        </div>

        {/* Step pills */}
        <ol className="mt-3 flex flex-wrap gap-1.5">
          {STATUS_STEPS.map((step, idx) => {
            const isCurrent = status === step;
            const isDone = activeStepIndex > idx || status === "completed";
            return (
              <li
                key={step}
                className={[
                  "rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize",
                  isCurrent
                    ? "border-indigo-400/60 bg-indigo-500/20 text-indigo-200"
                    : isDone
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-zinc-800 bg-zinc-950/60 text-zinc-500",
                ].join(" ")}
              >
                {step}
              </li>
            );
          })}
          {status === "failed" && (
            <li className="rounded-full border border-rose-500/50 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
              failed
            </li>
          )}
        </ol>

        {/* Progress bar */}
        {(isBusy || status === "completed") && (
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className={[
                "h-full rounded-full transition-all duration-300",
                status === "completed" ? "bg-emerald-500" : "bg-indigo-500",
              ].join(" ")}
              style={{ width: `${Math.max(5, Math.min(100, progress))}%` }}
            />
          </div>
        )}

        {/* Error banner */}
        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            {error}
          </p>
        )}
      </section>

      {/* Completed Video Output */}
      {status === "completed" && resultVideoUrl && (
        <section className="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">Result</h2>
            <a
              href={resultVideoUrl}
              download="motion-transfer.mp4"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg bg-emerald-500/90 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              Download Video
            </a>
          </div>
          <video
            src={resultVideoUrl}
            controls
            playsInline
            className="max-h-[480px] w-full rounded-lg bg-black"
          />
        </section>
      )}
    </main>
  );
}
