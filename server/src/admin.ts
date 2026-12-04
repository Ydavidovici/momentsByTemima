import express, {type NextFunction, type Request, type Response} from "express";
import {randomUUID} from "node:crypto";
import {type Db, DbError, type DeliveryChanges, type FileRow, type NewFile} from "./db";
import {galleryUrl, generateLinkSecret, hashLinkSecret} from "./links";
import type {Notifier} from "./notifier";
import type {Storage} from "./storage";
import {keysFor, signUpload, UPLOAD_CLAIM_MS, type UploadClaim, verifyUpload} from "./uploadTokens";

// /api/v1/admin: Temima's delivery management (clientPortalDesign.md → API
// sketch, Admin request/response shapes). Host nginx lets a request through
// only after auth-service /verify?scope=momentsbytemima&role=admin, and sets
// the X-User-* headers from that check; the gate below refuses anything that
// didn't come through it.

export const ADMIN_SCOPE = "momentsbytemima";
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_PREVIEW_BYTES = 15 * 1024 * 1024;
export const MAX_FILES_PER_CALL = 20;
const TYPES: Record<string, string> = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_B64 = /^[A-Za-z0-9+/]{43}=$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AdminDeps {
    db: Db;
    storage: Storage;
    notifier: Notifier;
    siteOrigin: string;
    uploadSecret: string;
    now?: () => number;
}

class HttpError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

const fail = (status: number, message: string): never => {
    throw new HttpError(status, message);
};

type Handler = (req: Request, res: Response) => Promise<unknown>;
const route = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

