import {describe, expect, test} from "bun:test";
import {galleryUrl, generateLinkSecret, hashLinkSecret, isWellFormedSecret} from "../../src/links";

describe("link secrets", () => {
    test("are 256-bit, URL-safe, and unique", () => {
        const secrets = new Set(Array.from({length: 1000}, generateLinkSecret));
        expect(secrets.size).toBe(1000);
        for (const secret of secrets) {
            expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
            expect(Buffer.from(secret, "base64url")).toHaveLength(32);
        }
    });

    test("hash deterministically to SHA-256 hex, never the secret itself", () => {
        const secret = generateLinkSecret();
        const hash = hashLinkSecret(secret);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(hashLinkSecret(secret)).toBe(hash);
        expect(hashLinkSecret(generateLinkSecret())).not.toBe(hash);
        expect(hash).not.toContain(secret);
    });

    test("well-formedness check rejects anything but a generated secret", () => {
        expect(isWellFormedSecret(generateLinkSecret())).toBe(true);
        for (const bad of ["", "short", "a".repeat(44), "a".repeat(42) + "=", "a".repeat(42) + "/", null, 42, {}]) {
            expect(isWellFormedSecret(bad)).toBe(false);
        }
    });

    test("gallery URL puts the secret in the fragment", () => {
        const secret = generateLinkSecret();
        const url = new URL(galleryUrl("https://momentsbytemima.com/", secret));
        expect(url.pathname).toBe("/gallery/");
        expect(url.hash).toBe(`#${secret}`);
        expect(url.search).toBe("");
    });
});
