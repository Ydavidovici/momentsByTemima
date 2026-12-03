import {describe, expect, test} from "bun:test";
import {draftBody, gmailDraftUrl, SENDER} from "../../../src/admin/lib/gmail.js";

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
