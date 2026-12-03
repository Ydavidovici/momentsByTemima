// In-memory stand-in for portal-service + R2, used when VITE_PORTAL_MOCK=1
// (`bun run dev:mock`), so the admin panel runs before the backend routes
// exist. Same interface as createApi(); state lives until the page reloads.
// Sign in with any email and password.

import {ApiError} from "./api.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomId = () => crypto.randomUUID();
const fakeSecret = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export function createMockPortal() {
    let signedIn = false;
    const deliveries = new Map();
    const files = new Map(); // id → file row (+ delivery_id, thumb_key)
    const pending = new Map(); // upload_id → {delivery_id, meta, keys}
    const objects = new Map(); // "mock://r2/<key>" → Blob

    const now = () => new Date().toISOString();
    const linkFor = () => `${window.location.origin}/gallery/#${fakeSecret()}`;

    function guard() {
        if (!signedIn) throw new ApiError(401, "Please sign in.");
    }
    function find(deliveryId) {
        const delivery = deliveries.get(deliveryId);
        if (!delivery) throw new ApiError(404, "Not found.");
        return delivery;
    }
    function filesOf(deliveryId) {
        return [...files.values()].filter((f) => f.delivery_id === deliveryId).sort((a, b) => a.position - b.position);
    }
    function summary(delivery) {
        const own = filesOf(delivery.id);
        return {...delivery, file_count: own.length, total_bytes: own.reduce((sum, f) => sum + f.size_bytes, 0)};
    }

    const seedId = randomId();
    deliveries.set(seedId, {
        id: seedId,
        title: "Cohen Family — Oct 2026",
        client_name: "Rachel Cohen",
        client_email: "rachel@example.com",
        disabled_at: null,
        first_opened_at: "2026-11-20T18:04:00Z",
        last_opened_at: "2026-11-24T09:12:00Z",
        created_at: "2026-11-19T15:30:00Z",
    });

    const api = {
        async login(email, password) {
            await wait(300);
            if (!email || !password) throw new ApiError(400, "Missing credentials.");
            signedIn = true;
        },
        async logout() {
            signedIn = false;
        },
        async listDeliveries() {
            await wait(150);
            guard();
            return [...deliveries.values()]
                .sort((a, b) => b.created_at.localeCompare(a.created_at))
                .map(summary);
        },
        async createDelivery({title, client_name, client_email}) {
            await wait(250);
            guard();
            if (!title?.trim()) throw new ApiError(422, "A title is required.");
            const delivery = {
                id: randomId(), title: title.trim(), client_name: client_name?.trim() ?? "",
                client_email: client_email?.trim() ?? "", disabled_at: null,
                first_opened_at: null, last_opened_at: null, created_at: now(),
            };
            deliveries.set(delivery.id, delivery);
            return {delivery: summary(delivery), link: linkFor()};
        },
        async getDelivery(deliveryId) {
            await wait(150);
            guard();
            const delivery = find(deliveryId);
            return {
                delivery: summary(delivery),
                files: filesOf(deliveryId).map(({thumb_key, delivery_id, ...row}) => ({
                    ...row,
                    thumb_url: objects.has(thumb_key) ? URL.createObjectURL(objects.get(thumb_key)) : null,
                })),
            };
        },
        async updateDelivery(deliveryId, fields) {
            await wait(200);
            guard();
            const delivery = find(deliveryId);
            for (const key of ["title", "client_name", "client_email"]) {
                if (fields[key] !== undefined) delivery[key] = fields[key].trim();
            }
            if (fields.disabled !== undefined) delivery.disabled_at = fields.disabled ? now() : null;
            return summary(delivery);
        },
        async deleteDelivery(deliveryId) {
            await wait(300);
            guard();
            find(deliveryId);
            for (const f of filesOf(deliveryId)) files.delete(f.id);
            deliveries.delete(deliveryId);
            return null;
        },
        async newLink(deliveryId) {
            await wait(200);
            guard();
            find(deliveryId);
            return linkFor();
        },
        async requestUploads(deliveryId, metas) {
            await wait(200);
            guard();
            find(deliveryId);
            return metas.map((meta) => {
                const upload_id = randomId();
                const keys = Object.fromEntries(["original", "preview", "thumb"].map((kind) =>
                    [kind, `mock://r2/deliveries/${deliveryId}/${randomId()}-${kind}`]));
                pending.set(upload_id, {delivery_id: deliveryId, meta, keys});
                return {
                    upload_id,
                    original: {url: keys.original, headers: {"Content-Type": meta.content_type}},
                    preview: {url: keys.preview, headers: {"Content-Type": "image/jpeg"}},
                    thumb: {url: keys.thumb, headers: {"Content-Type": "image/jpeg"}},
                };
            });
        },
        async confirmUploads(deliveryId, uploads) {
            await wait(250);
            guard();
            const confirmed = [];
            const failed = [];
            let position = filesOf(deliveryId).length;
            for (const {upload_id, width, height} of uploads) {
                const slot = pending.get(upload_id);
                const original = slot && objects.get(slot.keys.original);
                if (!slot || slot.delivery_id !== deliveryId || !original) {
                    failed.push({upload_id, reason: "Upload not found in storage"});
                    continue;
                }
                if (original.size !== slot.meta.size_bytes) {
                    failed.push({upload_id, reason: "Size doesn't match what was uploaded"});
                    continue;
                }
                pending.delete(upload_id);
                const row = {
                    id: randomId(), delivery_id: deliveryId, filename: slot.meta.filename,
                    content_type: slot.meta.content_type, size_bytes: slot.meta.size_bytes,
                    width, height, position: position++, created_at: now(), thumb_key: slot.keys.thumb,
                };
                files.set(row.id, row);
                confirmed.push(row);
            }
            return {files: confirmed, failed};
        },
        async deleteFile(fileId) {
            await wait(150);
            guard();
            if (!files.delete(fileId)) throw new ApiError(404, "Not found.");
            return null;
        },
    };

    // Stands in for the PUT to R2: "uploads" at ~25 MB/s with progress events.
    async function put(target, blob, {onProgress, signal} = {}) {
        const steps = 8;
        for (let step = 1; step <= steps; step++) {
            if (signal?.aborted) throw new DOMException("Upload cancelled", "AbortError");
            await wait(Math.max(20, blob.size / 25e6 * 1000 / steps));
            onProgress?.(Math.round(blob.size * step / steps));
        }
        objects.set(target.url, blob);
    }

    return {api, put};
}
