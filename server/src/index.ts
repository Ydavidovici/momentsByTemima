import {adminRoutes} from "./admin";
import {createApp} from "./app";
import {loadConfig} from "./config";
import {HttpDb} from "./db";
import {galleryRoutes} from "./gallery";
import {Notifier, wrapConsoleForNotifier} from "./notifier";
import {S3Storage} from "./storage";

// Construct before wrapping console so ConsoleTransport holds the originals.
const notifier = new Notifier();
wrapConsoleForNotifier(notifier);

process.on("uncaughtException", async (err) => {
    await notifier.fatal("[Process] Uncaught exception", {error: err});
    await notifier.flush();
    process.exit(1);
});

process.on("unhandledRejection", async (reason) => {
    await notifier.fatal("[Process] Unhandled rejection", {error: reason});
    await notifier.flush();
    process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
        await notifier.info("[Process] Shutting down", {signal});
        await notifier.flush();
        process.exit(0);
    });
}

const config = loadConfig();
const storage = new S3Storage(config.s3);
const db = new HttpDb(config.dbServiceUrl);

if (config.s3.createBucket) {
    // Staging's RustFS starts empty; R2 buckets are made by hand.
    await storage.ensureBucket().catch((error) =>
        notifier.error("[System] Could not create the storage bucket", {bucket: config.s3.bucket, error}));
}

const app = createApp({
    notifier,
    routes: (v1) => {
        v1.use("/admin", adminRoutes({
            db, storage, notifier, siteOrigin: config.siteOrigin, uploadSecret: config.uploadTokenSecret,
        }));
        v1.use("/gallery", galleryRoutes({
            db, storage, notifier, siteOrigin: config.siteOrigin, secret: config.uploadTokenSecret,
        }));
    },
});

app.listen(config.port, () => {
    void notifier.info("[Process] portal-service started", {port: config.port, bucket: config.s3.bucket});
});
