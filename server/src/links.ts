import {createHash, randomBytes} from "node:crypto";

// A delivery's link secret: 256 bits from the CSPRNG, base64url (43 chars).
// Only its SHA-256 is stored, so a lost link is replaced by issuing a new one.
const SECRET_BYTES = 32;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateLinkSecret(): string {
    return randomBytes(SECRET_BYTES).toString("base64url");
}

export function isWellFormedSecret(value: unknown): value is string {
    return typeof value === "string" && SECRET_PATTERN.test(value);
}

// Lookups go by hash (an indexed equality match), so no constant-time compare
// is needed: the secret itself is never compared against anything stored.
export function hashLinkSecret(secret: string): string {
    return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function galleryUrl(siteOrigin: string, secret: string): string {
    return `${siteOrigin.replace(/\/+$/, "")}/gallery/#${secret}`;
}
