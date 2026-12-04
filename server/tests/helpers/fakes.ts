import {randomUUID} from "node:crypto";
import type {Db, DeliveryChanges, DeliveryRow, FileRow, NewFile} from "../../src/db";
import type {Storage, StoredObject} from "../../src/storage";

// In-memory db-service, mirroring MomentsByTemimaController's behaviour.
export class FakeDb implements Db {
    deliveries = new Map<string, DeliveryRow & {token_hash: string}>();
    files = new Map<string, FileRow>();

    private summary(row: DeliveryRow & {token_hash: string}): DeliveryRow {
        const {token_hash, ...rest} = row;
        const own = [...this.files.values()].filter((f) => f.delivery_id === row.id);
        return {...rest, file_count: own.length, total_bytes: own.reduce((s, f) => s + f.size_bytes, 0)};
    }

    async listDeliveries() {
        return [...this.deliveries.values()].map((d) => this.summary(d));
    }

    async createDelivery(fields: DeliveryChanges & {title: string; token_hash: string}) {
        const row = {
            id: randomUUID(), client_name: "", client_email: "", disabled_at: null, first_opened_at: null,
            last_opened_at: null, created_at: new Date().toISOString(), file_count: 0, total_bytes: 0, ...fields,
        } as DeliveryRow & {token_hash: string};
        this.deliveries.set(row.id, row);
        return this.summary(row);
    }

    async getDelivery(id: string) {
        const row = this.deliveries.get(id);
        if (!row) return null;
        const files = [...this.files.values()].filter((f) => f.delivery_id === id).sort((a, b) => a.position - b.position);
        return {delivery: this.summary(row), files};
    }

    async updateDelivery(id: string, changes: DeliveryChanges) {
        const row = this.deliveries.get(id);
        if (!row) return null;
        Object.assign(row, changes);
        return this.summary(row);
    }

    async deleteDelivery(id: string) {
        for (const [fid, f] of this.files) if (f.delivery_id === id) this.files.delete(fid);
        return this.deliveries.delete(id);
    }

    async addFiles(deliveryId: string, files: NewFile[]) {
        let position = [...this.files.values()].filter((f) => f.delivery_id === deliveryId).length;
        return files.map((file) => {
            const row: FileRow = {
                ...file, id: randomUUID(), delivery_id: deliveryId, position: position++, created_at: new Date().toISOString(),
            };
            this.files.set(row.id, row);
            return row;
        });
    }

    async getFile(id: string) {
        return this.files.get(id) ?? null;
    }

    async deleteFile(id: string) {
        return this.files.delete(id);
    }

    async getDeliveryByTokenHash(hash: string) {
        const row = [...this.deliveries.values()].find((d) => d.token_hash === hash);
        return row ? this.getDelivery(row.id) : null;
    }

    async recordOpened(id: string) {
        const row = this.deliveries.get(id);
        if (!row) throw new Error("not found");
        const first = row.first_opened_at === null;
        const at = new Date().toISOString();
        row.first_opened_at ??= at;
        row.last_opened_at = at;
        return {first};
    }
}

// In-memory bucket. put() stands in for a browser PUT to a presigned URL.
export class FakeStorage implements Storage {
    objects = new Map<string, StoredObject>();
    presigned: {method: string; key: string; contentType?: string; sha256?: string}[] = [];

    async presignPut(key: string, {contentType, sha256}: {contentType: string; sha256?: string}) {
        this.presigned.push({method: "PUT", key, contentType, sha256});
        const headers: Record<string, string> = {"Content-Type": contentType};
        if (sha256) headers["x-amz-checksum-sha256"] = sha256;
        return {url: `https://storage.test/bucket/${key}?sig=put`, headers};
    }

    async presignGet(key: string) {
        this.presigned.push({method: "GET", key});
        return `https://storage.test/bucket/${key}?sig=get`;
    }

    async head(key: string) {
        return this.objects.get(key) ?? null;
    }

    async deleteKeys(keys: string[]) {
        for (const key of keys) this.objects.delete(key);
    }

    async deletePrefix(prefix: string) {
        let n = 0;
        for (const key of [...this.objects.keys()]) {
            if (key.startsWith(prefix)) {
                this.objects.delete(key);
                n++;
            }
        }
        return n;
    }

    // What a browser PUT does: store the body at the key in the URL.
    put(url: string, object: StoredObject) {
        const key = decodeURIComponent(new URL(url).pathname.replace(/^\/bucket\//, ""));
        this.objects.set(key, object);
    }
}
