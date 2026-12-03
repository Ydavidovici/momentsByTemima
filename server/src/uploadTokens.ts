import {createHmac, timingSafeEqual} from "node:crypto";

// An upload_id is a signed, expiring description of one presigned upload, so
// nothing needs storing between "give me upload URLs" and "confirm these":
// the confirm step trusts only what this service signed (delivery, object
// keys, declared size and checksum), never what the browser sends back.

export interface UploadClaim {
    deliveryId: string;
    baseKey: string; // deliveries/<delivery>/<random>
    ext: string;
    filename: string;
    contentType: string;
    size: number;
    sha256: string;
    expiresAt: number; // ms since epoch
}

export const UPLOAD_CLAIM_MS = 60 * 60 * 1000;

export function keysFor(claim: Pick<UploadClaim, "baseKey" | "ext">) {
    return {
        original: `${claim.baseKey}.${claim.ext}`,
        preview: `${claim.baseKey}-preview.jpg`,
        thumb: `${claim.baseKey}-thumb.jpg`,
    };
}

export function signUpload(claim: UploadClaim, secret: string): string {
    const body = Buffer.from(JSON.stringify(claim)).toString("base64url");
    return `${body}.${mac(body, secret)}`;
}

export function verifyUpload(token: unknown, secret: string, now = Date.now()): UploadClaim | null {
    if (typeof token !== "string" || token.length > 4096) return null;
    const [body, signature, extra] = token.split(".");
    if (!body || !signature || extra !== undefined) return null;

    const expected = Buffer.from(mac(body, secret));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

    try {
        const claim = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as UploadClaim;
        return claim.expiresAt > now ? claim : null;
    } catch {
        return null;
    }
}

function mac(body: string, secret: string) {
    return createHmac("sha256", secret).update(body).digest("base64url");
}
