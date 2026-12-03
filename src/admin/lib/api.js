// Client for portal-service's admin API (clientPortalDesign.md → API sketch).
//
// Auth: nginx gates /api/v1/admin/ with auth_request against auth-service, so
// a missing or expired session comes back as 401 and an account without the
// momentsbytemima scope / admin role as 403. On a 401 we try one refresh
// (POST /api/auth/refresh re-issues the access cookie) and retry once; if that
// fails too, the caller shows the sign-in form.

export class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.name = "ApiError";
        this.status = status;
    }
}

export function createApi({fetchImpl = (...args) => fetch(...args), base = ""} = {}) {
    let refreshing = null;

    // Concurrent 401s share one refresh request.
    function refresh() {
        refreshing ??= fetchImpl(`${base}/api/auth/refresh`, {method: "POST", credentials: "same-origin"})
            .then((res) => res.ok)
            .catch(() => false)
            .finally(() => {
                refreshing = null;
            });
        return refreshing;
    }

    async function send(path, {method = "GET", body} = {}) {
        const init = {method, credentials: "same-origin", headers: {Accept: "application/json"}};
        if (body !== undefined) {
            init.headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(body);
        }
        return fetchImpl(`${base}${path}`, init);
    }

    async function request(path, options) {
        let res = await send(path, options);
        if (res.status === 401 && (await refresh())) res = await send(path, options);
        if (!res.ok) throw new ApiError(res.status, await errorMessage(res));
        if (res.status === 204) return null;
        return res.json();
    }

    const admin = (path) => `/api/v1/admin${path}`;
    const id = (value) => encodeURIComponent(value);

    return {
        async login(email, password) {
            const res = await send("/api/auth/login", {method: "POST", body: {email, password}});
            if (!res.ok) throw new ApiError(res.status, await errorMessage(res));
        },

        async logout() {
            await send("/api/auth/logout", {method: "POST"}).catch(() => {});
        },

        listDeliveries: () => request(admin("/deliveries")).then((response) => response.deliveries),
        createDelivery: (fields) => request(admin("/deliveries"), {method: "POST", body: fields}),
        getDelivery: (deliveryId) => request(admin(`/deliveries/${id(deliveryId)}`)),
        updateDelivery: (deliveryId, fields) => request(admin(`/deliveries/${id(deliveryId)}`), {method: "PATCH", body: fields}).then((response) => response.delivery),
        deleteDelivery: (deliveryId) => request(admin(`/deliveries/${id(deliveryId)}`), {method: "DELETE"}),
        newLink: (deliveryId) => request(admin(`/deliveries/${id(deliveryId)}/link`), {method: "POST"}).then((response) => response.link),
        requestUploads: (deliveryId, files, batchId) => request(admin(`/deliveries/${id(deliveryId)}/uploads`), {method: "POST", body: {batch_id: batchId, files}}).then((response) => response.uploads),
        confirmUploads: (deliveryId, uploads, batchId) =>request(admin(`/deliveries/${id(deliveryId)}/files`), {method: "POST", body: {batch_id: batchId, uploads}}),
        deleteFile: (fileId) => request(admin(`/files/${id(fileId)}`), {method: "DELETE"}),
    };
}

async function errorMessage(res) {
    try {
        const body = await res.json();
        if (body?.message) return body.message;
    } catch {
        // Not JSON (nginx error pages, auth-service plain-text replies).
    }
    if (res.status === 401) return "Please sign in.";
    if (res.status === 403) return "This account doesn't have access to the portal.";
    if (res.status === 404) return "Not found.";
    return `Something went wrong (${res.status}).`;
}
