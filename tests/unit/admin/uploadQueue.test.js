import {describe, expect, test} from "bun:test";
import {mapLimit, runUploads} from "../../../src/admin/lib/uploadQueue.js";

const file = (name, size = 100) => new File([new Uint8Array(size)], name, {type: "image/jpeg"});
const prepared = () => ({sha256: "c2hh", width: 4000, height: 3000, preview: new Blob(["p"]), thumb: new Blob(["t"])});

function harness({failPrepare = [], failPut = [], confirmFails = [], requestError} = {}) {
    const statuses = new Map();
    const calls = {request: [], confirm: [], put: []};
    let slot = 0;
    const api = {
        async requestUploads(deliveryId, metas, batchId) {
            calls.request.push({deliveryId, metas, batchId});
            if (requestError) throw requestError;
            return metas.map((meta) => {
                const id = `u${slot++}`;
                const target = (kind) => ({url: `https://r2/${id}/${kind}`, headers: {}, filename: meta.filename});
                return {upload_id: id, original: target("o"), preview: target("p"), thumb: target("t")};
            });
        },
        async confirmUploads(deliveryId, uploads, batchId) {
            calls.confirm.push({deliveryId, uploads, batchId});
            return {files: [], failed: uploads.filter((u) => confirmFails.includes(u.upload_id))
                .map((u) => ({upload_id: u.upload_id, reason: "Checksum mismatch"}))};
        },
    };
    const prepare = async (f) => {
        if (failPrepare.includes(f.name)) throw new Error("Could not read image");
        return prepared();
    };
    const put = async (target, blob, {onProgress}) => {
        calls.put.push(target.url);
        if (failPut.includes(target.filename)) throw new Error("Network error during upload");
        onProgress(blob.size);
    };
    const update = (key, patch) => statuses.set(key, {...statuses.get(key), ...patch});
    return {api, prepare, put, update, statuses, calls};
}

const items = (...names) => names.map((name) => ({key: name, file: file(name)}));

describe("runUploads", () => {
    test("uploads original, preview and thumb, then confirms", async () => {
        const h = harness();
        const result = await runUploads({deliveryId: "d1", items: items("a.jpg", "b.jpg"), batchId: "b1", ...h});
        expect(result).toEqual({done: ["a.jpg", "b.jpg"], failed: []});
        expect(h.calls.put).toHaveLength(6);
        expect(h.calls.request[0].metas[0]).toEqual({filename: "a.jpg", content_type: "image/jpeg", size_bytes: 100, sha256: "c2hh"});
        expect(h.calls.confirm[0].uploads[0]).toEqual({upload_id: "u0", width: 4000, height: 3000});
        expect(h.statuses.get("a.jpg")).toMatchObject({status: "done", progress: 1});
    });

    test("requests URLs a chunk at a time, all under one batch id", async () => {
        const h = harness();
        const names = Array.from({length: 9}, (_, i) => `${i}.jpg`);
        await runUploads({deliveryId: "d1", items: items(...names), batchId: "b1", chunkSize: 4, ...h});
        expect(h.calls.request.map((r) => r.metas.length)).toEqual([4, 4, 1]);
        expect(new Set([...h.calls.request, ...h.calls.confirm].map((c) => c.batchId))).toEqual(new Set(["b1"]));
    });

    test("a file that can't be prepared fails alone", async () => {
        const h = harness({failPrepare: ["bad.jpg"]});
        const result = await runUploads({deliveryId: "d1", items: items("bad.jpg", "ok.jpg"), batchId: "b", ...h});
        expect(result).toEqual({done: ["ok.jpg"], failed: ["bad.jpg"]});
        expect(h.statuses.get("bad.jpg")).toMatchObject({status: "failed", error: "Could not read image"});
        expect(h.calls.request[0].metas.map((m) => m.filename)).toEqual(["ok.jpg"]);
    });

    test("a failed PUT is not confirmed", async () => {
        const h = harness({failPut: ["b.jpg"]});
        const result = await runUploads({deliveryId: "d1", items: items("a.jpg", "b.jpg"), batchId: "b", ...h});
        expect(result.failed).toEqual(["b.jpg"]);
        expect(h.calls.confirm[0].uploads.map((u) => u.upload_id)).toEqual(["u0"]);
    });

    test("uploads the server rejects on confirm are failed with its reason", async () => {
        const h = harness({confirmFails: ["u1"]});
        const result = await runUploads({deliveryId: "d1", items: items("a.jpg", "b.jpg"), batchId: "b", ...h});
        expect(result).toEqual({done: ["a.jpg"], failed: ["b.jpg"]});
        expect(h.statuses.get("b.jpg").error).toBe("Checksum mismatch");
    });

    test("a retry reuses the prepared previews", async () => {
        const h = harness({failPut: ["a.jpg"]});
        let prepares = 0;
        const prepare = async (f) => (prepares++, h.prepare(f));
        const cache = new Map();
        await runUploads({deliveryId: "d1", items: items("a.jpg"), batchId: "b", ...h, prepare, cache});
        expect(cache.has("a.jpg")).toBe(true);

        const retry = harness();
        await runUploads({deliveryId: "d1", items: items("a.jpg"), batchId: "b2", ...retry, prepare, cache});
        expect(prepares).toBe(1);
        expect(cache.has("a.jpg")).toBe(false);
    });

    test("auth errors stop the run and propagate", async () => {
        const authError = Object.assign(new Error("Please sign in."), {status: 401});
        const h = harness({requestError: authError});
        const run = runUploads({deliveryId: "d1", items: items("a.jpg", "b.jpg"), batchId: "b", chunkSize: 1, ...h});
        await expect(run).rejects.toBe(authError);
        expect(h.calls.request).toHaveLength(1);
    });

    test("other request errors fail that chunk and carry on", async () => {
        const h = harness();
        let first = true;
        const request = h.api.requestUploads;
        h.api.requestUploads = async (...args) => {
            if (first) {
                first = false;
                throw new Error("Bad gateway");
            }
            return request(...args);
        };
        const result = await runUploads({deliveryId: "d1", items: items("a.jpg", "b.jpg"), batchId: "b", chunkSize: 1, ...h});
        expect(result).toEqual({done: ["b.jpg"], failed: ["a.jpg"]});
    });

    test("stops starting new chunks once aborted", async () => {
        const h = harness();
        const controller = new AbortController();
        const put = async (...args) => {
            controller.abort();
            return h.put(...args);
        };
        await runUploads({
            deliveryId: "d1", items: items("a.jpg", "b.jpg"), batchId: "b", chunkSize: 1, ...h, put,
            signal: controller.signal,
        });
        expect(h.calls.request).toHaveLength(1);
    });
});

describe("mapLimit", () => {
    test("never runs more than the limit at once", async () => {
        let inFlight = 0;
        let peak = 0;
        await mapLimit([1, 2, 3, 4, 5], 2, async () => {
            peak = Math.max(peak, ++inFlight);
            await new Promise((r) => setTimeout(r, 5));
            inFlight--;
        });
        expect(peak).toBe(2);
    });
});
