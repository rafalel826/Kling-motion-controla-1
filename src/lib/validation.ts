import type { Orientation, UploadKind } from "./types";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_PROMPT_LENGTH = 500;

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const ALLOWED_VIDEO_MIME_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
] as const;

const EXTENSION_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

export function inferMimeType(filename: string, providedType?: string): string {
  const normalized = (providedType ?? "").trim().toLowerCase();
  if (normalized && normalized !== "application/octet-stream") {
    return normalized;
  }
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_TO_MIME[ext] ?? normalized;
}

export function getAllowedMimeTypes(kind: UploadKind): readonly string[] {
  return kind === "image" ? ALLOWED_IMAGE_MIME_TYPES : ALLOWED_VIDEO_MIME_TYPES;
}

export function getMaxBytes(kind: UploadKind): number {
  return kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
}

export function validateUploadMeta(params: {
  kind: UploadKind;
  filename: string;
  contentType?: string;
  size: number;
}): { ok: true; mimeType: string } | { ok: false; error: string } {
  const { kind, filename, contentType, size } = params;
  const mimeType = inferMimeType(filename, contentType);
  const allowed = getAllowedMimeTypes(kind);
  const maxBytes = getMaxBytes(kind);

  if (!allowed.includes(mimeType)) {
    const label = kind === "image" ? "PNG, JPG, or WebP" : "MP4, MOV, or WebM";
    return {
      ok: false,
      error: `Unsupported ${kind} format (${mimeType || "unknown"}). Please upload ${label}.`,
    };
  }

  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: `The selected ${kind} file is empty.` };
  }

  if (size > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      error: `The ${kind} exceeds the ${maxMb}MB limit (${formatBytes(size)}).`,
    };
  }

  return { ok: true, mimeType };
}

export function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidOrientation(value: unknown): value is Orientation {
  return value === "match_video" || value === "match_image";
}

export function sanitizeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? "file";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
