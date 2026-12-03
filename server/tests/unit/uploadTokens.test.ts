import {describe, expect, test} from "bun:test";
import {keysFor, signUpload, type UploadClaim, verifyUpload} from "../../src/uploadTokens";
import {contentDisposition} from "../../src/storage";
import {loadConfig} from "../../src/config";

const SECRET = "s".repeat(40);
const claim: UploadClaim = {
    deliveryId: "d", baseKey: "deliveries/d/k", ext: "jpg", filename: "a.jpg",
    contentType: "image/jpeg", size: 10, sha256: "x", expiresAt: 2000,
};

describe("upload tokens", () => {
    test("round-trip", () => {
        expect(verifyUpload(signUpload(claim, SECRET), SECRET, 1000)).toEqual(claim);
    });

    test("refuses tampering, other secrets, expiry and junk", () => {
        const token = signUpload(claim, SECRET);
        const [body, sig] = token.split(".");
        const altered = Buffer.from(JSON.stringify({...claim, size: 999})).toString("base64url");
        expect(verifyUpload(`${altered}.${sig}`, SECRET, 1000)).toBeNull();
        expect(verifyUpload(token, "o".repeat(40), 1000)).toBeNull();
        expect(verifyUpload(token, SECRET, 2000)).toBeNull();
        for (const junk of [undefined, 5, "", "a.b.c", `${body}.`, "x".repeat(5000)]) {
            expect(verifyUpload(junk, SECRET, 1000)).toBeNull();
        }
    });

    test("keys", () => {
        expect(keysFor(claim)).toEqual({
            original: "deliveries/d/k.jpg", preview: "deliveries/d/k-preview.jpg", thumb: "deliveries/d/k-thumb.jpg",
        });
    });
});

describe("contentDisposition", () => {
    test("ASCII fallback plus UTF-8 name", () => {
        expect(contentDisposition('Zoë "best".jpg')).toBe(`attachment; filename="Zo_ _best_.jpg"; filename*=UTF-8''Zo%C3%AB%20%22best%22.jpg`);
    });
});

describe("loadConfig", () => {
    const env = {
        SITE_ORIGIN: "https://dev.momentsbytemima.com/", DB_SERVICE_URL: "http://db-service:4001/api/v1/momentsbytemima",
        UPLOAD_TOKEN_SECRET: SECRET, S3_ENDPOINT: "http://storage-dev:9000", S3_BUCKET: "b",
        S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s",
    };

    test("defaults and trimming", () => {
        const config = loadConfig(env);
        expect(config.siteOrigin).toBe("https://dev.momentsbytemima.com");
        expect(config.s3.publicEndpoint).toBe("http://storage-dev:9000");
        expect(config.s3.createBucket).toBe(false);
        expect(config.port).toBe(4010);
    });

    test("names everything missing", () => {
        expect(() => loadConfig({})).toThrow(/SITE_ORIGIN.*S3_SECRET_ACCESS_KEY/);
        expect(() => loadConfig({...env, UPLOAD_TOKEN_SECRET: "short"})).toThrow(/32/);
    });
});
