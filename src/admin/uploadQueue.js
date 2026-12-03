// Upload pipeline for one drop of photos, kept free of React so it can be
// tested with fakes. Per chunk of files:
//   1. prepare each file (SHA-256 + preview + thumbnail, in the browser)
//   2. ask portal-service for presigned PUT URLs for the chunk
//   3. PUT original, preview and thumbnail straight to R2
//   4. confirm the chunk, so the server checks size + checksum against R2
// URLs are requested a chunk at a time because they expire (≤ 15 min) and a
// full shoot can take longer than that to upload on a slow connection.
//
// All chunks of one drop share a batch id so the server can log one summary
// line per batch instead of one per photo.

export async function runUploads({
    deliveryId,
    items, // [{key, file}]
    api, // {requestUploads, confirmUploads}
    prepare, // file → {sha256, width, height, preview, thumb}
    put, // (target, blob, {onProgress, signal}) → Promise
    update, // (key, patch) → void
    batchId,
    cache = new Map(), // key → prepared, so a retry doesn't redo the work
    chunkSize = 4,
    concurrency = 2,
    signal,
}) {
    const result = {done: [], failed: []};
    const fail = (item, error) => {
        result.failed.push(item.key);
        update(item.key, {status: "failed", error: messageOf(error)});
    };

    for (let start = 0; start < items.length; start += chunkSize) {
        if (signal?.aborted) break;
        const chunk = items.slice(start, start + chunkSize);

        await mapLimit(chunk, concurrency, async (item) => {
            if (cache.has(item.key)) return;
            update(item.key, {status: "preparing", progress: 0, error: null});
            try {
                cache.set(item.key, await prepare(item.file));
            } catch (error) {
                fail(item, error);
            }
        });

        const ready = chunk.filter((item) => cache.has(item.key));
        if (ready.length === 0) continue;

        let targets;
        try {
            targets = await api.requestUploads(deliveryId, ready.map((item) => describe(item, cache)), batchId);
            if (!Array.isArray(targets) || targets.length !== ready.length) {
                throw new Error("The server returned the wrong number of upload slots");
            }
        } catch (error) {
            ready.forEach((item) => fail(item, error));
            if (isAuthError(error)) throw error;
            continue;
        }

        const sent = [];
        await mapLimit(ready, concurrency, async (item, index) => {
            const prepared = cache.get(item.key);
            const target = targets[index];
            const parts = [
                [target.original, item.file],
                [target.preview, prepared.preview],
                [target.thumb, prepared.thumb],
            ];
            const total = parts.reduce((sum, [, blob]) => sum + blob.size, 0);
            const loaded = parts.map(() => 0);
            update(item.key, {status: "uploading", progress: 0, error: null});
            try {
                await Promise.all(parts.map(([slot, blob], part) => put(slot, blob, {
                    signal,
                    onProgress(bytes) {
                        loaded[part] = bytes;
                        update(item.key, {progress: loaded.reduce((a, b) => a + b, 0) / total});
                    },
                })));
                sent.push({item, upload: {upload_id: target.upload_id, width: prepared.width, height: prepared.height}});
                update(item.key, {status: "confirming", progress: 1});
            } catch (error) {
                fail(item, error);
            }
        });
        if (sent.length === 0) continue;

        try {
            const {failed = []} = await api.confirmUploads(deliveryId, sent.map((s) => s.upload), batchId);
            const reasons = new Map(failed.map((f) => [f.upload_id, f.reason]));
            for (const {item, upload} of sent) {
                if (reasons.has(upload.upload_id)) {
                    fail(item, reasons.get(upload.upload_id) || "The server rejected this photo");
                } else {
                    result.done.push(item.key);
                    cache.delete(item.key);
                    update(item.key, {status: "done", progress: 1, error: null});
                }
            }
        } catch (error) {
            sent.forEach(({item}) => fail(item, error));
            if (isAuthError(error)) throw error;
        }
    }
    return result;
}

function describe(item, cache) {
    const {file} = item;
    return {filename: file.name, content_type: file.type, size_bytes: file.size, sha256: cache.get(item.key).sha256};
}

// Run fn over items with at most `limit` in flight.
export async function mapLimit(items, limit, fn) {
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const index = next++;
            await fn(items[index], index);
        }
    };
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
}

const isAuthError = (error) => error?.status === 401 || error?.status === 403;

function messageOf(error) {
    if (typeof error === "string") return error;
    if (error?.name === "AbortError") return "Cancelled";
    return error?.message || "Upload failed";
}
