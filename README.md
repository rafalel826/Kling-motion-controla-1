# Kling-Style Motion Transfer (Next.js App Router)

A minimal, mobile-friendly single-page web app that transfers motion from a reference video onto a character image. All API keys and storage credentials stay strictly server-side.

## Architecture

- **`src/app/page.tsx`** — Upload dropzones (image max 10 MB, video max 50 MB), orientation/prompt controls, job status stepper (`idle` → `uploading` → `queued` → `processing` → `completed` / `failed`), cancel/reset, and `<video controls playsInline>` preview with download link.
- **`src/app/api/upload/route.ts`** — Supports both presigned upload URLs (`application/json`, recommended for large videos) and direct `multipart/form-data` uploads. Enforces MIME type and size limits via `src/lib/validation.ts`.
- **`src/app/api/generate/route.ts`** — Validates inputs and submits jobs to the configured motion provider via `src/lib/motionProvider.ts`. Returns `{ jobId, status: "queued" }`.
- **`src/app/api/status/route.ts`** — Queries upstream job status and returns `{ id, status, progress, videoUrl, error }`.
- **`src/lib/storage.ts`** — S3 / Cloudflare R2 adapter (presigned PUT + server-side upload) with a `StorageProvider` interface and `FirebaseStorageProvider` stub.
- **`src/lib/motionProvider.ts`** — Swappable provider payload/status mapper (`generic`, `fal`, `replicate`, `kling`).

## Run Locally

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy environment variables:
   ```bash
   cp .env.example .env.local
   ```
   Fill in `MOTION_API_URL`, `MOTION_API_KEY`, and your object storage credentials (`STORAGE_BUCKET`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_URL`).
3. Configure **CORS** on your S3/R2 bucket to allow browser `PUT` requests from `http://localhost:3000` (and your production domain), exposing `ETag` if needed, with `Content-Type` allowed in `AllowedHeaders`.
4. Start the dev server:
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `MOTION_API_URL` | Yes | Upstream motion-control endpoint URL |
| `MOTION_API_KEY` | Yes | API key (server-side only) |
| `MOTION_PROVIDER` | No | Payload adapter: `generic` (default), `fal`, `replicate`, or `kling` |
| `STORAGE_BUCKET` | Yes | S3 / R2 bucket name |
| `STORAGE_ACCESS_KEY` | Yes | Storage access key ID |
| `STORAGE_SECRET_KEY` | Yes | Storage secret access key |
| `STORAGE_ENDPOINT` | R2/Custom | S3-compatible endpoint (omit for AWS S3) |
| `STORAGE_REGION` | No | Defaults to `auto` when endpoint is set, else `us-east-1` |
| `STORAGE_PUBLIC_URL` | Recommended | Public base URL readable by the motion API |
| `STORAGE_PROVIDER` | No | `s3` (default) or `firebase` |

## Swapping Motion Providers

Open `src/lib/motionProvider.ts` and adjust `buildGeneratePayload`, `buildAuthHeaders`, and `buildStatusUrl` to match your exact provider endpoint (fal.ai, Replicate, or a Kling API aggregator).

## Deploy

Deploy directly to Vercel (or any Node.js host):

1. Push this repo to GitHub and import it in Vercel.
2. Add the environment variables from `.env.example` in **Project Settings → Environment Variables**.
3. Ensure your object storage bucket allows `PUT` CORS requests from your deployed domain and serves uploaded objects at `STORAGE_PUBLIC_URL` so the upstream motion provider can fetch them.
4. Deploy. Because the UI uses presigned PUT uploads, 10 MB images and 50 MB videos bypass serverless request body size limits.
