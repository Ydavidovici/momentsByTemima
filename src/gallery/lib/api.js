// The client page's calls to portal-service (/api/v1/gallery, same origin).
// The link's secret is sent once, to /session, which answers with an HttpOnly
// cookie; every later call rides on that cookie.

export class GalleryError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const FALLBACK = "The photos can't be loaded right now. Please try again soon.";

export function createGalleryApi({base = "/api/v1/gallery", fetchImpl = (...args) => fetch(...args)} = {}) {
    async function call(method, path, body) {
        let res;
        try {
            res = await fetchImpl(`${base}${path}`, {
                method,
                credentials: "same-origin",
                headers: {Accept: "application/json", ...(body ? {"Content-Type": "application/json"} : {})},
                body: body ? JSON.stringify(body) : undefined,
            });
        } catch {
            throw new GalleryError(0, "Can't reach the server. Check your connection and try again.");
        }
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new GalleryError(res.status, data?.message ?? FALLBACK);
        return data;
    }

    return {
        open: (secret) => call("POST", "/session", {secret}),
        delivery: () => call("GET", "/delivery"),
        downloadUrl: async (fileId) => (await call("GET", `/files/${encodeURIComponent(fileId)}/download`)).url,
        downloads: async () => (await call("GET", "/downloads")).files,
    };
}
