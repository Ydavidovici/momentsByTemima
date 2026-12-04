// Client for db-service's /api/v1/momentsbytemima routes (compose network only).

export interface DeliveryRow {
    id: string;
    title: string;
    client_name: string;
    client_email: string;
    disabled_at: string | null;
    first_opened_at: string | null;
    last_opened_at: string | null;
    created_at: string;
    file_count: number;
    total_bytes: number;
}

export interface FileRow {
    id: string;
    delivery_id: string;
    original_key: string;
    preview_key: string;
    thumb_key: string;
    filename: string;
    content_type: string;
    size_bytes: number;
    sha256: string;
    width: number;
    height: number;
    position: number;
    created_at: string;
}

export type NewFile = Omit<FileRow, "id" | "delivery_id" | "position" | "created_at">;

export interface DeliveryChanges {
    title?: string;
    client_name?: string;
    client_email?: string;
    token_hash?: string;
    disabled_at?: string | null;
}

export interface Db {
    listDeliveries(): Promise<DeliveryRow[]>;
    createDelivery(fields: DeliveryChanges & {title: string; token_hash: string}): Promise<DeliveryRow>;
    getDelivery(id: string): Promise<{delivery: DeliveryRow; files: FileRow[]} | null>;
    updateDelivery(id: string, changes: DeliveryChanges): Promise<DeliveryRow | null>;
    deleteDelivery(id: string): Promise<boolean>;
    addFiles(deliveryId: string, files: NewFile[]): Promise<FileRow[]>;
    getFile(id: string): Promise<FileRow | null>;
    deleteFile(id: string): Promise<boolean>;
    // The client page: by the SHA-256 of the link secret (current link only).
    getDeliveryByTokenHash(hash: string): Promise<{delivery: DeliveryRow; files: FileRow[]} | null>;
    recordOpened(id: string): Promise<{first: boolean}>;
}

export class DbError extends Error {
    constructor(public status: number, message: string) {
        super(message);
        this.name = "DbError";
    }
}

export class HttpDb implements Db {
    constructor(private baseUrl: string, private fetchImpl: typeof fetch = fetch) {}

    private async call(method: string, path: string, body?: unknown): Promise<{status: number; data: any}> {
        let res: Response;
        try {
            res = await this.fetchImpl(`${this.baseUrl}${path}`, {
                method,
                headers: {Accept: "application/json", ...(body ? {"Content-Type": "application/json"} : {})},
                body: body ? JSON.stringify(body) : undefined,
                signal: AbortSignal.timeout(10_000),
            });
        } catch (error) {
            throw new DbError(503, `db-service unreachable: ${(error as Error).message}`);
        }
        const data: any = res.status === 204 ? null : await res.json().catch(() => null);
        if (res.status === 404) return {status: 404, data: null};
        if (!res.ok) throw new DbError(res.status, data?.message ?? `db-service ${method} ${path} → ${res.status}`);
        return {status: res.status, data};
    }

    async listDeliveries() {
        return (await this.call("GET", "/deliveries")).data.deliveries;
    }

    async createDelivery(fields: DeliveryChanges & {title: string; token_hash: string}) {
        return (await this.call("POST", "/deliveries", fields)).data.delivery;
    }

    async getDelivery(id: string) {
        const {data} = await this.call("GET", `/deliveries/${encodeURIComponent(id)}`);
        return data ? {delivery: data.delivery, files: data.files} : null;
    }

    async updateDelivery(id: string, changes: DeliveryChanges) {
        const {data} = await this.call("PATCH", `/deliveries/${encodeURIComponent(id)}`, changes);
        return data?.delivery ?? null;
    }

    async deleteDelivery(id: string) {
        return (await this.call("DELETE", `/deliveries/${encodeURIComponent(id)}`)).status !== 404;
    }

    async addFiles(deliveryId: string, files: NewFile[]) {
        const {status, data} = await this.call("POST", `/deliveries/${encodeURIComponent(deliveryId)}/files`, {files});
        if (status === 404) throw new DbError(404, "Delivery not found");
        return data.files;
    }

    async getFile(id: string) {
        return (await this.call("GET", `/files/${encodeURIComponent(id)}`)).data?.file ?? null;
    }

    async deleteFile(id: string) {
        return (await this.call("DELETE", `/files/${encodeURIComponent(id)}`)).status !== 404;
    }

    async getDeliveryByTokenHash(hash: string) {
        if (!/^[0-9a-f]{64}$/.test(hash)) return null;
        const {data} = await this.call("GET", `/deliveries/by-token/${hash}`);
        return data ? {delivery: data.delivery, files: data.files} : null;
    }

    async recordOpened(id: string) {
        const {status, data} = await this.call("POST", `/deliveries/${encodeURIComponent(id)}/opened`);
        if (status === 404) throw new DbError(404, "Delivery not found");
        return {first: Boolean(data?.first)};
    }
}
