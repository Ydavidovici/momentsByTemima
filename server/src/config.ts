// Environment for portal-service. See .env.example for what each one means.

export interface Config {
    port: number;
    siteOrigin: string;
    dbServiceUrl: string;
    uploadTokenSecret: string;
    s3: {
        endpoint: string;
        publicEndpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        secretAccessKey: string;
        createBucket: boolean;
    };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
    const missing: string[] = [];
    const need = (name: string) => {
        const value = env[name]?.trim();
        if (!value) missing.push(name);
        return value ?? "";
    };

    const config: Config = {
        port: Number(env.PORT || 4010),
        siteOrigin: need("SITE_ORIGIN").replace(/\/+$/, ""),
        dbServiceUrl: need("DB_SERVICE_URL").replace(/\/+$/, ""),
        uploadTokenSecret: need("UPLOAD_TOKEN_SECRET"),
        s3: {
            endpoint: need("S3_ENDPOINT"),
            // Where browsers reach storage; differs from S3_ENDPOINT when the
            // service talks to RustFS over the compose network.
            publicEndpoint: env.S3_PUBLIC_ENDPOINT?.trim() || env.S3_ENDPOINT?.trim() || "",
            region: env.S3_REGION?.trim() || "auto",
            bucket: need("S3_BUCKET"),
            accessKeyId: need("S3_ACCESS_KEY_ID"),
            secretAccessKey: need("S3_SECRET_ACCESS_KEY"),
            createBucket: env.S3_CREATE_BUCKET === "1",
        },
    };

    if (missing.length) throw new Error(`Missing environment: ${missing.join(", ")}`);
    if (config.uploadTokenSecret.length < 32) throw new Error("UPLOAD_TOKEN_SECRET must be at least 32 characters");
    return config;
}
