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

/**
 * Scans process.env and transparently decrypts any value prefixed with `enc:v1:` in memory.
 * Plaintext values are left untouched. Safe to call multiple times (idempotent).
 */
export function hydrateEncryptedEnv(): number {
    let decryptedCount = 0;
    for (const [key, val] of Object.entries(process.env)) {
        if (typeof val === "string" && val.trim().startsWith(PREFIX)) {
            try {
                process.env[key] = decryptEnvValue(val);
                decryptedCount++;
            } catch (err: any) {
                console.error(`[env-cipher] Failed to decrypt process.env.${key}: ${err.message}`);
            }
        }
    }
    return decryptedCount;
}
