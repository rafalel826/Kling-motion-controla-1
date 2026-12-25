import { NextResponse } from "next/server";
import { getMotionJobStatus, MotionProviderError } from "@/lib/motionProvider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const jobId = searchParams.get("id")?.trim();

  if (!jobId) {
    return NextResponse.json(
      { error: 'Query parameter "id" is required.', code: "MISSING_JOB_ID" },
      { status: 400 }
    );
  }

  // Guard against overly long or suspicious IDs being interpolated into URLs
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(jobId)) {
    return NextResponse.json(
      { error: "Invalid job ID format.", code: "INVALID_JOB_ID" },
      { status: 400 }
    );
  }

  try {
    const status = await getMotionJobStatus(jobId);
    return NextResponse.json(status);
  } catch (err) {
    if (err instanceof MotionProviderError) {
      return NextResponse.json(
        { error: err.message, code: "PROVIDER_ERROR" },
        { status: err.statusCode }
      );
    }
    console.error("[/api/status] error:", err);
    return NextResponse.json(
      { error: "Failed to fetch job status.", code: "STATUS_FAILED" },
      { status: 500 }
    );
  }
}
