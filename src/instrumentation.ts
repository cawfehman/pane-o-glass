/**
 * Next.js Instrumentation Hook
 * Runs once on Node.js server boot before any API route or Server Component executes.
 * Transparently decrypts any `enc:v1:...` secrets in process.env in memory.
 */
export async function register() {
    if (process.env.NEXT_RUNTIME === "nodejs") {
        const { hydrateEncryptedEnv } = await import("@/lib/env-cipher");
        const count = hydrateEncryptedEnv();
        if (count > 0) {
            console.log(`[env-cipher] Decrypted ${count} encrypted environment secret(s) in memory.`);
        }
    }
}
