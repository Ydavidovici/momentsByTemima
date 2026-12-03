// Ported from jewkiebot's backend/src/notifier.js. The portal keeps its own copy
// until the shared package exists (clientPortalDesign.md, open question 8).
// Differences: events are redacted before any transport sees them, and Discord
// is routed by level (logs: everything; notifications: warn and above).

export type Level = "info" | "warn" | "error" | "fatal";

export interface NotifyEvent {
    level: Level;
    subject: string;
    details: unknown;
    timestamp: string;
}

export interface Transport {
    send(event: NotifyEvent): void | Promise<void>;
    flush?(): void | Promise<void>;
}

const LEVEL_RANK: Record<Level, number> = {info: 10, warn: 20, error: 30, fatal: 40};

// --- Redaction -------------------------------------------------------------
// Backstop only: callers should never pass secrets in the first place.

const SECRET_KEYS = /^(secret|token|link|linksecret|cookie|cookies|authorization|password|url|presignedurl|signedurl|accesstoken|refreshtoken)$/i;
const EMAIL_KEYS = /email/i;
const SIGNED_URL = /https?:\/\/\S*[?&](X-Amz-Signature|X-Amz-Credential|Signature)=\S*/gi;
const URL_FRAGMENT_SECRET = /(\/gallery\/?#)[A-Za-z0-9_-]+/g;
const BEARER = /Bearer\s+\S+/gi;
// Long base64url/hex runs look like link secrets, JWTs, or keys.
const TOKEN_LIKE = /[A-Za-z0-9_-]{32,}(\.[A-Za-z0-9_-]+){0,2}/g;
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

export function maskEmail(email: string): string {
    return email.replace(EMAIL, "$1•••@$2");
}

export function redactString(text: string): string {
    return text
    .replace(SIGNED_URL, "[redacted-url]")
    .replace(URL_FRAGMENT_SECRET, "$1[redacted]")
    .replace(BEARER, "Bearer [redacted]")
    .replace(TOKEN_LIKE, "[redacted]")
    .replace(EMAIL, "$1•••@$2");
}

export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
    if (typeof value === "string") return redactString(value);
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Error) {
        return {name: value.name, message: redactString(value.message), stack: redactString(value.stack ?? "")};
    }
    if (seen.has(value)) return "[circular]";
    seen.add(value);

    if (Array.isArray(value)) return value.map(v => redact(v, seen));

    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
        if (SECRET_KEYS.test(key)) out[key] = "[redacted]";
        else if (EMAIL_KEYS.test(key) && typeof v === "string") out[key] = maskEmail(v);
        else out[key] = redact(v, seen);
    }
    return out;
}

// --- Formatting -------------------------------------------------------------

function hasDetails(details: unknown): boolean {
    return details != null && (typeof details !== "object" || Object.keys(details).length > 0);
}

function formatDetails(details: unknown, indent?: number): string {
    if (typeof details !== "object") return String(details);
    try {
        return JSON.stringify(details, null, indent);
    } catch {
        return "[unserializable details]";
    }
}

// --- Transports ------------------------------------------------------------

export class ConsoleTransport implements Transport {
    // Captured at construction so wrapConsoleForNotifier can't loop back here.
    private readonly out = {log: console.log, warn: console.warn, error: console.error};

    send(event: NotifyEvent) {
        let line = `[ ${event.level.toUpperCase()} ] ${event.subject}`;
        if (hasDetails(event.details)) line += " " + formatDetails(event.details);

        if (event.level === "error" || event.level === "fatal") this.out.error(line);
        else if (event.level === "warn") this.out.warn(line);
        else this.out.log(line);
    }
}

// Discord rejects messages over 2000 characters; leave room for the code fence.
export const DISCORD_CHUNK = 1900;

