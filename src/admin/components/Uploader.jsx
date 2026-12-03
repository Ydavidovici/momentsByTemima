import {useEffect, useRef, useState} from "react";
import {useAdmin} from "../lib/AdminContext.js";
import {ACCEPTED_TYPES, makePreviews, rejectReason, sha256Base64} from "../lib/imaging.js";
import {runUploads} from "../lib/uploadQueue.js";
import {formatBytes, plural} from "../lib/format.js";

async function prepare(file) {
    const [sha256, previews] = await Promise.all([sha256Base64(file), makePreviews(file)]);
    return {sha256, ...previews};
}

const STATUS_TEXT = {
    queued: "Waiting",
    preparing: "Preparing",
    uploading: "Uploading",
    confirming: "Checking",
    done: "Done",
};

// Drag in photos (or pick them); each is prepared and uploaded straight to
// storage, with progress per file and a retry for any that fail. Photos
// dropped while an upload runs join the queue.
export default function Uploader({deliveryId, onUploaded}) {
    const {api, put, handleError} = useAdmin();
    const [items, setItems] = useState([]);
    const [busy, setBusy] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState("");
    const queue = useRef([]);
    const running = useRef(false);
    const cache = useRef(new Map());
    const controller = useRef(null);
    const inputRef = useRef(null);
    const nextKey = useRef(0);

    // Leaving mid-upload would lose the rest of the batch.
    useEffect(() => {
        if (!busy) return;
        const warn = (event) => event.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [busy]);

    useEffect(() => () => controller.current?.abort(), []);

    const update = (key, patch) =>
        setItems((all) => all.map((item) => (item.key === key ? {...item, ...patch} : item)));

    async function pump() {
        if (running.current) return;
        running.current = true;
        setBusy(true);
        setError("");
        controller.current = new AbortController();
        try {
            while (queue.current.length > 0 && !controller.current.signal.aborted) {
                const batch = queue.current.splice(0);
                const settled = new Set();
                const track = (key, patch) => {
                    if (patch.status === "done" || patch.status === "failed") settled.add(key);
                    update(key, patch);
                };
                let stopReason = "Cancelled";
                try {
                    await runUploads({
                        deliveryId, items: batch, api, prepare, put, update: track,
                        batchId: crypto.randomUUID(), cache: cache.current,
                        signal: controller.current.signal,
                    });
                } catch (err) {
                    // Signed out or no access: the rest waits for a retry.
                    setError(handleError(err));
                    stopReason = "Not uploaded";
                    markFailed(queue.current.splice(0), stopReason);
                }
                // Photos a cancel or sign-out stopped before they started.
                markFailed(batch.filter((item) => !settled.has(item.key)), stopReason);
                onUploaded();
                if (stopReason === "Not uploaded") break;
            }
        } finally {
            markFailed(queue.current.splice(0), "Cancelled");
            running.current = false;
            setBusy(false);
        }
    }

    function markFailed(rest, message) {
        for (const item of rest) update(item.key, {status: "failed", error: message});
    }

    function add(fileList) {
        const fresh = [...fileList].map((file) => ({
            key: `f${nextKey.current++}`,
            file,
            name: file.name,
            size: file.size,
            progress: 0,
            ...(rejectReason(file)
                ? {status: "rejected", error: rejectReason(file)}
                : {status: "queued", error: null}),
        }));
        if (fresh.length === 0) return;
        setItems((all) => [...all, ...fresh]);
        queue.current.push(...fresh.filter((item) => item.status === "queued"));
        void pump();
    }

    function retry() {
        const failed = items.filter((item) => item.status === "failed");
        for (const item of failed) update(item.key, {status: "queued", error: null, progress: 0});
        queue.current.push(...failed);
        void pump();
    }

    const clearFinished = () => setItems((all) => all.filter((item) => !["done", "rejected"].includes(item.status)));

    const counts = items.reduce((acc, item) => ({...acc, [item.status]: (acc[item.status] ?? 0) + 1}), {});
    const active = items.filter((item) => !["done", "failed", "rejected"].includes(item.status));
    const activeBytes = active.reduce((sum, item) => sum + item.size, 0);
    const sentBytes = active.reduce((sum, item) => sum + item.size * (item.progress ?? 0), 0);

    return (
        <div className="admin-card">
            <h2>Add photos</h2>
            <div
                className={`admin-dropzone${dragging ? " is-dragging" : ""}`}
                onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    add(e.dataTransfer.files);
                }}
            >
                <p>Drag your exported photos here</p>
                <p className="admin-muted">JPEG, PNG or WebP, full resolution, up to 50 MB each</p>
                <button type="button" className="btn btn--quiet" onClick={() => inputRef.current?.click()}>
                    Choose photos
                </button>
                <input ref={inputRef} type="file" multiple accept={ACCEPTED_TYPES.join(",")} hidden
                       onChange={(e) => {
                           add(e.target.files);
                           e.target.value = "";
                       }}/>
            </div>

            {items.length > 0 && (
                <>
                    <div className="admin-uploader__summary" aria-live="polite">
                        {busy
                            ? <span>Uploading {plural(active.length, "photo")} · {formatBytes(sentBytes)} of {formatBytes(activeBytes)}</span>
                            : <span>{plural(counts.done ?? 0, "photo")} uploaded</span>}
                        {counts.failed > 0 && <span className="admin-error">{counts.failed} failed</span>}
                        {counts.rejected > 0 && <span className="admin-error">{counts.rejected} skipped</span>}
                        <span className="admin-uploader__buttons">
                            {busy && (
                                <button type="button" className="admin-link-button"
                                        onClick={() => controller.current?.abort()}>Cancel</button>
                            )}
                            {!busy && counts.failed > 0 && (
                                <button type="button" className="btn" onClick={retry}>Retry failed</button>
                            )}
                            {!busy && (counts.done > 0 || counts.rejected > 0) && (
                                <button type="button" className="admin-link-button" onClick={clearFinished}>Clear list</button>
                            )}
                        </span>
                    </div>
                    {error && <p className="admin-error" role="alert">{error}</p>}
                    <ul className="admin-uploads">
                        {items.map((item) => (
                            <li key={item.key} className={`admin-upload admin-upload--${item.status}`}>
                                <span className="admin-upload__name" title={item.name}>{item.name}</span>
                                <span className="admin-muted">{formatBytes(item.size)}</span>
                                <span className="admin-upload__state">
                                    {item.error ?? STATUS_TEXT[item.status]}
                                </span>
                                <progress max="1" value={item.status === "done" ? 1 : item.progress ?? 0}
                                          aria-label={`${item.name} progress`}/>
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </div>
    );
}
