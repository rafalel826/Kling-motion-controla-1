import { NextResponse } from "next/server";
import { getStorageProvider, StorageConfigError } from "@/lib/storage";
import type { UploadKind } from "@/lib/types";
import { validateUploadMeta } from "@/lib/validation";

export const runtime = "nodejs";

function parseUploadKind(value: unknown): UploadKind | null {
  return value === "image" || value === "video" ? value : null;
}

export async function POST(request: Request) {
  try {
    const contentTypeHeader = request.headers.get("content-type") ?? "";

    // Mode 1: Presigned URL request (JSON body) — avoids serverless body size limits
    if (contentTypeHeader.includes("application/json")) {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON request body.", code: "INVALID_JSON" },
          { status: 400 }
        );
      }

      const kind = parseUploadKind(body.kind);
      if (!kind) {
        return NextResponse.json(
          { error: 'Field "kind" must be "image" or "video".', code: "INVALID_KIND" },
          { status: 400 }
        );
      }

      const filename = typeof body.filename === "string" ? body.filename : "";
      const contentType =
        typeof body.contentType === "string" ? body.contentType : "";
      const size = typeof body.size === "number" ? body.size : NaN;

      if (!filename.trim()) {
        return NextResponse.json(
          { error: 'Field "filename" is required.', code: "MISSING_FILENAME" },
          { status: 400 }
        );
      }

      const validation = validateUploadMeta({ kind, filename, contentType, size });
      if (!validation.ok) {
        return NextResponse.json(
          { error: validation.error, code: "INVALID_FILE" },
          { status: 400 }
        );
      }

      const storage = getStorageProvider();
      const presigned = await storage.createPresignedUpload({
        kind,
        filename,
        contentType: validation.mimeType,
      });

      return NextResponse.json({
        mode: "presigned",
        contentType: validation.mimeType,
        ...presigned,
      });
    }

    // Mode 2: Direct multipart/form-data upload through the server
    if (contentTypeHeader.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      const kindField = formData.get("kind");

      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: 'Missing "file" field in form-data.', code: "MISSING_FILE" },
          { status: 400 }
        );
      }

      const kind = parseUploadKind(kindField);
      if (!kind) {
        return NextResponse.json(
          { error: 'Field "kind" must be "image" or "video".', code: "INVALID_KIND" },
          { status: 400 }
        );
      }

      const validation = validateUploadMeta({
        kind,
        filename: file.name,
        contentType: file.type,
        size: file.size,
      });
      if (!validation.ok) {
        return NextResponse.json(
          { error: validation.error, code: "INVALID_FILE" },
          { status: 400 }
        );
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const storage = getStorageProvider();
      const result = await storage.uploadBuffer({
        kind,
        filename: file.name,
        contentType: validation.mimeType,
        body: buffer,
      });

      return NextResponse.json({
        mode: "direct",
        publicUrl: result.publicUrl,
        key: result.key,
        contentType: validation.mimeType,
        size: file.size,
      });
    }

    return NextResponse.json(
      {
        error:
          "Unsupported Content-Type. Send application/json for a presigned URL or multipart/form-data for a direct upload.",
        code: "UNSUPPORTED_CONTENT_TYPE",
      },
      { status: 415 }
    );
  } catch (err) {
    if (err instanceof StorageConfigError) {
      return NextResponse.json(
        { error: err.message, code: "STORAGE_NOT_CONFIGURED" },
        { status: 500 }
      );
    }
    console.error("[/api/upload] error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Upload failed: ${err.message}`
            : "Unexpected upload error.",
        code: "UPLOAD_FAILED",
      },
      { status: 500 }
    );
  }
}
