import express, {type NextFunction, type Request, type Response} from "express";
import {rateLimit} from "express-rate-limit";
import {createHash, createHmac, timingSafeEqual} from "node:crypto";
import {type Db, DbError, type DeliveryRow, type FileRow} from "./db";
import {hashLinkSecret, isWellFormedSecret} from "./links";
import type {Notifier} from "./notifier";
import type {Storage} from "./storage";

// /api/v1/gallery: the page a client reaches from their link
// (clientPortalDesign.md → Security requirements). Public behind nginx; the
// link is the only key.
//
// The page reads the secret from the URL fragment and exchanges it once for
// an HttpOnly cookie. The cookie holds the link's hash (signed), never the
// secret, and every request looks the delivery up by that hash again, so a
// reissued link or a disabled delivery stops working at once, cookie or not.

export const SESSION_COOKIE = "mbt_gallery";
export const SESSION_DAYS = 30;
const COOKIE_PATH = "/api/v1/gallery";
const NOT_VALID = "This link isn't working. Please ask Temima for a new one.";

export interface GalleryDeps {
    db: Db;
    storage: Storage;
    notifier: Notifier;
    siteOrigin: string;
    secret: string; // signs session cookies (derived per purpose below)
    now?: () => number;
    limits?: {sessionPerWindow: number; requestsPerWindow: number; windowMs: number};
}

type Session = {delivery: DeliveryRow; files: FileRow[]};

