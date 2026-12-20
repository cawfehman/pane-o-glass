import fs from "fs";
import path from "path";
import crypto from "crypto";

export interface CrawlLockInfo {
    token: string;
    pid: number;
    startedBy: string;
    source: "gui" | "cron";
    seeds: string[];
    startedAt: string;
}

const MAX_LOCK_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours safety ceiling

function isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err: any) {
        // EPERM means the process exists but belongs to another user
        return err?.code === "EPERM";
    }
}

export function getCrawlLockPath(crawlerDir: string): string {
    return path.join(crawlerDir, "data", ".crawl.lock");
}

export function readCrawlLock(crawlerDir: string): CrawlLockInfo | null {
    const lockPath = getCrawlLockPath(crawlerDir);
    if (!fs.existsSync(lockPath)) return null;
    try {
        const raw = fs.readFileSync(lockPath, "utf-8");
        return JSON.parse(raw) as CrawlLockInfo;
    } catch {
        return null;
    }
}

/**
 * Atomically acquire the shared network crawl lock across GUI and cron processes.
 * Automatically clears stale locks left behind by crashed or rebooted processes.
 */
export function acquireCrawlLock(
    crawlerDir: string,
    startedBy: string,
    source: "gui" | "cron",
    seeds: string[]
): { acquired: true; lock: CrawlLockInfo } | { acquired: false; holder: CrawlLockInfo | null } {
    const lockPath = getCrawlLockPath(crawlerDir);
    const dataDir = path.dirname(lockPath);
    if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
    }

    const lock: CrawlLockInfo = {
        token: crypto.randomBytes(12).toString("hex"),
        pid: process.pid,
        startedBy,
        source,
        seeds,
        startedAt: new Date().toISOString(),
    };

    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2), { encoding: "utf-8", flag: "wx" });
            return { acquired: true, lock };
        } catch (err: any) {
            if (err?.code !== "EEXIST") {
                throw err;
            }
            const existing = readCrawlLock(crawlerDir);
            const ageMs = existing?.startedAt ? Date.now() - new Date(existing.startedAt).getTime() : Infinity;
            const alive = existing ? isPidAlive(existing.pid) : false;

            if (!existing || !alive || ageMs > MAX_LOCK_AGE_MS) {
                // Stale lock from a crashed/dead process — clean up and retry once
                try {
                    fs.unlinkSync(lockPath);
                } catch {}
                continue;
            }

            return { acquired: false, holder: existing };
        }
    }

    return { acquired: false, holder: readCrawlLock(crawlerDir) };
}

/**
 * Release the crawl lock only if it still belongs to this run's token.
 */
export function releaseCrawlLock(crawlerDir: string, token: string | null | undefined): void {
    if (!token) return;
    const lockPath = getCrawlLockPath(crawlerDir);
    try {
        const existing = readCrawlLock(crawlerDir);
        if (existing && existing.token === token) {
            fs.unlinkSync(lockPath);
        }
    } catch {
        // ignore cleanup errors
    }
}
