#!/usr/bin/env node
/**
 * Wrapper around Prisma CLI that loads .env, decrypts any `enc:v1:...` secrets in memory,
 * assembles DATABASE_URL from DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD if used,
 * and invokes `npx prisma <args>` without ever writing plaintext credentials to disk.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const dotenv = require("dotenv");

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const PREFIX = "enc:v1:";
const AAD = Buffer.from("netcrawl-env-v1", "utf-8");
const DEFAULT_KEY_PATHS = ["/etc/pane-o-glass/master.key", "/etc/pane-o-glass/crawler.key"];

function loadMasterKey() {
    const candidates = [
        process.env.PANE_O_GLASS_MASTER_KEY_FILE,
        process.env.NETCRAWL_MASTER_KEY_FILE,
        ...DEFAULT_KEY_PATHS,
    ].filter(Boolean);

    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                const raw = fs.readFileSync(candidate, "utf-8").trim();
                if (raw) return crypto.createHash("sha256").update(raw, "utf-8").digest();
            }
        } catch {}
    }

    const fallback = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
    if (fallback) {
        return crypto.createHash("sha256").update(`netcrawl-env-v1:${fallback}`, "utf-8").digest();
    }
    throw new Error("No master key available to decrypt enc:v1: secrets for Prisma.");
}

function decryptVal(val) {
    const token = val.trim().slice(PREFIX.length);
    const raw = Buffer.from(token, "base64url");
    const nonce = raw.subarray(0, 12);
    const tag = raw.subarray(raw.length - 16);
    const ciphertext = raw.subarray(12, raw.length - 16);
    const decipher = crypto.createDecipheriv("aes-256-gcm", loadMasterKey(), nonce);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf-8");
}

for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && v.trim().startsWith(PREFIX)) {
        process.env[k] = decryptVal(v);
    }
}

if (!process.env.DATABASE_URL && process.env.DB_HOST && process.env.DB_NAME && process.env.DB_USER && process.env.DB_PASSWORD) {
    const host = process.env.DB_HOST.trim();
    const port = (process.env.DB_PORT || "5432").trim();
    const name = process.env.DB_NAME.trim();
    const schema = (process.env.DB_SCHEMA || "public").trim();
    const user = encodeURIComponent(process.env.DB_USER);
    const pass = encodeURIComponent(process.env.DB_PASSWORD);
    process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${name}?schema=${encodeURIComponent(schema)}`;
}

const args = process.argv.slice(2);
const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
const res = spawnSync(npxCmd, ["prisma", ...args], {
    stdio: "inherit",
    env: process.env,
    shell: process.platform === "win32",
});

process.exit(res.status ?? 1);
