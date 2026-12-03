// Browser-side image work for uploads (clientPortalDesign.md → Architecture):
// the server never processes images, so the preview (~2048 px) and thumbnail
// (~600 px) are made here and uploaded next to the untouched original.

export const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const PREVIEW_EDGE = 2048;
export const THUMB_EDGE = 600;

// Returns a reason string when the file can't be uploaded, otherwise null.
export function rejectReason(file) {
    if (!ACCEPTED_TYPES.includes(file.type)) return "Not a JPEG, PNG or WebP image";
    if (file.size > MAX_FILE_BYTES) return `Larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`;
    if (file.size === 0) return "Empty file";
    return null;
}

// Scale (w, h) so the longer edge is at most `edge`; never enlarges.
export function fitWithin(width, height, edge) {
    const scale = Math.min(1, edge / Math.max(width, height));
    return {width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale))};
}

// SHA-256 of the file, base64: the form S3/R2 checksums use, so the server can
// bind the presigned PUT to it and compare against the stored object.
export async function sha256Base64(blob) {
    const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    let binary = "";
    for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
    return btoa(binary);
}

// Decodes once (honouring EXIF orientation) and draws both sizes from it.
export async function makePreviews(file) {
    const bitmap = await createImageBitmap(file, {imageOrientation: "from-image"});
    try {
        const {width, height} = bitmap;
        const preview = await drawJpeg(bitmap, fitWithin(width, height, PREVIEW_EDGE), 0.85);
        const thumb = await drawJpeg(bitmap, fitWithin(width, height, THUMB_EDGE), 0.8);
        return {width, height, preview, thumb};
    } finally {
        bitmap.close();
    }
}

async function drawJpeg(bitmap, {width, height}, quality) {
    const canvas = typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(width, height)
        : Object.assign(document.createElement("canvas"), {width, height});
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    // PNGs with transparency would turn black as JPEG; give them the page cream.
    ctx.fillStyle = "#f8f2e7";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);

    if (canvas.convertToBlob) return canvas.convertToBlob({type: "image/jpeg", quality});
    return new Promise((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not encode preview"))),
            "image/jpeg", quality));
}

// PUT a blob to a presigned URL, reporting bytes sent. XHR because fetch has no
// upload progress.
export function putBlob({url, headers = {}}, blob, {onProgress, signal} = {}) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url);
        for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
        xhr.upload.onprogress = (event) => onProgress?.(event.loaded);
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300
            ? resolve()
            : reject(new Error(`Storage refused the upload (${xhr.status})`)));
        xhr.onerror = () => reject(new Error("Network error during upload"));
        xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
        signal?.addEventListener("abort", () => xhr.abort(), {once: true});
        xhr.send(blob);
    });
}
