import {createZip, uniqueNames, ZIP_LIMIT_BYTES} from "./zip.js";

// Fetch every original (a few at a time), report progress in bytes, and zip
// them in delivery order. Throws if any photo can't be fetched, so the client
// never gets a zip that's silently missing photos.
export async function buildZip(files, {fetchImpl = (...args) => fetch(...args), onProgress = () => {}, signal, parallel = 3} = {}) {
    const total = files.reduce((sum, f) => sum + (f.size_bytes || 0), 0);
    if (total > ZIP_LIMIT_BYTES) {
        throw new Error("These photos are too large to download as one file. Please download them one at a time.");
    }

    const names = uniqueNames(files.map((f) => f.filename));
    const blobs = new Array(files.length);
    let done = 0;
    let next = 0;
    onProgress({done, total, photos: 0, of: files.length});

    async function worker() {
        while (next < files.length) {
            const i = next++;
            const res = await fetchImpl(files[i].url, {signal});
            if (!res.ok) throw new Error(`Couldn't download ${names[i]}. Please try again.`);
            blobs[i] = await res.blob();
            done += blobs[i].size;
            onProgress({done, total, photos: blobs.filter(Boolean).length, of: files.length});
        }
    }
    await Promise.all(Array.from({length: Math.min(parallel, files.length)}, worker));

    return createZip(files.map((_, i) => ({name: names[i], blob: blobs[i]})));
}

// "Cohen Family — Oct 2026" → "Cohen Family — Oct 2026.zip", safe for any OS.
export function zipName(title) {
    const clean = String(title ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
    return `${clean || "Photos"}.zip`;
}

export function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
