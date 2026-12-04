import {afterAll, beforeAll, beforeEach, describe, expect, test} from "bun:test";
import request from "supertest";
import {adminRoutes} from "../../src/admin";
import {createApp} from "../../src/app";
import {DbError} from "../../src/db";
import {hashLinkSecret} from "../../src/links";
import {Notifier, type NotifyEvent} from "../../src/notifier";
import {signUpload, UPLOAD_CLAIM_MS} from "../../src/uploadTokens";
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
let clock: number;

function app() {
    const notifier = new Notifier({transports: [{send: (e) => { events.push(e); }}]});
    return createApp({
        notifier,
        routes: (v1) => v1.use("/admin", adminRoutes({db, storage, notifier, siteOrigin: SITE, uploadSecret: SECRET, now: () => clock})),
    });
}

const as = (headers: Record<string, string>) => {
    const agent = request(app());
    return {
        get: (p: string) => agent.get(p).set(headers),
        post: (p: string, body?: object) => agent.post(p).set(headers).send(body),
        patch: (p: string, body?: object) => agent.patch(p).set(headers).send(body),
        delete: (p: string) => agent.delete(p).set(headers),
    };
};
const admin = () => as(ADMIN);

beforeEach(() => {
    db = new FakeDb();
    storage = new FakeStorage();
    events = [];
    clock = Date.parse("2026-12-03T12:00:00Z");
});

async function createDelivery(body: object = {title: "Cohen Family", client_name: "Rachel", client_email: "rachel@example.com"}) {
    const res = await admin().post("/api/v1/admin/deliveries", body);
    expect(res.status).toBe(201);
    return res.body as {delivery: {id: string}; link: string};
}

const photo = (name = "a.jpg", size = 1000) => ({filename: name, content_type: "image/jpeg", size_bytes: size, sha256: SHA});

// Ask for upload URLs, "PUT" all three objects, return the upload ids.
async function uploadAll(id: string, files = [photo()], put = (u: any) => {
    storage.put(u.original.url, {size: files[0]!.size_bytes, sha256: SHA});
    storage.put(u.preview.url, {size: 300});
    storage.put(u.thumb.url, {size: 50});
}) {
    const res = await admin().post(`/api/v1/admin/deliveries/${id}/uploads`, {batch_id: "b1", files});
    expect(res.status).toBe(200);
    res.body.uploads.forEach(put);
    return res.body.uploads.map((u: any) => u.upload_id) as string[];
}

describe("admin gate", () => {
    test("refuses requests that didn't come through the gateway check", async () => {
        const attempts: Record<string, string>[] = [
            {}, {"X-User-Id": "7"}, {...ADMIN, "X-User-Roles": "user"}, {...ADMIN, "X-User-Scopes": "jewkiebot"},
        ];
        for (const headers of attempts) {
            const res = await as(headers).get("/api/v1/admin/deliveries");
            expect(res.status).toBe(403);
        }
        expect(events.some((e) => e.level === "warn" && e.subject.includes("gateway"))).toBe(true);
    });

    test("lets the admin in", async () => {
        const res = await admin().get("/api/v1/admin/deliveries");
        expect(res.status).toBe(200);
        expect(res.body).toEqual({deliveries: []});
    });
});

