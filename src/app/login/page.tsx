"use client";

import { signIn } from "next-auth/react"
import { useState, Suspense, useEffect } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { getEffectivePermissions } from "@/app/actions/permissions"

const ROUTE_PERMISSION_MAP: Array<{ prefix: string; toolId: string }> = [
    { prefix: "/queries/firewall", toolId: "firewall" },
    { prefix: "/queries/netscaler", toolId: "netscaler" },
    { prefix: "/queries/vpn-reporting", toolId: "vpn-reporting" },
    { prefix: "/queries/vpn-s2s", toolId: "vpn-s2s" },
    { prefix: "/queries/vpn", toolId: "vpn" },
    { prefix: "/queries/ise", toolId: "ise" },
    { prefix: "/queries/tacacs", toolId: "ise-tacacs" },
    { prefix: "/queries/meraki", toolId: "meraki" },
    { prefix: "/queries/wireless", toolId: "wireless" },
    { prefix: "/queries/account-lockout", toolId: "account-lockout" },
    { prefix: "/queries/ironport", toolId: "ironport" },
    { prefix: "/queries/bec", toolId: "bec" },
    { prefix: "/queries/etd", toolId: "etd" },
    { prefix: "/queries/hibp/account", toolId: "hibp-account" },
    { prefix: "/queries/hibp/domain", toolId: "hibp-domain" },
    { prefix: "/queries/threat-intel", toolId: "threat-intel" },
    { prefix: "/queries/crawler", toolId: "crawler" },
    { prefix: "/notifications", toolId: "notification-center" },
    { prefix: "/queries/graylog-exporter", toolId: "graylog-exporter" },
];

function sanitizeReturnPath(raw: string | null | undefined): string | null {
    if (!raw) return null;
    let candidate = raw.trim();
    if (typeof window !== "undefined" && candidate.startsWith(window.location.origin)) {
        candidate = candidate.slice(window.location.origin.length);
    }
    if (
        !candidate.startsWith("/") ||
        candidate.startsWith("//") ||
        candidate.startsWith("/login") ||
        candidate.startsWith("/api/auth")
    ) {
        return null;
    }
    return candidate;
}

export default function LoginPage() {
    return (
        <Suspense fallback={<div className="login-container"><div className="login-card">Loading...</div></div>}>
            <LoginContent />
        </Suspense>
    );
}

function LoginContent() {
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const router = useRouter();
    const searchParams = useSearchParams();
    const isTimeout = searchParams.get("timeout") === "true";

    // Proactive Refresh: If the user stays on the login page for 20 minutes, 
    // force a reload to keep the CSRF token fresh.
    useEffect(() => {
        const refreshTimer = setTimeout(() => {
            if (!isLoading) {
                window.location.reload();
            }
        }, 20 * 60 * 1000); // 20 minutes

        return () => clearTimeout(refreshTimer);
    }, [isLoading]);

    const resolveAuthorizedTarget = async (): Promise<string> => {
        let rawReturn = searchParams.get("returnTo") || searchParams.get("callbackUrl");
        if (!rawReturn && typeof window !== "undefined") {
            try {
                rawReturn = sessionStorage.getItem("pane_post_login_return_to");
            } catch {}
        }
        if (typeof window !== "undefined") {
            try {
                sessionStorage.removeItem("pane_post_login_return_to");
            } catch {}
        }

        const safePath = sanitizeReturnPath(rawReturn);
        if (!safePath || safePath === "/") return "/";

        try {
            const allowedTools = await getEffectivePermissions();
            const matchedRule = ROUTE_PERMISSION_MAP.find((r) => safePath.startsWith(r.prefix));
            if (matchedRule && !allowedTools.includes(matchedRule.toolId)) {
                return "/";
            }
        } catch {
            // If permission lookup fails, allow navigation and let server page guard handle it
        }

        return safePath;
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(false);
        setIsLoading(true);

        try {
            const res = await signIn("credentials", {
                username,
                password,
                redirect: false,
            });

            if (res?.error) {
                // If the error seems related to a stale session/CSRF (often signaled by status 401/403 or specific codes),
                // we'll notify the user and force a reload.
                if (res.error === "CredentialsSignin" || res.error === "CallbackRouteError" || res.status === 401) {
                    // Check if they've been here a while and might have a stale CSRF
                    setError(true);
                    setPassword("");
                    
                    // We'll give it one second to show the error, then force a reload to get a fresh token
                    setTimeout(() => {
                        window.location.reload();
                    }, 1500);
                    return;
                }

                setError(true);
                setPassword("");
                setTimeout(() => setError(false), 2000);
            } else if (res?.ok) {
                const targetUrl = await resolveAuthorizedTarget();
                router.push(targetUrl);
                router.refresh();
            }
        } catch (err) {
            console.error("Login submission error:", err);
            setError(true);
            setPassword("");
            // For catch-all errors, a reload is usually the safest rescue
            setTimeout(() => window.location.reload(), 1500);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="login-container">
            <div className={`login-card ${error ? 'shake-animation' : ''}`}>
                <h1 className={`transition-colors duration-300 ${error ? 'text-red-500' : 'text-inherit'}`}>
                    {error ? 'Access Denied' : 'Welcome Back'}
                </h1>
                {isTimeout && (
                    <div className="bg-amber-500/10 border border-amber-500 text-amber-500 p-3 rounded mb-4 text-sm">
                        Your session has expired due to inactivity. Please sign in again to resume where you left off.
                    </div>
                )}
                <p>Sign in to your dashboard</p>
                <form onSubmit={handleSubmit} className="login-form">
                    <div className="input-group">
                        <label htmlFor="username">Username</label>
                        <input
                            name="username"
                            id="username"
                            type="text"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            required
                            disabled={isLoading}
                        />
                    </div>
                    <div className="input-group">
                        <label htmlFor="password">Password</label>
                        <input
                            name="password"
                            id="password"
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            required
                            disabled={isLoading}
                        />
                    </div>
                    <button type="submit" className="btn-primary" disabled={isLoading}>
                        {isLoading ? 'Authenticating...' : 'Sign In'}
                    </button>
                    {error && <p className="text-red-500 text-sm mt-4 text-center">Invalid username or password.</p>}
                </form>

                <div className="mt-8 pt-6 border-t border-border-color text-center">
                    <p className="text-text-muted text-sm mb-3">Security Tools</p>
                    <a href="/public/password-check" className="flex items-center justify-center gap-2 p-3 bg-yellow-500/5 border border-yellow-500/20 rounded-lg text-yellow-500 no-underline text-[0.9rem] transition-all duration-200">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                        Public Password Risk Check
                    </a>
                </div>
            </div>
        </div>
    )
}
