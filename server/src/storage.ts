import {
    CreateBucketCommand,
    DeleteObjectsCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import {getSignedUrl} from "@aws-sdk/s3-request-presigner";
import type {Config} from "./config";

// Object storage for the portal: Cloudflare R2 in production, RustFS on the
// droplet for staging. Browsers only ever get short-lived presigned URLs.

export const UPLOAD_URL_SECONDS = 15 * 60;
export const VIEW_URL_SECONDS = 10 * 60;

export interface PutTarget {
    url: string;
    headers: Record<string, string>;
}

export interface StoredObject {
    size: number;
    sha256?: string;
}

export interface Storage {
    // A PUT bound to the key and content type, and to the SHA-256 when given
    // (storage then rejects a body that doesn't match it).
    presignPut(key: string, options: {contentType: string; sha256?: string}): Promise<PutTarget>;
    presignGet(key: string, options?: {downloadAs?: string}): Promise<string>;
    head(key: string): Promise<StoredObject | null>;
    deleteKeys(keys: string[]): Promise<void>;
    deletePrefix(prefix: string): Promise<number>;
}

export class S3Storage implements Storage {
    private internal: S3Client;
    private signer: S3Client;
    private bucket: string;

    constructor(s3: Config["s3"]) {
        const base = {
            region: s3.region,
            forcePathStyle: true,
            credentials: {accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey},
            // Only send checksums we choose; otherwise the SDK adds a CRC32 of
            // an empty body to presigned PUTs and every browser upload fails.
            requestChecksumCalculation: "WHEN_REQUIRED" as const,
            responseChecksumValidation: "WHEN_REQUIRED" as const,
        };
        this.internal = new S3Client({...base, endpoint: s3.endpoint});
        this.signer = new S3Client({...base, endpoint: s3.publicEndpoint});
        this.bucket = s3.bucket;
    }

    async ensureBucket() {
        try {
            await this.internal.send(new HeadBucketCommand({Bucket: this.bucket}));
        } catch {
            await this.internal.send(new CreateBucketCommand({Bucket: this.bucket}));
        }
    }

    async presignPut(key: string, {contentType, sha256}: {contentType: string; sha256?: string}) {
        const command = new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            ContentType: contentType,
            ...(sha256 ? {ChecksumSHA256: sha256} : {}),
        });
        const url = await getSignedUrl(this.signer, command, {
            expiresIn: UPLOAD_URL_SECONDS,
            // Signed as headers the browser must send, not query parameters,
            // so storage checks them against the actual request.
            signableHeaders: new Set(["content-type"]),
            unhoistableHeaders: new Set(["x-amz-checksum-sha256"]),
        });
        const headers: Record<string, string> = {"Content-Type": contentType};
        if (sha256) headers["x-amz-checksum-sha256"] = sha256;
        return {url, headers};
    }

    async presignGet(key: string, {downloadAs}: {downloadAs?: string} = {}) {
        const command = new GetObjectCommand({
            Bucket: this.bucket,
            Key: key,
            ...(downloadAs ? {ResponseContentDisposition: contentDisposition(downloadAs)} : {}),
        });
        return getSignedUrl(this.signer, command, {expiresIn: VIEW_URL_SECONDS});
    }

    async head(key: string): Promise<StoredObject | null> {
        try {
            const out = await this.internal.send(new HeadObjectCommand({Bucket: this.bucket, Key: key, ChecksumMode: "ENABLED"}));
            return {size: Number(out.ContentLength ?? 0), sha256: out.ChecksumSHA256 ?? undefined};
        } catch (error: any) {
            if (error?.$metadata?.httpStatusCode === 404 || error?.name === "NotFound") return null;
            throw error;
        }
    }

    async deleteKeys(keys: string[]) {
        for (let i = 0; i < keys.length; i += 1000) {
            const chunk = keys.slice(i, i + 1000);
            if (chunk.length === 0) continue;
            await this.internal.send(new DeleteObjectsCommand({
                Bucket: this.bucket,
                Delete: {Objects: chunk.map((Key) => ({Key})), Quiet: true},
            }));
        }
    }

    // Everything under a delivery's prefix, including uploads that were never
    // confirmed.
    async deletePrefix(prefix: string) {
        let removed = 0;
        let token: string | undefined;
        do {
            const page = await this.internal.send(new ListObjectsV2Command({
                Bucket: this.bucket, Prefix: prefix, ContinuationToken: token,
            }));
            const keys = (page.Contents ?? []).map((o) => o.Key!).filter(Boolean);
            await this.deleteKeys(keys);
            removed += keys.length;
            token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
        return removed;
    }
}

// attachment; filename="…" with an RFC 5987 UTF-8 fallback for non-ASCII names.
export function contentDisposition(filename: string) {
    const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
