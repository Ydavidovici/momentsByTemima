import {describe, expect, test} from "bun:test";
import {deliveryStatus, formatBytes} from "../../../src/admin/lib/format.js";

describe("format", () => {
    test("formatBytes", () => {
        expect(formatBytes(0)).toBe("0 MB");
        expect(formatBytes(2048)).toBe("2 KB");
        expect(formatBytes(5.5 * 1024 ** 2)).toBe("5.5 MB");
        expect(formatBytes(800 * 1024 ** 2)).toBe("800 MB");
        expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.50 GB");
    });

    test("deliveryStatus puts disabled first", () => {
        expect(deliveryStatus({disabled_at: "x", last_opened_at: "2026-01-01"}).tone).toBe("off");
        expect(deliveryStatus({last_opened_at: "2026-01-01T00:00:00Z"}).tone).toBe("ok");
        expect(deliveryStatus({}).label).toBe("Not opened yet");
    });
});
