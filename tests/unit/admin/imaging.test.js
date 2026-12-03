import {describe, expect, test} from "bun:test";
import {fitWithin, MAX_FILE_BYTES, rejectReason, sha256Base64} from "../../../src/admin/lib/imaging.js";

describe("imaging helpers", () => {
    test("fitWithin caps the long edge and never enlarges", () => {
        expect(fitWithin(6000, 4000, 2048)).toEqual({width: 2048, height: 1365});
        expect(fitWithin(3000, 4500, 600)).toEqual({width: 400, height: 600});
        expect(fitWithin(500, 300, 600)).toEqual({width: 500, height: 300});
    });

    test("rejectReason accepts photos and refuses others", () => {
        const make = (type, size = 10) => ({type, size});
        expect(rejectReason(make("image/jpeg"))).toBeNull();
        expect(rejectReason(make("image/heic"))).toMatch(/JPEG/);
        expect(rejectReason(make("application/pdf"))).toMatch(/JPEG/);
        expect(rejectReason(make("image/png", MAX_FILE_BYTES + 1))).toMatch(/Larger/);
        expect(rejectReason(make("image/webp", 0))).toMatch(/Empty/);
    });

    test("sha256Base64 matches the known digest", async () => {
        expect(await sha256Base64(new Blob(["abc"]))).toBe("ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=");
    });
});
