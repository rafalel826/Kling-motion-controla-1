export type JobStatus =
  | "idle"
  | "uploading"
  | "queued"
  | "processing"
  | "completed"
  | "failed";

export type Orientation = "match_video" | "match_image";

export type UploadKind = "image" | "video";

export interface GenerateRequestBody {
  imageUrl: string;
  videoUrl: string;
  orientation?: Orientation;
  prompt?: string;
}

export interface GenerateResponseBody {
  jobId: string;
  status: "queued";
}

export interface StatusResponseBody {
  id: string;
  status: Exclude<JobStatus, "idle" | "uploading">;
  progress: number;
  videoUrl: string | null;
  error: string | null;
}

export interface ApiErrorBody {
  error: string;
  code?: string;
}
