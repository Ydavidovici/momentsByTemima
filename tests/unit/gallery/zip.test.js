import {describe, expect, test} from "bun:test";
import {crc32, createZip, uniqueNames} from "../../../src/gallery/lib/zip.js";
import {buildZip, zipName} from "../../../src/gallery/lib/downloadAll.js";

const bytes = (s) => new TextEncoder().encode(s);

// Reads a stored-only zip back: [{name, data}] from the central directory.
async function readZip(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(buf.buffer);
    const end = buf.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const out = [];
    for (let i = 0; i < count; i++) {
        expect(view.getUint32(at, true)).toBe(0x02014b50);
        const crc = view.getUint32(at + 16, true);
        const size = view.getUint32(at + 24, true);
        const nameLen = view.getUint16(at + 28, true);
        const offset = view.getUint32(at + 42, true);
        const name = new TextDecoder().decode(buf.slice(at + 46, at + 46 + nameLen));
        expect(view.getUint32(offset, true)).toBe(0x04034b50);
        const dataAt = offset + 30 + view.getUint16(offset + 26, true);
        const data = buf.slice(dataAt, dataAt + size);
        expect(crc32(data)).toBe(crc);
        out.push({name, data: new TextDecoder().decode(data)});
        at += 46 + nameLen;
    }
    return out;
}

describe("zip", () => {
    test("crc32 matches the standard check value", () => {
        expect(crc32(bytes("123456789"))).toBe(0xcbf43926);
        expect(crc32(bytes(""))).toBe(0);
    });

    test("entries round-trip, in order, with UTF-8 names", async () => {
        const zip = await createZip([
            {name: "a.jpg", blob: new Blob([bytes("first")])},
            {name: "חתונה.jpg", blob: new Blob([bytes("second photo")])},
        ]);
        expect(zip.type).toBe("application/zip");
        expect(await readZip(zip)).toEqual([
            {name: "a.jpg", data: "first"},
            {name: "חתונה.jpg", data: "second photo"},
        ]);
    });

    test("duplicate and unsafe filenames get distinct, safe names", () => {
        expect(uniqueNames(["a.jpg", "A.jpg", "a.jpg", "x/y.jpg", "", "noext", "noext"]))
            .toEqual(["a.jpg", "A (2).jpg", "a (3).jpg", "x_y.jpg", "photo", "noext", "noext (2)"]);
    });

    test("zip file name comes from the delivery title", () => {
        expect(zipName("Cohen Family — Oct 2026")).toBe("Cohen Family — Oct 2026.zip");
        expect(zipName('a/b:c?')).toBe("a b c.zip");
        expect(zipName("  ")).toBe("Photos.zip");
    });
});

describe("buildZip (download all)", () => {
    const files = [
        {filename: "one.jpg", size_bytes: 3, url: "https://x/1"},
        {filename: "two.jpg", size_bytes: 3, url: "https://x/2"},
        {filename: "one.jpg", size_bytes: 5, url: "https://x/3"},
    ];
    const body = {"https://x/1": "111", "https://x/2": "222", "https://x/3": "33333"};

    test("fetches every photo and zips them in delivery order", async () => {
        const progress = [];
        // Reverse finishing order, so order can't come from completion.
        const fetchImpl = async (url) => {
            await new Promise((r) => setTimeout(r, url.endsWith("1") ? 20 : 1));
            return new Response(body[url]);
        };
        const zip = await buildZip(files, {fetchImpl, onProgress: (p) => progress.push(p)});
        expect(await readZip(zip)).toEqual([
            {name: "one.jpg", data: "111"},
            {name: "two.jpg", data: "222"},
            {name: "one (2).jpg", data: "33333"},
        ]);
        expect(progress.at(-1)).toEqual({done: 11, total: 11, photos: 3, of: 3});
    });

    test("a failed photo fails the whole download", async () => {
        const fetchImpl = async (url) => new Response("nope", {status: url.endsWith("2") ? 403 : 200});
        await expect(buildZip(files, {fetchImpl})).rejects.toThrow("two.jpg");
    });

    test("too large for one zip says so before downloading anything", async () => {
        let fetched = 0;
        const big = [{filename: "a.jpg", size_bytes: 5 * 1024 ** 3, url: "https://x/1"}];
        await expect(buildZip(big, {fetchImpl: async () => { fetched++; return new Response("x"); }}))
            .rejects.toThrow("one at a time");
        expect(fetched).toBe(0);
    });
});
