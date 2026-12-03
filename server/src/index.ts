import {createApp} from "./app";
import {Notifier, wrapConsoleForNotifier} from "./notifier";

const PORT = Number(process.env.PORT || 4010);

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

const app = createApp({notifier});

app.listen(PORT, () => {
    void notifier.info("[Process] portal-service started", {port: PORT});
});