export function galleryRoutes({db, storage, notifier, siteOrigin, secret, now = Date.now, limits}: GalleryDeps) {
    const router = express.Router();
    const cookieKey = createHmac("sha256", secret).update("gallery-session-v1").digest();
    const secure = siteOrigin.startsWith("https://");
    const {sessionPerWindow = 20, requestsPerWindow = 600, windowMs = 15 * 60 * 1000} = limits ?? {};
    const ipHash = (req: Request) =>
        createHash("sha256").update(`${req.ip}|${secret}`).digest("hex").slice(0, 12);

    router.use((_req, res, next) => {
        res.setHeader("Cache-Control", "no-store");
        next();
    });

    const limited = (limit: number, what: string) => rateLimit({
        windowMs,
        limit,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        handler: (req, res) => {
            void notifier.warn("[Gallery] Rate limit hit (possible link guessing)", {what, ip: ipHash(req)});
            res.status(429).json({message: "Too many attempts. Please wait a few minutes and try again."});
        },
    });

    // --- session cookie -------------------------------------------------------

    function sign(tokenHash: string) {
        const body = Buffer.from(JSON.stringify({h: tokenHash, e: now() + SESSION_DAYS * 864e5})).toString("base64url");
        return `${body}.${createHmac("sha256", cookieKey).update(body).digest("base64url")}`;
    }

    function readCookie(value: unknown): string | null {
        if (typeof value !== "string" || value.length > 512) return null;
        const [body, mac, extra] = value.split(".");
        if (!body || !mac || extra !== undefined) return null;
        const expected = Buffer.from(createHmac("sha256", cookieKey).update(body).digest("base64url"));
        const given = Buffer.from(mac);
        if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
        try {
            const {h, e} = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
            return typeof h === "string" && typeof e === "number" && e > now() ? h : null;
        } catch {
            return null;
        }
    }

    const cookieOptions = {
        httpOnly: true, secure, sameSite: "lax" as const, path: COOKIE_PATH, maxAge: SESSION_DAYS * 864e5,
    };

    // --- routes ---------------------------------------------------------------

    router.post("/session", limited(sessionPerWindow, "session"), route(async (req, res) => {
        const linkSecret = req.body?.secret;
        const found = isWellFormedSecret(linkSecret) ? await db.getDeliveryByTokenHash(hashLinkSecret(linkSecret)) : null;
        if (!found || found.delivery.disabled_at) {
            void notifier.warn("[Gallery] Invalid, disabled, or old link used", {
                reason: !isWellFormedSecret(linkSecret) ? "malformed" : !found ? "unknown or reissued" : "disabled",
                ip: ipHash(req),
            });
            res.clearCookie(SESSION_COOKIE, {path: COOKIE_PATH});
            return res.status(404).json({message: NOT_VALID});
        }

        res.cookie(SESSION_COOKIE, sign(hashLinkSecret(linkSecret)), cookieOptions);
        const {first} = await db.recordOpened(found.delivery.id);
        void notifier.info(first ? "[Gallery] Delivery opened for the first time" : "[Gallery] Delivery opened", {
            deliveryId: found.delivery.id, title: found.delivery.title,
        });
        res.json({delivery: publicDelivery(found)});
    }));

    // Everything below needs a valid session for a live delivery.
    router.use(limited(requestsPerWindow, "requests"), route(async (req, res, next) => {
        const tokenHash = readCookie(req.cookies?.[SESSION_COOKIE]);
        const found = tokenHash ? await db.getDeliveryByTokenHash(tokenHash) : null;
        if (!found || found.delivery.disabled_at) {
            if (tokenHash) {
                void notifier.warn("[Gallery] Invalid, disabled, or old link used", {
                    reason: found ? "disabled" : "reissued or deleted", ip: ipHash(req),
                });
            }
            res.clearCookie(SESSION_COOKIE, {path: COOKIE_PATH});
            return res.status(401).json({message: NOT_VALID});
        }
        res.locals.session = found satisfies Session;
        next!();
    }));

    router.get("/delivery", route(async (_req, res) => {
        const {delivery, files}: Session = res.locals.session;
        const photos = await Promise.all(files.map(async (file) => ({
            id: file.id,
            filename: file.filename,
            width: file.width,
            height: file.height,
            size_bytes: file.size_bytes,
            thumb_url: await storage.presignGet(file.thumb_key),
            preview_url: await storage.presignGet(file.preview_key),
        })));
        res.json({delivery: publicDelivery({delivery, files}), files: photos});
    }));

    router.get("/files/:id/download", route(async (req, res) => {
        const {delivery, files}: Session = res.locals.session;
        // Only this delivery's photos, whatever id is asked for.
        const file = files.find((f) => f.id === req.params.id);
        if (!file) return res.status(404).json({message: "Not found"});
        const url = await storage.presignGet(file.original_key, {downloadAs: file.filename});
        void notifier.info("[Gallery] Photo downloaded", {deliveryId: delivery.id, fileId: file.id});
        res.json({url});
    }));

    // Download all: the page zips these in the browser as it fetches them.
    router.get("/downloads", route(async (_req, res) => {
        const {delivery, files}: Session = res.locals.session;
        const urls = await Promise.all(files.map(async (file) => ({
            id: file.id,
            filename: file.filename,
            size_bytes: file.size_bytes,
            url: await storage.presignGet(file.original_key),
        })));
        void notifier.info("[Gallery] Download all started", {deliveryId: delivery.id, photos: files.length});
        res.json({files: urls});
    }));

    router.use((err: any, req: Request, res: Response, next: NextFunction) => {
        if (err instanceof DbError) {
            void notifier.error("[System] db-service request failed", {route: req.path, status: err.status, error: err});
            return res.status(502).json({message: "The photos can't be loaded right now. Please try again soon."});
        }
        if (err?.$metadata || err?.name?.startsWith?.("S3")) {
            void notifier.error("[System] Storage request failed", {route: req.path, error: err});
            return res.status(502).json({message: "The photos can't be loaded right now. Please try again soon."});
        }
        next(err);
    });

    return router;
}

type Handler = (req: Request, res: Response, next?: NextFunction) => Promise<unknown>;
const route = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);

// What a client sees of their delivery: no client details, ids or dates.
function publicDelivery({delivery, files}: Session) {
    return {
        title: delivery.title,
        photo_count: files.length,
        total_bytes: files.reduce((sum, f) => sum + f.size_bytes, 0),
    };
}
