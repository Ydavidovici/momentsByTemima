import {describe, expect, test} from "bun:test";
import {DbError, HttpDb} from "../../src/db";

const BASE = "http://db-service:4001/api/v1/momentsbytemima";

function fake(status: number, body?: unknown) {
    const calls: {url: string; method: string; body?: unknown}[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
        calls.push({url, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined});
        return new Response(body === undefined ? null : JSON.stringify(body), {status});
    }) as unknown as typeof fetch;
    return {db: new HttpDb(BASE, fetchImpl), calls};
}

describe("HttpDb", () => {
    test("unwraps responses and encodes ids", async () => {
        const {db, calls} = fake(200, {delivery: {id: "a"}, files: []});
        expect(await db.getDelivery("a/b")).toEqual({delivery: {id: "a"} as any, files: []});
        expect(calls[0]!.url).toBe(`${BASE}/deliveries/a%2Fb`);
    });

    test("404s become null / false", async () => {
        const {db} = fake(404, {message: "Not found"});
        expect(await db.getDelivery("x")).toBeNull();
        expect(await db.updateDelivery("x", {title: "t"})).toBeNull();
        expect(await db.deleteDelivery("x")).toBe(false);
        expect(await db.getFile("x")).toBeNull();
        await expect(db.addFiles("x", [])).rejects.toBeInstanceOf(DbError);
    });

    test("other failures throw DbError with the status", async () => {
        const {db} = fake(422, {message: "The title field is required."});
        const error = await db.createDelivery({title: "", token_hash: "h"}).catch((e) => e);
        expect(error).toBeInstanceOf(DbError);
        expect(error.status).toBe(422);
    });

    test("an unreachable db-service is a 503 DbError", async () => {
        const db = new HttpDb(BASE, (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
        const error = await db.listDeliveries().catch((e) => e);
        expect(error.status).toBe(503);
    });

    test("delete returns true on 204", async () => {
        const {db, calls} = fake(204);
        expect(await db.deleteFile("f")).toBe(true);
        expect(calls[0]!.method).toBe("DELETE");
    });
});
