import crypto from "crypto";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { UploadKind } from "./types";
import { sanitizeFilename } from "./validation";

export interface PresignedUploadResult {
  uploadUrl: string;
  publicUrl: string;
  key: string;
  expiresIn: number;
}

export interface DirectUploadResult {
  publicUrl: string;
  key: string;
}

export interface StorageProvider {
  createPresignedUpload(params: {
    kind: UploadKind;
    filename: string;
    contentType: string;
  }): Promise<PresignedUploadResult>;
  uploadBuffer(params: {
    kind: UploadKind;
    filename: string;
    contentType: string;
    body: Buffer;
  }): Promise<DirectUploadResult>;
}

export class StorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageConfigError";
  }
}

function buildObjectKey(kind: UploadKind, filename: string): string {
  const safeName = sanitizeFilename(filename);
  const id = crypto.randomUUID();
  const folder = kind === "image" ? "images" : "videos";
  return `motion-transfer/${folder}/${Date.now()}-${id}-${safeName}`;
}

function buildPublicUrl(
  bucket: string,
  key: string,
  endpoint?: string,
  publicBaseUrl?: string,
  region?: string
): string {
  if (publicBaseUrl) {
    return `${publicBaseUrl.replace(/\/+$/, "")}/${key}`;
  }
  if (endpoint) {
    return `${endpoint.replace(/\/+$/, "")}/${bucket}/${key}`;
  }
  return `https://${bucket}.s3.${region || "us-east-1"}.amazonaws.com/${key}`;
}

class S3StorageProvider implements StorageProvider {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly endpoint?: string;
  private readonly publicBaseUrl?: string;
  private readonly region: string;

  constructor() {
    const bucket = process.env.STORAGE_BUCKET;
    const accessKeyId = process.env.STORAGE_ACCESS_KEY;
    const secretAccessKey = process.env.STORAGE_SECRET_KEY;
    const endpoint = process.env.STORAGE_ENDPOINT?.trim() || undefined;
    const publicBaseUrl = process.env.STORAGE_PUBLIC_URL?.trim() || undefined;
    const region =
      process.env.STORAGE_REGION?.trim() || (endpoint ? "auto" : "us-east-1");

    const missing: string[] = [];
    if (!bucket) missing.push("STORAGE_BUCKET");
    if (!accessKeyId) missing.push("STORAGE_ACCESS_KEY");
    if (!secretAccessKey) missing.push("STORAGE_SECRET_KEY");

    if (missing.length > 0) {
      throw new StorageConfigError(
        `Missing storage environment variables: ${missing.join(", ")}`
      );
    }

    this.bucket = bucket!;
    this.endpoint = endpoint;
    this.publicBaseUrl = publicBaseUrl;
    this.region = region;
    this.client = new S3Client({
      region,
      endpoint,
      // R2 and most S3-compatible providers work reliably with path-style URLs
      forcePathStyle: Boolean(endpoint),
      credentials: {
        accessKeyId: accessKeyId!,
        secretAccessKey: secretAccessKey!,
      },
    });
  }

  async createPresignedUpload(params: {
    kind: UploadKind;
    filename: string;
    contentType: string;
  }): Promise<PresignedUploadResult> {
    const key = buildObjectKey(params.kind, params.filename);
    const expiresIn = 300; // 5 minutes

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: params.contentType,
    });

    const uploadUrl = await getSignedUrl(this.client, command, { expiresIn });
    const publicUrl = buildPublicUrl(
      this.bucket,
      key,
      this.endpoint,
      this.publicBaseUrl,
      this.region
    );

    return { uploadUrl, publicUrl, key, expiresIn };
  }

  async uploadBuffer(params: {
    kind: UploadKind;
    filename: string;
    contentType: string;
    body: Buffer;
  }): Promise<DirectUploadResult> {
    const key = buildObjectKey(params.kind, params.filename);

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: params.body,
        ContentType: params.contentType,
      })
    );

    const publicUrl = buildPublicUrl(
      this.bucket,
      key,
      this.endpoint,
      this.publicBaseUrl,
      this.region
    );

    return { publicUrl, key };
  }
}

/**
 * Placeholder adapter for Firebase Storage.
 * Install `firebase-admin` and implement the two methods below if you prefer
 * Firebase Storage over S3 / Cloudflare R2.
 */
class FirebaseStorageProvider implements StorageProvider {
  async createPresignedUpload(): Promise<PresignedUploadResult> {
    throw new StorageConfigError(
      "Firebase Storage adapter is not wired yet. Implement FirebaseStorageProvider in src/lib/storage.ts or set STORAGE_PROVIDER=s3."
    );
  }

  async uploadBuffer(): Promise<DirectUploadResult> {
    throw new StorageConfigError(
      "Firebase Storage adapter is not wired yet. Implement FirebaseStorageProvider in src/lib/storage.ts or set STORAGE_PROVIDER=s3."
    );
  }
}

export function getStorageProvider(): StorageProvider {
  const provider = (process.env.STORAGE_PROVIDER || "s3").toLowerCase();
  if (provider === "firebase") {
    return new FirebaseStorageProvider();
  }
  return new S3StorageProvider();
}
