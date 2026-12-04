import {GalleryError} from "./api.js";

// Stand-in for /api/v1/gallery when VITE_PORTAL_MOCK=1 (`bun run dev:mock`),
// using the site's own sample photos. Any link secret opens it; a secret of
// "expired" shows the "link isn't working" page.

const SAMPLES = [
    ["/autumn-family.jpg", 1280398, 1600, 1067],
    ["/autumn-mother-daughter.jpg", 850879, 1067, 1600],
    ["/autumn-father-daughter.jpg", 980059, 1600, 1067],
    ["/first-steps.jpg", 582127, 1067, 1600],
    ["/autumn-boy.jpg", 1206371, 1600, 1067],
    ["/getting-ready.jpg", 849408, 1067, 1600],
    ["/bridal-portrait.jpg", 325310, 1067, 1600],
    ["/slide-3.jpg", 1496974, 1600, 1067],
];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createMockGalleryApi() {
    let open = false;
    const files = SAMPLES.map(([src, size, width, height], i) => ({
        id: `mock-${i}`,
        filename: src.slice(1),
        size_bytes: size,
        width,
        height,
        thumb_url: src,
        preview_url: src,
        original_url: src,
    }));
    const delivery = {
        title: "Cohen Family — Oct 2026",
        photo_count: files.length,
        total_bytes: files.reduce((s, f) => s + f.size_bytes, 0),
    };
    const NOT_VALID = "This link isn't working. Please ask Temima for a new one.";

    return {
        async open(secret) {
            await wait(300);
            if (secret === "expired") throw new GalleryError(404, NOT_VALID);
            open = true;
            return {delivery};
        },
        async delivery() {
            await wait(200);
            if (!open) throw new GalleryError(401, NOT_VALID);
            return {delivery, files: files.map(({original_url, ...f}) => f)};
        },
        async downloadUrl(id) {
            return files.find((f) => f.id === id)?.original_url;
        },
        async downloads() {
            return files.map((f) => ({id: f.id, filename: f.filename, size_bytes: f.size_bytes, url: f.original_url}));
        },
    };
}
