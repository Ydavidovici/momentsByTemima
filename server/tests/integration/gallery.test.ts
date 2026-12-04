import {afterAll, beforeAll, beforeEach, describe, expect, test} from "bun:test";
import request from "supertest";
import {adminRoutes} from "../../src/admin";
import {createApp} from "../../src/app";
import {SESSION_COOKIE, galleryRoutes} from "../../src/gallery";
import {Notifier, type NotifyEvent} from "../../src/notifier";
import {FakeDb, FakeStorage} from "../helpers/fakes";

const SECRET = "x".repeat(40);
const SITE = "https://dev.momentsbytemima.com";
const ADMIN = {"X-User-Id": "7", "X-User-Roles": "admin,user", "X-User-Scopes": "momentsbytemima"};
const SHA = "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=";

const originalLog = console.log;
beforeAll(() => { console.log = () => {}; });
afterAll(() => { console.log = originalLog; });

let db: FakeDb;
let storage: FakeStorage;
let events: NotifyEvent[];

function app(limits?: {sessionPerWindow: number; requestsPerWindow: number; windowMs: number}) {
    const notifier = new Notifier({transports: [{send: (e) => { events.push(e); }}]});
    return createApp({
        notifier,
        routes: (v1) => {
            v1.use("/admin", adminRoutes({db, storage, notifier, siteOrigin: SITE, uploadSecret: SECRET}));
            v1.use("/gallery", galleryRoutes({db, storage, notifier, siteOrigin: SITE, secret: SECRET, limits}));
        },
    });
}

beforeEach(() => {
    db = new FakeDb();
    storage = new FakeStorage();
    events = [];
});

// A delivery with `count` confirmed photos; returns its id and link secret.
async function delivery(title: string, count: number) {
    const server = app();
    const created = await request(server).post("/api/v1/admin/deliveries").set(ADMIN).send({title});
    const id = created.body.delivery.id as string;
    if (count > 0) {
        const files = Array.from({length: count}, (_, i) => ({filename: `${title}-${i}.jpg`, content_type: "image/jpeg", size_bytes: 1000, sha256: SHA}));
        const slots = await request(server).post(`/api/v1/admin/deliveries/${id}/uploads`).set(ADMIN).send({files});
        for (const u of slots.body.uploads) {
            storage.put(u.original.url, {size: 1000, sha256: SHA});
            storage.put(u.preview.url, {size: 200});
            storage.put(u.thumb.url, {size: 50});
        }
        await request(server).post(`/api/v1/admin/deliveries/${id}/files`).set(ADMIN)
            .send({uploads: slots.body.uploads.map((u: any) => ({upload_id: u.upload_id, width: 30, height: 20}))});
    }
    return {id, secret: (created.body.link as string).split("#")[1]!};
}

// The session cookie is Secure (the site is https), so supertest's cookie jar
// won't send it over plain http; pass it along by hand instead.
async function openAs(secret: string, server = app()) {
    const res = await request(server).post("/api/v1/gallery/session").send({secret});
    const cookie = res.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    const agent = {get: (path: string) => request(server).get(path).set("Cookie", cookie)};
    return {agent, res};
}

describe("opening a link", () => {
    test("exchanges the secret for a cookie and shows that delivery's photos", async () => {
        const {secret, id} = await delivery("Cohen", 2);
        const {agent, res} = await openAs(secret);

        expect(res.status).toBe(200);
        expect(res.body.delivery).toEqual({title: "Cohen", photo_count: 2, total_bytes: 2000});
        const cookie = res.headers["set-cookie"]![0]!;
        expect(cookie).toStartWith(`${SESSION_COOKIE}=`);
        expect(cookie).toMatch(/HttpOnly/);
        expect(cookie).toMatch(/Secure/);
        expect(cookie).toMatch(/SameSite=Lax/);
        expect(cookie).toMatch(/Path=\/api\/v1\/gallery/);
        expect(cookie).not.toContain(secret);

        const page = await agent.get("/api/v1/gallery/delivery");
        expect(page.status).toBe(200);
        expect(page.headers["cache-control"]).toBe("no-store");
        expect(page.body.files.map((f: any) => f.filename)).toEqual(["Cohen-0.jpg", "Cohen-1.jpg"]);
        expect(page.body.files[0].thumb_url).toMatch(/-thumb\.jpg\?sig=get$/);
        expect(page.body.files[0].preview_url).toMatch(/-preview\.jpg\?sig=get$/);
        expect(page.body.files[0]).not.toHaveProperty("original_key");
        expect(JSON.stringify(page.body)).not.toContain("client_email");

        expect(db.deliveries.get(id)!.first_opened_at).not.toBeNull();
        expect(events.some((e) => e.subject.includes("first time"))).toBe(true);
    });

    test("a second visit is recorded, not as the first", async () => {
        const {secret} = await delivery("Cohen", 1);
        await openAs(secret);
        events = [];
        await openAs(secret);
        expect(events.map((e) => e.subject)).toContain("[Gallery] Delivery opened");
    });

    test("wrong, malformed and missing secrets look the same", async () => {
        await delivery("Cohen", 1);
        const replies = await Promise.all([
            openAs("A".repeat(43)), openAs("short"), openAs(undefined as any),
        ]);
        for (const {res} of replies) {
            expect(res.status).toBe(404);
            expect(res.body.message).toContain("isn't working");
        }
    });

    test("no secret ever reaches the logs", async () => {
        const {secret} = await delivery("Cohen", 1);
        const {agent} = await openAs(secret);
        await agent.get("/api/v1/gallery/delivery");
        await openAs(secret.slice(0, -1) + (secret.endsWith("A") ? "B" : "A"));
        expect(JSON.stringify(events)).not.toContain(secret);
        expect(JSON.stringify(events)).not.toContain(secret.slice(0, 20));
    });
});