export function adminRoutes({db, storage, notifier, siteOrigin, uploadSecret, now = Date.now}: AdminDeps) {
    const router = express.Router();

    router.use((req, res, next) => {
        const user = req.get("x-user-id");
        const roles = list(req.get("x-user-roles"));
        const scopes = list(req.get("x-user-scopes"));
        if (user && roles.includes("admin") && scopes.includes(ADMIN_SCOPE)) {
            res.locals.userId = user;
            return next();
        }
        void notifier.warn("[Admin] Request without gateway admin headers", {
            method: req.method, route: req.path, hasUser: Boolean(user),
        });
        res.status(403).json({message: "Admin access required"});
    });

    const deliveryId = (req: Request) => {
        const id = req.params.id ?? "";
        return UUID.test(id) ? id : fail(404, "Not found");
    };

    const loadDelivery = async (id: string) => (await db.getDelivery(id)) ?? fail(404, "Not found");

    router.get("/deliveries", route(async (_req, res) => {
        res.json({deliveries: await db.listDeliveries()});
    }));

    router.post("/deliveries", route(async (req, res) => {
        const fields = deliveryFields(req.body, {requireTitle: true});
        const secret = generateLinkSecret();
        const delivery = await db.createDelivery({
            title: fields.title!, client_name: fields.client_name ?? "", client_email: fields.client_email ?? "",
            token_hash: hashLinkSecret(secret),
        });
        void notifier.info("[Admin] Delivery created", {deliveryId: delivery.id, title: delivery.title});
        res.status(201).json({delivery, link: galleryUrl(siteOrigin, secret)});
    }));

    router.get("/deliveries/:id", route(async (req, res) => {
        const {delivery, files} = await loadDelivery(deliveryId(req));
        const withThumbs = await Promise.all(files.map(async (file) => ({
            ...publicFile(file),
            thumb_url: await storage.presignGet(file.thumb_key),
        })));
        res.json({delivery, files: withThumbs});
    }));

    router.patch("/deliveries/:id", route(async (req, res) => {
        const id = deliveryId(req);
        const changes: DeliveryChanges = deliveryFields(req.body, {requireTitle: false});
        if ("disabled" in (req.body ?? {})) {
            if (typeof req.body.disabled !== "boolean") fail(400, "disabled must be true or false");
            changes.disabled_at = req.body.disabled ? new Date(now()).toISOString() : null;
        }
        if (Object.keys(changes).length === 0) fail(400, "Nothing to change");

        const delivery = (await db.updateDelivery(id, changes)) ?? fail(404, "Not found");
        const event = changes.disabled_at === undefined ? "edited"
            : changes.disabled_at ? "disabled" : "enabled";
        void notifier.info(`[Admin] Delivery ${event}`, {deliveryId: id});
        res.json({delivery});
    }));

    router.delete("/deliveries/:id", route(async (req, res) => {
        const id = deliveryId(req);
        const {files} = await loadDelivery(id);
        // Storage first: if it fails the delivery stays and can be deleted again.
        const removed = await storage.deletePrefix(`deliveries/${id}/`);
        await db.deleteDelivery(id);
        void notifier.info("[Admin] Delivery deleted", {deliveryId: id, photos: files.length, objectsRemoved: removed});
        res.status(204).end();
    }));

    router.post("/deliveries/:id/link", route(async (req, res) => {
        const id = deliveryId(req);
        const secret = generateLinkSecret();
        (await db.updateDelivery(id, {token_hash: hashLinkSecret(secret)})) ?? fail(404, "Not found");
        void notifier.info("[Admin] New link issued (old one invalidated)", {deliveryId: id});
        res.json({link: galleryUrl(siteOrigin, secret)});
    }));

    router.post("/deliveries/:id/uploads", route(async (req, res) => {
        const id = deliveryId(req);
        const files = batchOf(req.body?.files, "files");
        const described = files.map(describeUpload);
        await loadDelivery(id);

        const uploads = await Promise.all(described.map(async (file) => {
            const claim: UploadClaim = {
                deliveryId: id,
                baseKey: `deliveries/${id}/${randomUUID()}`,
                ext: TYPES[file.contentType]!,
                ...file,
                expiresAt: now() + UPLOAD_CLAIM_MS,
            };
            const keys = keysFor(claim);
            return {
                upload_id: signUpload(claim, uploadSecret),
                original: await storage.presignPut(keys.original, {contentType: claim.contentType, sha256: claim.sha256}),
                preview: await storage.presignPut(keys.preview, {contentType: "image/jpeg"}),
                thumb: await storage.presignPut(keys.thumb, {contentType: "image/jpeg"}),
            };
        }));
        res.json({uploads});
    }));

    router.post("/deliveries/:id/files", route(async (req, res) => {
        const id = deliveryId(req);
        const batchId = typeof req.body?.batch_id === "string" ? req.body.batch_id.slice(0, 64) : undefined;
        const entries = batchOf(req.body?.uploads, "uploads");
        await loadDelivery(id);

        const failed: {upload_id: string; reason: string}[] = [];
        // Indexed by position in the request, so photos keep the order they
        // were sent in, not the order their storage checks happen to finish.
        const verified: (NewFile | undefined)[] = new Array(entries.length);
        const cleanup: string[] = [];

        await Promise.all(entries.map(async (entry: any, index: number) => {
            const uploadId = typeof entry?.upload_id === "string" ? entry.upload_id : "";
            const reject = (reason: string, keys?: string[]) => {
                failed.push({upload_id: uploadId, reason});
                if (keys) cleanup.push(...keys);
            };

            const claim = verifyUpload(uploadId, uploadSecret, now());
            if (!claim) return reject("Upload expired or not recognised. Please add the photo again.");
            if (claim.deliveryId !== id) return reject("Upload belongs to a different delivery");
            const width = dimension(entry.width);
            const height = dimension(entry.height);
            if (!width || !height) return reject("Missing image size");

            const keys = keysFor(claim);
            const all = [keys.original, keys.preview, keys.thumb];
            const [original, preview, thumb] = await Promise.all(all.map((key) => storage.head(key)));
            if (!original || !preview || !thumb) return reject("Photo didn't finish uploading", all);
            if (original.size !== claim.size || (original.sha256 && original.sha256 !== claim.sha256)) {
                void notifier.error("[Upload] Size or checksum mismatch", {
                    deliveryId: id, batchId, expectedBytes: claim.size, storedBytes: original.size,
                    checksumChecked: Boolean(original.sha256),
                });
                return reject("The uploaded file doesn't match the original", all);
            }
            if (preview.size > MAX_PREVIEW_BYTES || thumb.size > MAX_PREVIEW_BYTES) {
                return reject("Preview too large", all);
            }

            verified[index] = {
                original_key: keys.original, preview_key: keys.preview, thumb_key: keys.thumb,
                filename: claim.filename, content_type: claim.contentType, size_bytes: claim.size,
                sha256: claim.sha256, width, height,
            };
        }));
        const accepted = verified.filter((file): file is NewFile => file !== undefined);

        if (cleanup.length) await storage.deleteKeys(cleanup).catch(() => {});
        const added = accepted.length ? await db.addFiles(id, accepted) : [];

        const bytes = accepted.reduce((sum, f) => sum + f.size_bytes, 0);
        if (accepted.length) {
            void notifier.info("[Upload] Photos added", {
                deliveryId: id, batchId, count: accepted.length, totalMB: Math.round(bytes / 1024 / 1024),
            });
        }
        if (failed.length) {
            void notifier.warn("[Upload] Photos rejected", {
                deliveryId: id, batchId, count: failed.length, reasons: [...new Set(failed.map((f) => f.reason))],
            });
        }
        res.json({files: added.map(publicFile), failed});
    }));

    router.delete("/files/:id", route(async (req, res) => {
        const id = deliveryId(req);
        const file = (await db.getFile(id)) ?? fail(404, "Not found");
        await storage.deleteKeys([file.original_key, file.preview_key, file.thumb_key]);
        await db.deleteFile(id);
        void notifier.info("[Admin] Photo removed", {deliveryId: file.delivery_id, fileId: id});
        res.status(204).end();
    }));

    router.use((err: any, req: Request, res: Response, next: NextFunction) => {
        if (err instanceof HttpError) return res.status(err.status).json({message: err.message});
        if (err instanceof DbError) {
            if (err.status === 404) return res.status(404).json({message: "Not found"});
            if (err.status === 422) return res.status(400).json({message: "Invalid details"});
            void notifier.error("[System] db-service request failed", {route: req.path, status: err.status, error: err});
            return res.status(502).json({message: "The portal's database is unavailable. Please try again."});
        }
        if (err?.$metadata || err?.name?.startsWith?.("S3")) {
            void notifier.error("[System] Storage request failed", {route: req.path, error: err});
            return res.status(502).json({message: "Photo storage is unavailable. Please try again."});
        }
        next(err);
    });

    return router;
}

