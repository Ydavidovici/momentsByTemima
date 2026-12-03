import {afterAll, beforeAll, describe, expect, test} from "bun:test";
import request from "supertest";
import {createApp} from "../../src/app";
import {Notifier, type NotifyEvent} from "../../src/notifier";

const originalLog = console.log;
beforeAll(() => { console.log = () => {}; });
afterAll(() => { console.log = originalLog; });

describe("portal-service app", () => {
    test("GET /healthz", async () => {
        const res = await request(createApp()).get("/healthz");
        expect(res.status).toBe(200);
        expect(res.text).toBe("ok");
    });

    test("every response is noindex, no-referrer, and carries a request id", async () => {
        for (const path of ["/healthz", "/api/v1/nope", "/nope"]) {
            const res = await request(createApp()).get(path);
            expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
            expect(res.headers["referrer-policy"]).toBe("no-referrer");
            expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
            expect(res.headers["x-powered-by"]).toBeUndefined();
        }
    });

    test("unknown routes are JSON 404s", async () => {
        const res = await request(createApp()).get("/api/v1/admin/deliveries");
        expect(res.status).toBe(404);
        expect(res.body).toEqual({message: "Not found"});
    });

    test("access log line has method, path, status, and no query string", async () => {
        const lines: string[] = [];
        console.log = (line: string) => { lines.push(line); };
        try {
            await request(createApp()).get("/healthz?token=abc");
        } finally {
            console.log = () => {};
        }
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^\[HTTP\] GET \/healthz 200 \d+ms id=[0-9a-f-]{36}$/);
        expect(lines[0]).not.toContain("token");
    });

    function capturing() {
        const events: NotifyEvent[] = [];
        const notifier = new Notifier({transports: [{send: e => { events.push(e); }}]});
        return {events, notifier};
    }

    test("unhandled errors return a generic 500 and are reported, redacted", async () => {
        const {events, notifier} = capturing();
        const app = createApp({
            notifier,
            routes: v1 => v1.get("/boom", () => { throw new Error("db down for t@example.com"); }),
        });
        const res = await request(app).get("/api/v1/boom");

        expect(res.status).toBe(500);
        expect(res.body).toEqual({message: "Internal server error"});
        expect(JSON.stringify(res.body)).not.toContain("db down");
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({level: "error", subject: "[App] Unhandled error"});
        expect(JSON.stringify(events[0])).not.toContain("t@example.com");
    });

    test("malformed or oversized JSON is a 4xx, not a reported 500", async () => {
        const {events, notifier} = capturing();
        const app = createApp({notifier, routes: v1 => v1.post("/echo", (req, res) => res.json(req.body))});

        const bad = await request(app).post("/api/v1/echo").set("Content-Type", "application/json").send("{bad json");
        expect(bad.status).toBe(400);

        const big = await request(app).post("/api/v1/echo").send({blob: "x".repeat(200_000)});
        expect(big.status).toBe(413);

        expect(events).toHaveLength(0);
    });
});
