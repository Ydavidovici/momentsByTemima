import {describe, expect, mock, test} from "bun:test";
import {
    ConsoleTransport,
    Notifier,
    type NotifyEvent,
    type Transport,
    WebhookTransport,
    maskEmail,
    redact,
    redactString,
    splitForDiscord,
    wrapConsoleForNotifier,
} from "../../src/notifier";
import {galleryUrl, generateLinkSecret} from "../../src/links";

class CapturingTransport implements Transport {
    events: NotifyEvent[] = [];
    send(event: NotifyEvent) {
        this.events.push(event);
    }
}

function okFetch() {
    return mock(async (_url: string | URL | Request, _init?: RequestInit) => new Response("ok"));
}

function payloads(fetchImpl: ReturnType<typeof okFetch>) {
    return fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
}

describe("redaction", () => {
    test("masks emails, keeping the first letter and domain", () => {
        expect(maskEmail("temima@gmail.com")).toBe("t•••@gmail.com");
        expect(redactString("sent to cohen.family@example.co.uk")).toBe("sent to c•••@example.co.uk");
    });

    test("strips link secrets from gallery URLs and bare tokens", () => {
        const secret = generateLinkSecret();
        const text = `link ${galleryUrl("https://momentsbytemima.com", secret)} and ${secret}`;
        const out = redactString(text);
        expect(out).not.toContain(secret);
        expect(out).toContain("/gallery/#[redacted]");
    });

    test("strips presigned URLs and bearer tokens", () => {
        const url = "https://acct.r2.cloudflarestorage.com/b/k.jpg?X-Amz-Algorithm=AWS4&X-Amz-Signature=abc123";
        expect(redactString(`got ${url}`)).toBe("got [redacted-url]");
        expect(redactString("Authorization: Bearer abc.def")).toBe("Authorization: Bearer [redacted]");
    });

    test("redacts sensitive keys at any depth and masks email fields", () => {
        const out = redact({
            deliveryId: 7,
            clientEmail: "temima@gmail.com",
            nested: {secret: "s", cookie: "c", presignedUrl: "u", list: [{token: "t"}]},
        });
        expect(out).toEqual({
            deliveryId: 7,
            clientEmail: "t•••@gmail.com",
            nested: {secret: "[redacted]", cookie: "[redacted]", presignedUrl: "[redacted]", list: [{token: "[redacted]"}]},
        });
    });

    test("handles errors and circular references", () => {
        const loop: any = {a: 1};
        loop.self = loop;
        expect(redact(loop)).toEqual({a: 1, self: "[circular]"});

        const err = redact(new Error("failed for t@x.com")) as any;
        expect(err.message).toBe("failed for t•••@x.com");
        expect(err.stack).toContain("Error");
    });

    test("leaves ordinary values alone", () => {
        expect(redactString("60 photos uploaded (812 MB)")).toBe("60 photos uploaded (812 MB)");
        expect(redact({count: 60, ok: true, title: "Cohen Family — Oct 2026"}))
        .toEqual({count: 60, ok: true, title: "Cohen Family — Oct 2026"});
    });
});

describe("Notifier", () => {
    test("redacts before any transport sees the event", async () => {
        const cap = new CapturingTransport();
        const secret = generateLinkSecret();
        await new Notifier({transports: [cap]}).warn(`Invalid link ${secret}`, {linkSecret: secret});

        const [event] = cap.events;
        expect(JSON.stringify(event)).not.toContain(secret);
        expect(event?.level).toBe("warn");
    });

    test("drops events below the minimum level", async () => {
        const cap = new CapturingTransport();
        const notifier = new Notifier({minLevel: "warn", transports: [cap]});
        await notifier.info("quiet");
        await notifier.error("loud");
        expect(cap.events.map(e => e.subject)).toEqual(["loud"]);
    });

    test("one failing transport doesn't stop the others", async () => {
        const cap = new CapturingTransport();
        const broken: Transport = {send: () => { throw new Error("boom"); }};
        const restoreError = console.error;
        console.error = () => {};
        try {
            await new Notifier({transports: [broken, cap]}).info("still delivered");
        } finally {
            console.error = restoreError;
        }
        expect(cap.events).toHaveLength(1);
    });
});

