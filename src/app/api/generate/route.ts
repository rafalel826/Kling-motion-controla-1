import { NextResponse } from "next/server";
import { MotionProviderError, submitMotionJob } from "@/lib/motionProvider";
import type { GenerateRequestBody } from "@/lib/types";
import {
  isValidHttpUrl,
  isValidOrientation,
  MAX_PROMPT_LENGTH,
} from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let body: Partial<GenerateRequestBody>;
  try {
    body = (await request.json()) as Partial<GenerateRequestBody>;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 }
    );
  }

  const { imageUrl, videoUrl, orientation = "match_video", prompt = "" } = body;

  if (!isValidHttpUrl(imageUrl)) {
    return NextResponse.json(
      { error: 'A valid http(s) "imageUrl" is required.', code: "INVALID_IMAGE_URL" },
      { status: 400 }
    );
  }

  if (!isValidHttpUrl(videoUrl)) {
    return NextResponse.json(
      { error: 'A valid http(s) "videoUrl" is required.', code: "INVALID_VIDEO_URL" },
      { status: 400 }
    );
  }

  if (!isValidOrientation(orientation)) {
    return NextResponse.json(
      {
        error: 'Field "orientation" must be "match_video" or "match_image".',
        code: "INVALID_ORIENTATION",
      },
      { status: 400 }
    );
  }

  if (typeof prompt !== "string" || prompt.length > MAX_PROMPT_LENGTH) {
    return NextResponse.json(
      {
        error: `Field "prompt" must be a string up to ${MAX_PROMPT_LENGTH} characters.`,
        code: "INVALID_PROMPT",
      },
      { status: 400 }
    );
  }

  try {
    const result = await submitMotionJob({
      imageUrl,
      videoUrl,
      orientation,
      prompt: prompt.trim() || undefined,
    });

    return NextResponse.json(result, { status: 202 });
  } catch (err) {
    if (err instanceof MotionProviderError) {
      return NextResponse.json(
        { error: err.message, code: "PROVIDER_ERROR" },
        { status: err.statusCode }
      );
    }
    console.error("[/api/generate] error:", err);
    return NextResponse.json(
      { error: "Failed to start motion generation.", code: "GENERATE_FAILED" },
      { status: 500 }
    );
  }
}