export function splitForDiscord(text: string, size = DISCORD_CHUNK): string[] {
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
    return chunks.length ? chunks : [""];
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface WebhookOptions {
    url?: string;
    token?: string;
    project?: string;
    fetchImpl?: FetchLike;
}

// Posts to discord-bot's POST /notify. Every event goes to the `logs` channel;
// warn and above also go to `notifications` (things that need a person).
export class WebhookTransport implements Transport {
    readonly url: string;
    readonly enabled: boolean;
    private readonly token: string;
    private readonly project: string;
    private readonly fetchImpl: FetchLike;
    private readonly pending = new Set<Promise<void>>();

    constructor({url, token, project, fetchImpl}: WebhookOptions = {}) {
        this.url = url ?? process.env.API_NOTIFY_URL ?? "";
        this.token = token ?? process.env.API_NOTIFY_TOKEN ?? "";
        this.project = project ?? process.env.API_NOTIFY_PROJECT ?? "";
        this.fetchImpl = fetchImpl ?? fetch;
        this.enabled = Boolean(this.url && this.token);
    }

    channelsFor(level: Level): string[] {
        return LEVEL_RANK[level] >= LEVEL_RANK.warn ? ["logs", "notifications"] : ["logs"];
    }

    send(event: NotifyEvent): Promise<void> {
        if (!this.enabled) return Promise.resolve();

        let body = `[ ${event.level.toUpperCase()} ] ${event.subject}`;
        if (hasDetails(event.details)) body += "\n" + formatDetails(event.details, 2);
        const status = event.level === "error" || event.level === "fatal" ? "error" : "success";

        const posts: Promise<void>[] = [];
        for (const channel of this.channelsFor(event.level)) {
            for (const chunk of splitForDiscord(body)) {
                posts.push(this.post({message: "```\n" + chunk + "\n```", channel, project: this.project, status}));
            }
        }

        // Fire-and-forget for callers: a Discord outage never blocks a request.
        const done = Promise.all(posts).then(() => undefined);
        this.pending.add(done);
        done.finally(() => this.pending.delete(done));
        return done;
    }

    async flush() {
        await Promise.all(this.pending);
    }

    private async post(payload: Record<string, string>) {
        try {
            const res = await this.fetchImpl(this.url, {
                method: "POST",
                headers: {"Content-Type": "application/json", Authorization: `Bearer ${this.token}`},
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(5000),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch (err: any) {
            // The [Notifier] prefix keeps wrapConsoleForNotifier from re-sending this.
            console.error("[Notifier] Discord webhook failed:", err?.message ?? err);
        }
    }
}

// --- Notifier --------------------------------------------------------------

export class Notifier {
    private minLevel: Level;
    private readonly transports: Transport[];

    constructor({minLevel = "info", transports}: {minLevel?: Level; transports?: Transport[]} = {}) {
        this.minLevel = minLevel;
        this.transports = transports ?? [new ConsoleTransport(), new WebhookTransport()];
    }

    setMinLevel(level: Level) {
        if (!(level in LEVEL_RANK)) throw new Error(`Unknown level: ${level}`);
        this.minLevel = level;
    }

    info(subject: string, details?: unknown) {
        return this.notify("info", subject, details);
    }

    warn(subject: string, details?: unknown) {
        return this.notify("warn", subject, details);
    }

    error(subject: string, details?: unknown) {
        return this.notify("error", subject, details);
    }

    fatal(subject: string, details?: unknown) {
        return this.notify("fatal", subject, details);
    }

    // skipConsole: the caller already wrote the line to stdout (wrapped console).
    notify(level: Level, subject: string, details?: unknown, {skipConsole = false} = {}): Promise<void> {
        if (LEVEL_RANK[level] < LEVEL_RANK[this.minLevel]) return Promise.resolve();

        const event: NotifyEvent = {
            level,
            subject: redactString(String(subject ?? "")),
            details: redact(details ?? null),
            timestamp: new Date().toISOString(),
        };

        const targets = skipConsole ? this.transports.filter(t => !(t instanceof ConsoleTransport)) : this.transports;
        return Promise.allSettled(targets.map(t => Promise.resolve().then(() => t.send(event))))
        .then(results => {
            for (const r of results) {
                if (r.status === "rejected") console.error("[Notifier] Transport failed:", r.reason);
            }
        });
    }

    // Best-effort drain before exit.
    async flush(timeoutMs = 3000) {
        const flushes = this.transports.map(t => Promise.resolve(t.flush?.()).catch(() => {}));
        await Promise.race([Promise.all(flushes), new Promise(r => setTimeout(r, timeoutMs))]);
    }
}

export const nullNotifier = new Notifier({transports: []});

// [HTTP] is the per-request access log: docker logs only, never Discord.
export const CONSOLE_WRAP_SKIP_PREFIXES = ["[Notifier]", "[HTTP]"];

export function wrapConsoleForNotifier(notifier: Notifier) {
    const original = {log: console.log, info: console.info, warn: console.warn, error: console.error};

    const shouldSkip = (args: unknown[]) =>
        args.length > 0 && CONSOLE_WRAP_SKIP_PREFIXES.some(p => String(args[0]).includes(p));

    const format = (args: unknown[]) => args.map(a => {
        if (a instanceof Error) return a.stack || String(a);
        if (typeof a === "object") {
            try {
                return JSON.stringify(a);
            } catch {
                return String(a);
            }
        }
        return String(a);
    }).join(" ");

    // The original console writes stdout; the notifier only forwards to Discord.
    const wrap = (method: keyof typeof original, level: Level) => {
        console[method] = (...args: unknown[]) => {
            original[method].apply(console, args);
            if (!shouldSkip(args)) void notifier.notify(level, format(args), undefined, {skipConsole: true});
        };
    };
    wrap("log", "info");
    wrap("info", "info");
    wrap("warn", "warn");
    wrap("error", "error");

    return function restore() {
        Object.assign(console, original);
    };
}
