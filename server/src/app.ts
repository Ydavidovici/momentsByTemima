import express, {type NextFunction, type Request, type Response} from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import {randomUUID} from "node:crypto";
import {type Notifier, nullNotifier} from "./notifier";

export interface AppDeps {
    notifier?: Notifier;
    // Mounts the versioned routes onto /api/v1.
    routes?: (v1: express.Router) => void;
}

export function createApp({notifier = nullNotifier, routes}: AppDeps = {}) {
    const app = express();

    // Host nginx is the only client; it sets X-Forwarded-For.
    app.set("trust proxy", 1);
    app.disable("x-powered-by");

    // helmet's default Referrer-Policy is no-referrer, which the design requires.
    app.use(helmet());
    app.use((_req, res, next) => {
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
        next();
    });
    app.use(express.json({limit: "100kb"}));
    app.use(cookieParser());
    app.use(accessLog);

    app.get("/healthz", (_req, res) => res.send("ok"));

    const v1 = express.Router();
    routes?.(v1);
    app.use("/api/v1", v1);

    app.use((_req, res) => res.status(404).json({message: "Not found"}));

    app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
        // Client errors raised by middleware (malformed JSON, body too large).
        const status = Number(err?.status ?? err?.statusCode);
        if (status >= 400 && status < 500) {
            return res.status(status).json({message: status === 413 ? "Payload too large" : "Bad request"});
        }

        void notifier.error("[App] Unhandled error", {
            requestId: res.locals.requestId,
            method: req.method,
            route: req.route?.path ?? req.path,
            error: err,
        });
        res.status(500).json({message: "Internal server error"});
    });

    return app;
}

// One [HTTP] line per request for docker logs (never Discord). Logs the path
// only: no query string, headers, cookies, or bodies.
function accessLog(req: Request, res: Response, next: NextFunction) {
    const start = performance.now();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);

    res.on("finish", () => {
        const ms = Math.round(performance.now() - start);
        console.log(`[HTTP] ${req.method} ${req.path} ${res.statusCode} ${ms}ms id=${requestId}`);
    });
    next();
}