function list(header: string | undefined) {
    return (header ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

function text(value: unknown, name: string, max: number): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") return fail(400, `${name} must be text`);
    const trimmed = value.trim();
    if (trimmed.length > max) fail(400, `${name} is too long`);
    return trimmed;
}

function deliveryFields(body: any, {requireTitle}: {requireTitle: boolean}) {
    const fields: {title?: string; client_name?: string; client_email?: string} = {};
    const title = text(body?.title, "Title", 200);
    if (title !== undefined) {
        if (!title) fail(400, "A title is required.");
        fields.title = title;
    } else if (requireTitle) {
        fail(400, "A title is required.");
    }
    const name = text(body?.client_name, "Client name", 200);
    if (name !== undefined) fields.client_name = name;
    const email = text(body?.client_email, "Client email", 254);
    if (email !== undefined) {
        if (email && !EMAIL.test(email)) fail(400, "That email address doesn't look right.");
        fields.client_email = email;
    }
    return fields;
}

function batchOf(value: unknown, name: string): unknown[] {
    if (!Array.isArray(value) || value.length === 0) return fail(400, `${name} must be a non-empty list`);
    if (value.length > MAX_FILES_PER_CALL) fail(400, `At most ${MAX_FILES_PER_CALL} ${name} per request`);
    return value;
}

function describeUpload(file: any) {
    const filename = text(file?.filename, "filename", 255);
    if (!filename) fail(400, "Each file needs a name");
    const contentType = String(file?.content_type ?? "");
    if (!TYPES[contentType]) fail(400, `${filename}: only JPEG, PNG and WebP photos can be added`);
    const size = file?.size_bytes;
    if (!Number.isInteger(size) || size < 1) fail(400, `${filename}: missing size`);
    if (size > MAX_FILE_BYTES) fail(400, `${filename}: larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    if (typeof file?.sha256 !== "string" || !SHA256_B64.test(file.sha256)) fail(400, `${filename}: missing checksum`);
    return {filename: filename!, contentType, size: size as number, sha256: file.sha256 as string};
}

function dimension(value: unknown) {
    return Number.isInteger(value) && (value as number) > 0 && (value as number) <= 100_000 ? (value as number) : 0;
}

// What the admin panel sees of a photo: no storage keys or checksums.
function publicFile(file: FileRow) {
    const {original_key, preview_key, thumb_key, sha256, delivery_id, ...rest} = file;
    return rest;
}
