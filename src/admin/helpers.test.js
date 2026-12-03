import {describe, expect, test} from "bun:test";
import {draftBody, gmailDraftUrl, SENDER} from "./gmail.js";
import {fitWithin, MAX_FILE_BYTES, rejectReason, sha256Base64} from "./imaging.js";
import {deliveryStatus, formatBytes} from "./format.js";

describe("gmailDraftUrl", () => {
    const link = "https://momentsbytemima.com/gallery/#abc_DEF-123";

    test("pre-fills recipient, subject and body in Temima's account", () => {
        const url = new URL(gmailDraftUrl({to: "rachel@example.com", clientName: "Rachel Cohen", title: "Cohen Family", link}));
        expect(url.origin).toBe("https://mail.google.com");
        expect(url.searchParams.get("authuser")).toBe(SENDER);
        expect(url.searchParams.get("view")).toBe("cm");
        expect(url.searchParams.get("to")).toBe("rachel@example.com");
        expect(url.searchParams.get("su")).toBe("Your photos: Cohen Family");
        expect(url.searchParams.get("body")).toContain(link);
        expect(url.searchParams.get("body")).toStartWith("Hi Rachel,");
    });

    test("survives characters that need encoding", () => {
        const title = "Levi & Sons — 50% off? #1";
        const url = new URL(gmailDraftUrl({to: "a+b@example.com", clientName: "Zoë", title, link}));
        expect(url.searchParams.get("su")).toBe(`Your photos: ${title}`);
        expect(url.searchParams.get("to")).toBe("a+b@example.com");
        // The fragment must arrive whole, not be cut off as the Gmail URL's own.
        expect(url.hash).toBe("");
        expect(url.searchParams.get("body")).toContain("#abc_DEF-123");
    });

    test("greets generically without a name", () => {
        expect(draftBody({clientName: "  ", link})).toStartWith("Hi,\n");
    });
});

describe("imaging helpers", () => {
    test("fitWithin caps the long edge and never enlarges", () => {
        expect(fitWithin(6000, 4000, 2048)).toEqual({width: 2048, height: 1365});
        expect(fitWithin(3000, 4500, 600)).toEqual({width: 400, height: 600});
        expect(fitWithin(500, 300, 600)).toEqual({width: 500, height: 300});
    });

    test("rejectReason accepts photos and refuses others", () => {
        const make = (type, size = 10) => ({type, size});
        expect(rejectReason(make("image/jpeg"))).toBeNull();
        expect(rejectReason(make("image/heic"))).toMatch(/JPEG/);
        expect(rejectReason(make("application/pdf"))).toMatch(/JPEG/);
        expect(rejectReason(make("image/png", MAX_FILE_BYTES + 1))).toMatch(/Larger/);
        expect(rejectReason(make("image/webp", 0))).toMatch(/Empty/);
    });

    test("sha256Base64 matches the known digest", async () => {
        expect(await sha256Base64(new Blob(["abc"]))).toBe("ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=");
    });
});

describe("format", () => {
    test("formatBytes", () => {
        expect(formatBytes(0)).toBe("0 MB");
        expect(formatBytes(2048)).toBe("2 KB");
        expect(formatBytes(5.5 * 1024 ** 2)).toBe("5.5 MB");
        expect(formatBytes(800 * 1024 ** 2)).toBe("800 MB");
        expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.50 GB");
    });

    test("deliveryStatus puts disabled first", () => {
        expect(deliveryStatus({disabled_at: "x", last_opened_at: "2026-01-01"}).tone).toBe("off");
        expect(deliveryStatus({last_opened_at: "2026-01-01T00:00:00Z"}).tone).toBe("ok");
        expect(deliveryStatus({}).label).toBe("Not opened yet");
    });
});
