import crypto from "crypto";
import fs from "fs";

const PREFIX = "enc:v1:";
const AAD = Buffer.from("netcrawl-env-v1", "utf-8");
const DEFAULT_KEY_PATHS = [
    "/etc/pane-o-glass/master.key",
    "/etc/pane-o-glass/crawler.key",
];

let cachedKey: Buffer | null = null;

function loadMasterKey(keyFileOverride?: string): Buffer {
    if (!keyFileOverride && cachedKey) return cachedKey;

    const candidates: string[] = [];
    if (keyFileOverride) candidates.push(keyFileOverride);
    if (process.env.PANE_O_GLASS_MASTER_KEY_FILE) candidates.push(process.env.PANE_O_GLASS_MASTER_KEY_FILE);
    if (process.env.NETCRAWL_MASTER_KEY_FILE) candidates.push(process.env.NETCRAWL_MASTER_KEY_FILE);
    candidates.push(...DEFAULT_KEY_PATHS);

    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                const raw = fs.readFileSync(candidate, "utf-8").trim();
                if (raw) {
                    const key = crypto.createHash("sha256").update(raw, "utf-8").digest();
                    if (!keyFileOverride) cachedKey = key;
                    return key;
                }
            }
        } catch {
            // Try next candidate
        }
    }

    const fallbackSecret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
    if (fallbackSecret) {
        const key = crypto.createHash("sha256").update(`netcrawl-env-v1:${fallbackSecret}`, "utf-8").digest();
        if (!keyFileOverride) cachedKey = key;
        return key;
    }

    throw new Error(
        "No master key available to decrypt enc:v1: secrets. " +
        "Create /etc/pane-o-glass/master.key (or set PANE_O_GLASS_MASTER_KEY_FILE / AUTH_SECRET)."
    );
}

export function isEncryptedValue(value: string | undefined | null): boolean {
    return typeof value === "string" && value.trim().startsWith(PREFIX);
}

export function encryptEnvValue(plaintext: string, keyFileOverride?: string): string {
    const key = loadMasterKey(keyFileOverride);
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(AAD);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf-8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const token = Buffer.concat([nonce, encrypted, tag]).toString("base64url");
    return `${PREFIX}${token}`;
}

export function decryptEnvValue(value: string | undefined | null, keyFileOverride?: string): string {
    if (!value) return "";
    const stripped = value.trim();
    if (!stripped.startsWith(PREFIX)) return value;

    const token = stripped.slice(PREFIX.length);
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 28) {
        throw new Error("Invalid enc:v1: token payload.");
    }

    const nonce = raw.subarray(0, 12);
    const tag = raw.subarray(raw.length - 16);
    const ciphertext = raw.subarray(12, raw.length - 16);

    const key = loadMasterKey(keyFileOverride);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf-8");
}

function decryptNestedJsonStrings(node: any): { value: any; count: number } {
    if (typeof node === "string") {
        if (node.trim().startsWith(PREFIX)) {
            return { value: decryptEnvValue(node), count: 1 };
        }
        return { value: node, count: 0 };
    }
    if (Array.isArray(node)) {
        let count = 0;
        const arr = node.map((item) => {
            const res = decryptNestedJsonStrings(item);
            count += res.count;
            return res.value;
        });
        return { value: arr, count };
    }
    if (node && typeof node === "object") {
        let count = 0;
        const obj: Record<string, any> = {};
        for (const [k, v] of Object.entries(node)) {
            const res = decryptNestedJsonStrings(v);
            count += res.count;
            obj[k] = res.value;
        }
        return { value: obj, count };
    }
    return { value: node, count: 0 };
}

/**
 * Scans process.env and transparently decrypts any value prefixed with `enc:v1:` in memory,
 * including `enc:v1:` fields nested inside JSON env vars (e.g. FIREWALL_CONFIG, S2S_FIREWALL_CONFIG).
 * Also assembles `process.env.DATABASE_URL` from DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD
 * when `DATABASE_URL` is not explicitly set. Plaintext values are left untouched.
 */
export function hydrateEncryptedEnv(): number {
    let decryptedCount = 0;
    for (const [key, val] of Object.entries(process.env)) {
        if (typeof val !== "string") continue;
        const trimmed = val.trim();
        if (trimmed.startsWith(PREFIX)) {
            try {
                process.env[key] = decryptEnvValue(trimmed);
                decryptedCount++;
            } catch (err: any) {
                console.error(`[env-cipher] Failed to decrypt process.env.${key}: ${err.message}`);
            }
        } else if ((trimmed.startsWith("[") || trimmed.startsWith("{")) && trimmed.includes(PREFIX)) {
            try {
                const parsed = JSON.parse(trimmed);
                const res = decryptNestedJsonStrings(parsed);
                if (res.count > 0) {
                    process.env[key] = JSON.stringify(res.value);
                    decryptedCount += res.count;
                }
            } catch (err: any) {
                console.error(`[env-cipher] Failed to decrypt nested JSON secrets in process.env.${key}: ${err.message}`);
            }
        }
    }

    // Assemble DATABASE_URL in memory from split DB_* variables if DATABASE_URL is not set
    if (!process.env.DATABASE_URL && process.env.DB_HOST && process.env.DB_NAME && process.env.DB_USER && process.env.DB_PASSWORD) {
        const host = process.env.DB_HOST.trim();
        const port = (process.env.DB_PORT || "5432").trim();
        const name = process.env.DB_NAME.trim();
        const schema = (process.env.DB_SCHEMA || "public").trim();
        const user = encodeURIComponent(process.env.DB_USER);
        const pass = encodeURIComponent(process.env.DB_PASSWORD);
        process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${name}?schema=${encodeURIComponent(schema)}`;
    }

    return decryptedCount;
}
