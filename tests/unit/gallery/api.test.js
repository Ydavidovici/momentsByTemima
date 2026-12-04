import {expect, test} from "bun:test";
import {createGalleryApi} from "../../../src/gallery/lib/api.js";

function recorder(replies) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({url, ...init, body: init.body && JSON.parse(init.body)});
        const [status, body] = replies.shift();
        return new Response(JSON.stringify(body), {status});
    };
    return {calls, api: createGalleryApi({fetchImpl})};
}

test("open sends the secret once in the body, with cookies", async () => {
    const {calls, api} = recorder([[200, {delivery: {title: "T"}}]]);
    expect(await api.open("s3cret")).toEqual({delivery: {title: "T"}});
    expect(calls[0]).toMatchObject({url: "/api/v1/gallery/session", method: "POST", credentials: "same-origin", body: {secret: "s3cret"}});
});

test("later calls carry no secret", async () => {
    const {calls, api} = recorder([[200, {url: "https://u"}], [200, {files: [1]}], [200, {files: []}]]);
    expect(await api.downloadUrl("id/1")).toBe("https://u");
    expect(await api.downloads()).toEqual([1]);
    await api.delivery();
    expect(calls.map((c) => [c.method, c.url])).toEqual([
        ["GET", "/api/v1/gallery/files/id%2F1/download"],
        ["GET", "/api/v1/gallery/downloads"],
        ["GET", "/api/v1/gallery/delivery"],
    ]);
    expect(calls.every((c) => c.body === undefined)).toBe(true);
});

test("errors carry the server's message and status", async () => {
    const {api} = recorder([[404, {message: "This link isn't working."}]]);
    await expect(api.open("x")).rejects.toMatchObject({status: 404, message: "This link isn't working."});
});

test("network failure is a friendly error", async () => {
    const api = createGalleryApi({fetchImpl: async () => { throw new TypeError("Failed to fetch"); }});
    await expect(api.delivery()).rejects.toMatchObject({status: 0, message: expect.stringContaining("connection")});
});
