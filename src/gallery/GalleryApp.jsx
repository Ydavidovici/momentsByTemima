import {useCallback, useEffect, useRef, useState} from "react";
import {createGalleryApi} from "./lib/api.js";
import {buildZip, saveBlob, zipName} from "./lib/downloadAll.js";
import {createMockGalleryApi} from "./lib/mockGallery.js";
import {formatBytes, plural} from "../admin/lib/format.js";
import "./gallery.css";

// The page a client reaches from their link: /gallery/#<secret>.
// The secret is exchanged once for a cookie and then removed from the address
// bar, so it doesn't sit in the URL; coming back to /gallery later works on
// that cookie until Temima disables the delivery or issues a new link.

const api = import.meta.env.VITE_PORTAL_MOCK === "1" ? createMockGalleryApi() : createGalleryApi();

export default function GalleryApp() {
    const [state, setState] = useState({status: "loading"});
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return; // React dev mode runs effects twice
        started.current = true;
        document.title = "Your photos — Moments by Temima";

        (async () => {
            try {
                const secret = window.location.hash.slice(1);
                if (secret) {
                    await api.open(decodeURIComponent(secret));
                    window.history.replaceState(null, "", window.location.pathname);
                }
                const {delivery, files} = await api.delivery();
                setState({status: "ready", delivery, files});
            } catch (error) {
                setState({status: "error", message: error.message, notValid: [401, 404].includes(error.status)});
            }
        })();
    }, []);

    return (
        <div className="client-gallery">
            <header className="client-gallery__bar">
                <a href="/" className="client-gallery__brand">Moments by Temima</a>
            </header>
            <main className="client-gallery__main">
                {state.status === "loading" && <p className="client-gallery__note" role="status">Loading your photos…</p>}
                {state.status === "error" && <Problem {...state}/>}
                {state.status === "ready" && <Delivery delivery={state.delivery} files={state.files}/>}
            </main>
        </div>
    );
}

function Problem({message, notValid}) {
    return (
        <section className="client-gallery__problem">
            <h1>{notValid ? "This link isn't working" : "Something went wrong"}</h1>
            <p>{message}</p>
            {!notValid && <button className="btn" onClick={() => window.location.reload()}>Try again</button>}
        </section>
    );
}

function Delivery({delivery, files}) {
    const [viewing, setViewing] = useState(null); // index into files

    return (
        <>
            <section className="client-gallery__head">
                <h1>{delivery.title}</h1>
                <p className="client-gallery__meta">
                    {plural(files.length, "photo")}{files.length > 0 && ` · ${formatBytes(delivery.total_bytes)}`}
                </p>
                {files.length > 0 && <DownloadAll title={delivery.title}/>}
            </section>

            {files.length === 0 ? (
                <p className="client-gallery__note">Your photos aren't here yet. Please check back soon.</p>
            ) : (
                <ul className="client-gallery__grid">
                    {files.map((file, i) => (
                        <li key={file.id}>
                            <button className="client-gallery__thumb" onClick={() => setViewing(i)} aria-label={`View ${file.filename}`}>
                                <img src={file.thumb_url} alt="" loading="lazy" width={file.width} height={file.height}/>
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {viewing !== null && (
                <Viewer files={files} index={viewing} onChange={setViewing} onClose={() => setViewing(null)}/>
            )}
        </>
    );
}

function DownloadAll({title}) {
    const [progress, setProgress] = useState(null);
    const [error, setError] = useState("");
    const abort = useRef(null);

    useEffect(() => () => abort.current?.abort(), []);

    async function start() {
        setError("");
        abort.current = new AbortController();
        try {
            const files = await api.downloads();
            const zip = await buildZip(files, {onProgress: setProgress, signal: abort.current.signal});
            saveBlob(zip, zipName(title));
        } catch (e) {
            if (e.name !== "AbortError") setError(e.message || "The download didn't finish. Please try again.");
        } finally {
            setProgress(null);
        }
    }

    if (progress) {
        const pct = progress.total ? Math.floor((progress.done / progress.total) * 100) : 0;
        return (
            <div className="client-gallery__progress" role="status">
                <progress max={100} value={pct}/>
                <span>Preparing your photos… {progress.photos} of {progress.of}</span>
                <button className="client-gallery__link" onClick={() => abort.current?.abort()}>Cancel</button>
            </div>
        );
    }
    return (
        <div className="client-gallery__actions">
            <button className="btn" onClick={start}>Download all</button>
            {error && <p className="client-gallery__error" role="alert">{error}</p>}
        </div>
    );
}

function Viewer({files, index, onChange, onClose}) {
    const dialog = useRef(null);
    const file = files[index];
    const [downloading, setDownloading] = useState(false);
    const [error, setError] = useState("");

    const go = useCallback((step) => onChange((index + step + files.length) % files.length), [index, files.length, onChange]);

    useEffect(() => {
        const el = dialog.current;
        if (!el.open) el.showModal();
        const onKey = (e) => {
            if (e.key === "ArrowRight") go(1);
            if (e.key === "ArrowLeft") go(-1);
        };
        el.addEventListener("keydown", onKey);
        return () => el.removeEventListener("keydown", onKey);
    }, [go]);

    useEffect(() => setError(""), [index]);

    async function download() {
        setDownloading(true);
        setError("");
        try {
            const url = await api.downloadUrl(file.id);
            const a = document.createElement("a");
            a.href = url;
            a.download = file.filename; // the server's link also says "attachment"
            document.body.append(a);
            a.click();
            a.remove();
        } catch (e) {
            setError(e.message);
        } finally {
            setDownloading(false);
        }
    }

    return (
        <dialog ref={dialog} className="client-gallery__viewer" onClose={onClose}
                onClick={(e) => { if (e.target === dialog.current) dialog.current.close(); }}>
            <div className="client-gallery__viewer-top">
                <span>{index + 1} / {files.length}</span>
                <div>
                    <button className="btn" onClick={download} disabled={downloading}>
                        {downloading ? "Downloading…" : "Download"}
                    </button>
                    <button className="client-gallery__icon" onClick={() => dialog.current.close()} aria-label="Close">×</button>
                </div>
            </div>
            {error && <p className="client-gallery__error" role="alert">{error}</p>}
            <img key={file.id} src={file.preview_url} alt={file.filename} className="client-gallery__photo"/>
            {files.length > 1 && (
                <>
                    <button className="client-gallery__nav client-gallery__nav--prev" onClick={() => go(-1)} aria-label="Previous photo">‹</button>
                    <button className="client-gallery__nav client-gallery__nav--next" onClick={() => go(1)} aria-label="Next photo">›</button>
                </>
            )}
        </dialog>
    );
}