describe("WebhookTransport", () => {
    const event = (level: NotifyEvent["level"], subject = "s"): NotifyEvent =>
        ({level, subject, details: null, timestamp: ""});

    test("is disabled without a url or token", async () => {
        const fetchImpl = okFetch();
        const t = new WebhookTransport({url: "", token: "", fetchImpl});
        expect(t.enabled).toBe(false);
        await t.send(event("error"));
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test("info goes to logs only", async () => {
        const fetchImpl = okFetch();
        await new WebhookTransport({url: "http://bot/notify", token: "k", project: "p", fetchImpl})
        .send(event("info", "Delivery created"));

        const sent = payloads(fetchImpl);
        expect(sent.map(p => p.channel)).toEqual(["logs"]);
        expect(sent[0]).toMatchObject({project: "p", status: "success"});
        expect(sent[0].message).toContain("[ INFO ] Delivery created");
        expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({Authorization: "Bearer k"});
    });

    test("warn and above also go to notifications", async () => {
        const fetchImpl = okFetch();
        const t = new WebhookTransport({url: "http://bot/notify", token: "k", fetchImpl});
        await t.send(event("warn"));
        await t.send(event("fatal"));

        const sent = payloads(fetchImpl);
        expect(sent.map(p => p.channel)).toEqual(["logs", "notifications", "logs", "notifications"]);
        expect(sent.map(p => p.status)).toEqual(["success", "success", "error", "error"]);
    });

    test("splits messages over Discord's limit", async () => {
        const fetchImpl = okFetch();
        await new WebhookTransport({url: "http://bot/notify", token: "k", fetchImpl})
        .send(event("info", "x".repeat(4500)));

        const sent = payloads(fetchImpl);
        expect(sent).toHaveLength(3);
        for (const p of sent) expect(p.message.length).toBeLessThanOrEqual(2000);
        expect(splitForDiscord("")).toEqual([""]);
    });

    test("a discord-bot outage resolves instead of throwing", async () => {
        const fetchImpl = mock(async () => { throw new Error("ECONNREFUSED"); });
        const restoreError = console.error;
        const logged: unknown[][] = [];
        console.error = (...args: unknown[]) => { logged.push(args); };
        try {
            await new WebhookTransport({url: "http://bot/notify", token: "k", fetchImpl: fetchImpl as any})
            .send(event("error"));
        } finally {
            console.error = restoreError;
        }
        expect(String(logged[0]?.[0])).toContain("[Notifier]");
    });
});

describe("wrapConsoleForNotifier", () => {
    test("forwards console output to non-console transports, skipping [HTTP] and [Notifier]", async () => {
        const cap = new CapturingTransport();
        const consoleT = new ConsoleTransport();
        const consoleSend = mock(() => {});
        consoleT.send = consoleSend;
        const notifier = new Notifier({transports: [consoleT, cap]});

        const original = {log: console.log, warn: console.warn, error: console.error, info: console.info};
        console.log = console.warn = console.error = console.info = () => {};
        const restore = wrapConsoleForNotifier(notifier);
        try {
            console.log("hello");
            console.warn("careful");
            console.log("[HTTP] GET /healthz 200 1ms");
            console.error("[Notifier] Discord webhook failed");
            await Bun.sleep(0);
        } finally {
            restore();
            Object.assign(console, original);
        }

        expect(cap.events.map(e => [e.level, e.subject])).toEqual([["info", "hello"], ["warn", "careful"]]);
        // stdout already got the line from the real console; no double print.
        expect(consoleSend).not.toHaveBeenCalled();
    });
});
