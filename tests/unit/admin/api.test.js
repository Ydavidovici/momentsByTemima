import {describe, expect, test} from "bun:test";
import {ApiError, createApi} from "../../../src/admin/lib/api.js";

const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), {
    status, headers: {"Content-Type": "application/json"},
});

// A fetch that answers from a queue of responses per path and records calls.
function fakeFetch(routes) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({url, method: init.method, body: init.body && JSON.parse(init.body)});
        const queue = routes[`${init.method} ${url}`];
        if (!queue?.length) throw new Error(`unexpected ${init.method} ${url}`);
        return queue.shift()();
    };
    return {fetchImpl, calls};
}

describe("createApi", () => {
    test("lists deliveries from the versioned admin route", async () => {
        const {fetchImpl, calls} = fakeFetch({
            "GET /api/v1/admin/deliveries": [() => json(200, {deliveries: [{id: "a"}]})],
        });
        expect(await createApi({fetchImpl}).listDeliveries()).toEqual([{id: "a"}]);
        expect(calls).toHaveLength(1);
    });

    test("on 401 refreshes once and retries", async () => {
        const {fetchImpl, calls} = fakeFetch({
            "GET /api/v1/admin/deliveries": [() => json(401), () => json(200, {deliveries: []})],
            "POST /api/auth/refresh": [() => json(200, {accessToken: "x"})],
        });
        expect(await createApi({fetchImpl}).listDeliveries()).toEqual([]);
        expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
            "GET /api/v1/admin/deliveries",
            "POST /api/auth/refresh",
            "GET /api/v1/admin/deliveries",
        ]);
    });

    test("throws 401 when the refresh fails, without retrying", async () => {
        const {fetchImpl, calls} = fakeFetch({
            "GET /api/v1/admin/deliveries": [() => json(401)],
            "POST /api/auth/refresh": [() => new Response("Invalid or expired refresh token.", {status: 401})],
        });
        const error = await createApi({fetchImpl}).listDeliveries().catch((e) => e);
        expect(error).toBeInstanceOf(ApiError);
        expect(error.status).toBe(401);
        expect(calls).toHaveLength(2);
    });

    test("concurrent 401s share one refresh", async () => {
        const {fetchImpl, calls} = fakeFetch({
            "GET /api/v1/admin/deliveries": [() => json(401), () => json(401),
                () => json(200, {deliveries: []}), () => json(200, {deliveries: []})],
            "POST /api/auth/refresh": [() => json(200, {})],
        });
        const api = createApi({fetchImpl});
        await Promise.all([api.listDeliveries(), api.listDeliveries()]);
        expect(calls.filter((c) => c.url === "/api/auth/refresh")).toHaveLength(1);
    });

    test("403 is not refreshed and carries a readable message", async () => {
        const {fetchImpl, calls} = fakeFetch({
            "GET /api/v1/admin/deliveries": [() => new Response("<html>403</html>", {status: 403})],
        });
        const error = await createApi({fetchImpl}).listDeliveries().catch((e) => e);
        expect(error.status).toBe(403);
        expect(error.message).toMatch(/access/);
        expect(calls).toHaveLength(1);
    });

    test("uses the server's message when it sends one", async () => {
        const {fetchImpl} = fakeFetch({
            "POST /api/v1/admin/deliveries": [() => json(422, {message: "A title is required."})],
        });
        const error = await createApi({fetchImpl}).createDelivery({title: ""}).catch((e) => e);
        expect(error.message).toBe("A title is required.");
    });

    test("encodes ids into paths and sends batch ids with uploads", async () => {
        const {fetchImpl, calls} = fakeFetch({
            "POST /api/v1/admin/deliveries/a%2Fb/uploads": [() => json(200, {uploads: []})],
            "DELETE /api/v1/admin/files/f%3F1": [() => new Response(null, {status: 204})],
        });
        const api = createApi({fetchImpl});
        await api.requestUploads("a/b", [{filename: "x.jpg"}], "batch-1");
        expect(calls[0].body).toEqual({batch_id: "batch-1", files: [{filename: "x.jpg"}]});
        expect(await api.deleteFile("f?1")).toBeNull();
    });

    test("login failures surface the status", async () => {
        const {fetchImpl} = fakeFetch({
            "POST /api/auth/login": [() => json(401, {message: "Invalid email or password."})],
        });
        const error = await createApi({fetchImpl}).login("a@b.c", "nope").catch((e) => e);
        expect(error.status).toBe(401);
    });
});
