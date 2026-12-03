export function formatBytes(bytes) {
    if (!bytes) return "0 MB";
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDate(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleDateString(undefined, {year: "numeric", month: "short", day: "numeric"});
}

// One line for a delivery's state, most important first.
export function deliveryStatus(delivery) {
    if (delivery.disabled_at) return {label: "Link disabled", tone: "off"};
    if (delivery.last_opened_at) return {label: `Opened ${formatDate(delivery.last_opened_at)}`, tone: "ok"};
    return {label: "Not opened yet", tone: "idle"};
}

export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