describe("isolation", () => {
    test("one delivery's session never reaches another's photos", async () => {
        const a = await delivery("A", 1);
        const b = await delivery("B", 1);
        const {agent} = await openAs(a.secret);

        const page = await agent.get("/api/v1/gallery/delivery");
        expect(page.body.files.map((f: any) => f.filename)).toEqual(["A-0.jpg"]);

        // Guessing B's file id gets nothing.
        const bFile = [...db.files.values()].find((f) => f.delivery_id === b.id)!;
        expect((await agent.get(`/api/v1/gallery/files/${bFile.id}/download`)).status).toBe(404);
        const all = await agent.get("/api/v1/gallery/downloads");
        expect(all.body.files.map((f: any) => f.filename)).toEqual(["A-0.jpg"]);
    });

    test("no cookie, a forged cookie, or a tampered cookie is refused", async () => {
        const {secret} = await delivery("A", 1);
        const {res} = await openAs(secret);
        const real = res.headers["set-cookie"]![0]!.split(";")[0]!.split("=")[1]!;
        const [body, mac] = real.split(".");
        const forgedBody = Buffer.from(JSON.stringify({h: "0".repeat(64), e: Date.now() + 1e9})).toString("base64url");

        for (const cookie of ["", `${SESSION_COOKIE}=junk`, `${SESSION_COOKIE}=${forgedBody}.${mac}`, `${SESSION_COOKIE}=${body}.x${mac!.slice(1)}`]) {
            const reply = await request(app()).get("/api/v1/gallery/delivery").set("Cookie", cookie);
            expect(reply.status).toBe(401);
        }
    });
});

describe("Temima's controls take effect immediately", () => {
    test("a new link cuts off the old link and existing sessions", async () => {
        const {id, secret} = await delivery("A", 1);
        const {agent} = await openAs(secret);
        expect((await agent.get("/api/v1/gallery/delivery")).status).toBe(200);

        const relink = await request(app()).post(`/api/v1/admin/deliveries/${id}/link`).set(ADMIN);
        expect((await agent.get("/api/v1/gallery/delivery")).status).toBe(401);
        expect((await openAs(secret)).res.status).toBe(404);
        expect((await openAs(relink.body.link.split("#")[1])).res.status).toBe(200);
    });

    test("disabling stops the link and sessions; enabling restores the link", async () => {
        const {id, secret} = await delivery("A", 1);
        const {agent} = await openAs(secret);

        await request(app()).patch(`/api/v1/admin/deliveries/${id}`).set(ADMIN).send({disabled: true});
        expect((await agent.get("/api/v1/gallery/delivery")).status).toBe(401);
        expect((await openAs(secret)).res.status).toBe(404);

        await request(app()).patch(`/api/v1/admin/deliveries/${id}`).set(ADMIN).send({disabled: false});
        expect((await openAs(secret)).res.status).toBe(200);
    });

    test("deleting the delivery ends sessions", async () => {
        const {id, secret} = await delivery("A", 1);
        const {agent} = await openAs(secret);
        await request(app()).delete(`/api/v1/admin/deliveries/${id}`).set(ADMIN);
        expect((await agent.get("/api/v1/gallery/delivery")).status).toBe(401);
    });
});

describe("downloads", () => {
    test("single download is the original with its filename; download all lists every original", async () => {
        const {secret} = await delivery("A", 2);
        const {agent} = await openAs(secret);
        const page = await agent.get("/api/v1/gallery/delivery");

        const one = await agent.get(`/api/v1/gallery/files/${page.body.files[1].id}/download`);
        expect(one.status).toBe(200);
        expect(one.body.url).toMatch(/[0-9a-f-]{36}\.jpg\?sig=get$/);
        expect(one.body.url).not.toContain("preview");

        const all = await agent.get("/api/v1/gallery/downloads");
        expect(all.body.files).toHaveLength(2);
        expect(all.body.files[0]).toMatchObject({filename: "A-0.jpg", size_bytes: 1000});
        expect(events.map((e) => e.subject)).toEqual(expect.arrayContaining(["[Gallery] Photo downloaded", "[Gallery] Download all started"]));
    });
});

describe("rate limits", () => {
    test("link guessing is throttled and logged", async () => {
        await delivery("A", 1);
        const server = app({sessionPerWindow: 3, requestsPerWindow: 100, windowMs: 60_000});
        const statuses: number[] = [];
        for (let i = 0; i < 5; i++) {
            statuses.push((await request(server).post("/api/v1/gallery/session").send({secret: "B".repeat(43)})).status);
        }
        expect(statuses).toEqual([404, 404, 404, 429, 429]);
        expect(events.some((e) => e.level === "warn" && e.subject.includes("Rate limit"))).toBe(true);
        // IPs are hashed in logs.
        expect(JSON.stringify(events)).not.toMatch(/127\.0\.0\.1|::1|::ffff/);
    });
});