describe("deliveries", () => {
    test("create returns the link once and stores only its hash", async () => {
        const {delivery, link} = await createDelivery();
        expect(link).toMatch(/^https:\/\/dev\.momentsbytemima\.com\/gallery\/#[A-Za-z0-9_-]{43}$/);
        const stored = db.deliveries.get(delivery.id)!;
        expect(stored.token_hash).toBe(hashLinkSecret(link.split("#")[1]!));
        expect(JSON.stringify(stored)).not.toContain(link.split("#")[1]);
        // Never in logs either; the email is masked.
        expect(JSON.stringify(events)).not.toContain(link.split("#")[1]);
        expect(JSON.stringify(events)).not.toContain("rachel@example.com");
    });

    test("validates fields", async () => {
        expect((await admin().post("/api/v1/admin/deliveries", {})).status).toBe(400);
        expect((await admin().post("/api/v1/admin/deliveries", {title: "   "})).status).toBe(400);
        expect((await admin().post("/api/v1/admin/deliveries", {title: "x", client_email: "nope"})).status).toBe(400);
        expect((await admin().post("/api/v1/admin/deliveries", {title: "x".repeat(201)})).status).toBe(400);
        expect((await admin().post("/api/v1/admin/deliveries", {title: 5})).status).toBe(400);
    });

    test("edit, disable and enable", async () => {
        const {delivery} = await createDelivery();
        const path = `/api/v1/admin/deliveries/${delivery.id}`;

        let res = await admin().patch(path, {title: "Renamed", client_name: "R. Cohen"});
        expect(res.body.delivery).toMatchObject({title: "Renamed", client_name: "R. Cohen"});

        res = await admin().patch(path, {disabled: true});
        expect(res.body.delivery.disabled_at).toBe("2026-12-03T12:00:00.000Z");
        res = await admin().patch(path, {disabled: false});
        expect(res.body.delivery.disabled_at).toBeNull();

        expect((await admin().patch(path, {disabled: "yes"})).status).toBe(400);
        expect((await admin().patch(path, {})).status).toBe(400);
        expect(events.map((e) => e.subject)).toContain("[Admin] Delivery disabled");
    });

    test("new link replaces the old hash", async () => {
        const {delivery, link} = await createDelivery();
        const res = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/link`);
        expect(res.status).toBe(200);
        expect(res.body.link).not.toBe(link);
        expect(db.deliveries.get(delivery.id)!.token_hash).toBe(hashLinkSecret(res.body.link.split("#")[1]));
    });

    test("unknown and malformed ids are 404s", async () => {
        for (const path of ["/deliveries/not-a-uuid", `/deliveries/${crypto.randomUUID()}`]) {
            expect((await admin().get(`/api/v1/admin${path}`)).status).toBe(404);
            expect((await admin().patch(`/api/v1/admin${path}`, {title: "x"})).status).toBe(404);
            expect((await admin().delete(`/api/v1/admin${path}`)).status).toBe(404);
        }
        expect((await admin().delete(`/api/v1/admin/files/${crypto.randomUUID()}`)).status).toBe(404);
    });

    test("delete removes every object under the delivery, including unconfirmed uploads", async () => {
        const {delivery} = await createDelivery();
        const ids = await uploadAll(delivery.id);
        await admin().post(`/api/v1/admin/deliveries/${delivery.id}/files`, {uploads: [{upload_id: ids[0], width: 10, height: 10}]});
        await uploadAll(delivery.id); // never confirmed
        const other = await createDelivery({title: "Other"});
        await uploadAll(other.delivery.id);
        expect(storage.objects.size).toBe(9);

        expect((await admin().delete(`/api/v1/admin/deliveries/${delivery.id}`)).status).toBe(204);
        expect(db.deliveries.has(delivery.id)).toBe(false);
        expect([...storage.objects.keys()].every((k) => k.startsWith(`deliveries/${other.delivery.id}/`))).toBe(true);
    });
});

describe("uploads", () => {
    test("full flow: presign, upload, confirm, list with thumbnails", async () => {
        const {delivery} = await createDelivery();
        const res = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/uploads`, {batch_id: "b1", files: [photo("IMG 1.jpg", 1234)]});
        const [slot] = res.body.uploads;

        // The original's PUT is bound to type and checksum; keys are random, not the filename.
        expect(slot.original.headers).toEqual({"Content-Type": "image/jpeg", "x-amz-checksum-sha256": SHA});
        expect(slot.preview.headers).toEqual({"Content-Type": "image/jpeg"});
        const original = storage.presigned.find((p) => p.sha256)!;
        expect(original.key).toMatch(new RegExp(`^deliveries/${delivery.id}/[0-9a-f-]{36}\\.jpg$`));
        expect(original.key).not.toContain("IMG");

        storage.put(slot.original.url, {size: 1234, sha256: SHA});
        storage.put(slot.preview.url, {size: 300});
        storage.put(slot.thumb.url, {size: 50});

        const confirm = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/files`, {
            batch_id: "b1", uploads: [{upload_id: slot.upload_id, width: 4000, height: 3000}],
        });
        expect(confirm.status).toBe(200);
        expect(confirm.body.failed).toEqual([]);
        expect(confirm.body.files[0]).toMatchObject({filename: "IMG 1.jpg", size_bytes: 1234, width: 4000, height: 3000, position: 0});
        expect(confirm.body.files[0].original_key).toBeUndefined();
        expect(confirm.body.files[0].sha256).toBeUndefined();

        const detail = await admin().get(`/api/v1/admin/deliveries/${delivery.id}`);
        expect(detail.body.delivery.file_count).toBe(1);
        expect(detail.body.files[0].thumb_url).toMatch(/-thumb\.jpg\?sig=get$/);

        const added = events.find((e) => e.subject === "[Upload] Photos added")!;
        expect(added.details).toMatchObject({count: 1, batchId: "b1"});
    });

    test("rejects bad upload requests", async () => {
        const {delivery} = await createDelivery();
        const path = `/api/v1/admin/deliveries/${delivery.id}/uploads`;
        const bad = [
            {files: []},
            {files: [{...photo(), content_type: "image/heic"}]},
            {files: [{...photo(), size_bytes: 51 * 1024 * 1024}]},
            {files: [{...photo(), sha256: "nope"}]},
            {files: [{...photo(), filename: ""}]},
            {files: Array.from({length: 21}, () => photo())},
        ];
        for (const body of bad) expect((await admin().post(path, body)).status).toBe(400);
        expect(storage.presigned).toHaveLength(0);
    });

    test("confirm fails what didn't arrive or doesn't match, and cleans it up", async () => {
        const {delivery} = await createDelivery();
        const files = [photo("missing.jpg"), photo("short.jpg"), photo("badsum.jpg"), photo("ok.jpg")];
        const res = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/uploads`, {files});
        const [missing, short, badsum, ok] = res.body.uploads;
        const putAll = (u: any, original: {size: number; sha256?: string}) => {
            storage.put(u.original.url, original);
            storage.put(u.preview.url, {size: 300});
            storage.put(u.thumb.url, {size: 50});
        };
        storage.put(missing.original.url, {size: 1000, sha256: SHA}); // previews never arrived
        putAll(short, {size: 999, sha256: SHA});
        putAll(badsum, {size: 1000, sha256: "A".repeat(43) + "="});
        putAll(ok, {size: 1000}); // storage that doesn't report checksums: size only

        const confirm = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/files`, {
            uploads: [missing, short, badsum, ok].map((u: any) => ({upload_id: u.upload_id, width: 10, height: 10})),
        });
        expect(confirm.body.files.map((f: any) => f.filename)).toEqual(["ok.jpg"]);
        expect(confirm.body.failed).toHaveLength(3);
        expect(storage.objects.size).toBe(3); // only ok.jpg's three objects remain
        expect(events.filter((e) => e.level === "error" && e.subject.includes("mismatch"))).toHaveLength(2);
    });

    test("confirm keeps the order photos were sent in, however long each check takes", async () => {
        const {delivery} = await createDelivery();
        const names = ["1.jpg", "2.jpg", "3.jpg", "4.jpg"];
        const ids = await uploadAll(delivery.id, names.map((n) => photo(n)));
        // Earlier photos answer later (big files), as on staging.
        const head = storage.head.bind(storage);
        storage.head = async (key: string) => {
            const order = ids.findIndex((_, i) => key.includes(storage.presigned.filter((p) => p.method === "PUT")[i * 3]!.key.replace(/\.jpg$/, "")));
            await Bun.sleep((names.length - order) * 5);
            return head(key);
        };

        const confirm = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/files`, {
            uploads: ids.map((upload_id) => ({upload_id, width: 10, height: 10})),
        });
        expect(confirm.body.files.map((f: any) => f.filename)).toEqual(names);
        expect(confirm.body.files.map((f: any) => f.position)).toEqual([0, 1, 2, 3]);
    });

    test("confirm only trusts upload ids this service signed for this delivery", async () => {
        const a = await createDelivery();
        const b = await createDelivery({title: "B"});
        const [idForA] = await uploadAll(a.delivery.id);
        const forged = signUpload({
            deliveryId: b.delivery.id, baseKey: `deliveries/${b.delivery.id}/x`, ext: "jpg", filename: "x.jpg",
            contentType: "image/jpeg", size: 1000, sha256: SHA, expiresAt: clock + 1000,
        }, "y".repeat(40));

        const res = await admin().post(`/api/v1/admin/deliveries/${b.delivery.id}/files`, {
            uploads: [{upload_id: idForA, width: 1, height: 1}, {upload_id: forged, width: 1, height: 1}, {upload_id: "junk", width: 1, height: 1}],
        });
        expect(res.body.files).toEqual([]);
        expect(res.body.failed.map((f: any) => f.reason)).toEqual([
            "Upload belongs to a different delivery",
            expect.stringContaining("expired"),
            expect.stringContaining("expired"),
        ]);
        expect(db.files.size).toBe(0);
    });

    test("expired upload ids are refused", async () => {
        const {delivery} = await createDelivery();
        const [id] = await uploadAll(delivery.id);
        clock += UPLOAD_CLAIM_MS + 1;
        const res = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/files`, {uploads: [{upload_id: id, width: 1, height: 1}]});
        expect(res.body.failed[0].reason).toContain("expired");
    });

    test("removing one photo deletes its three objects", async () => {
        const {delivery} = await createDelivery();
        const [id] = await uploadAll(delivery.id);
        const confirm = await admin().post(`/api/v1/admin/deliveries/${delivery.id}/files`, {uploads: [{upload_id: id, width: 1, height: 1}]});
        const fileId = confirm.body.files[0].id;

        expect((await admin().delete(`/api/v1/admin/files/${fileId}`)).status).toBe(204);
        expect(storage.objects.size).toBe(0);
        expect(db.files.size).toBe(0);
    });
});

describe("failures", () => {
    test("db-service outage is a 502 with a readable message, and logged", async () => {
        db.listDeliveries = async () => { throw new DbError(503, "db-service unreachable: ECONNREFUSED"); };
        const res = await admin().get("/api/v1/admin/deliveries");
        expect(res.status).toBe(502);
        expect(res.body.message).toContain("database");
        expect(events.some((e) => e.level === "error")).toBe(true);
    });

    test("storage outage is a 502", async () => {
        const {delivery} = await createDelivery();
        storage.deletePrefix = async () => { throw Object.assign(new Error("connect ECONNREFUSED"), {$metadata: {}}); };
        const res = await admin().delete(`/api/v1/admin/deliveries/${delivery.id}`);
        expect(res.status).toBe(502);
        expect(db.deliveries.has(delivery.id)).toBe(true);
    });
});
