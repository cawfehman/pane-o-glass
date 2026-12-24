import NextAuth from "next-auth"
import CredentialsProvider from "next-auth/providers/credentials"
import { prisma } from "./prisma"
import bcrypt from "bcryptjs"
import { authConfig } from "./auth.config"
import { logAudit } from "./audit"
import { authenticateWithAD } from "./ldap"

export const { handlers, auth, signIn, signOut } = NextAuth({
    ...authConfig,
    trustHost: true,
    providers: [
        CredentialsProvider({
            name: "Credentials",
            credentials: {
                username: { label: "Username", type: "text" },
                password: { label: "Password", type: "password" }
            },
            async authorize(credentials, req) {
                if (!credentials?.username || !credentials?.password) return null

                // Try to extract IP early for audit logging
                let clientIp = 'internal';
                try {
                    const forwardedFor = typeof req?.headers?.get === 'function'
                        ? req.headers.get("x-forwarded-for")
                        : (req?.headers as any)?.["x-forwarded-for"];

                    if (forwardedFor) {
                        clientIp = String(forwardedFor).split(',')[0].trim();
                    }
                } catch (e) {
                    console.error("Failed to extract IP during login", e);
                }

                const inputUsername = credentials.username as string;
                const cleanUsername = inputUsername.toLowerCase().endsWith("@cooperhealth.edu")
                    ? inputUsername.slice(0, -17)
                    : inputUsername;

                let user = await prisma.user.findUnique({
                    where: { username: cleanUsername }
                });

                const isLocalUser = user ? !user.isExternal : false;
                let adGroups: string[] = [];

                if (isLocalUser && user) {
                    if (!user.password) {
                        await logAudit("LOGIN_FAILURE", `Local login attempt for user without password: ${user.username}`, user.id, clientIp);
                        return null;
                    }

                    const passwordsMatch = await bcrypt.compare(
                        credentials.password as string,
                        user.password
                    );

                    if (!passwordsMatch) {
                        await logAudit("LOGIN_FAILURE", `Incorrect local password for user: ${user.username}`, user.id, clientIp);
                        return null;
                    }
                } else {
                    const adAuthResult = await authenticateWithAD(credentials.username as string, credentials.password as string);
                    if (!adAuthResult.isValid) {
                        await logAudit("LOGIN_FAILURE", `AD authentication failed for user: ${cleanUsername}`, user?.id, clientIp);
                        return null;
                    }

                    adGroups = adAuthResult.groups;

                    // Match CN from Distinguished Name (DN)
                    const hasGroup = (cnName: string) => {
                        const searchStr = `cn=${cnName.toLowerCase()}`;
                        return adGroups.some(g => {
                            const lower = g.toLowerCase();
                            return lower === cnName.toLowerCase() || 
                                   lower.startsWith(searchStr + ",") || 
                                   lower.includes("," + searchStr + ",") || 
                                   lower.endsWith("," + searchStr);
                        });
                    };

                    let adRole: string | null = null;
                    if (hasGroup("InfoSecTools_ADMIN")) adRole = "ADMIN";
                    else if (hasGroup("InfoSecTools_SYSTEMS")) adRole = "SYSTEMS";
                    else if (hasGroup("InfoSecTools_IAM")) adRole = "IAM";
                    else if (hasGroup("InfoSecTools_ANALYST")) adRole = "ANALYST";
                    else if (hasGroup("InfoSecTools_NETWORK")) adRole = "NETWORK";
                    else if (hasGroup("InfoSecTools_DESKTOP")) adRole = "DESKTOP";
                    else if (hasGroup("InfoSecTools_USER")) adRole = "USER";

                    if (user) {
                        if (user.isRoleOverridden) {
                            console.log(`[AUTH] User ${user.username} role is overridden locally by admin. Keeping role: ${user.role}`);
                        } else if (!adRole) {
                            await logAudit("LOGIN_FAILURE", `AD user ${cleanUsername} has been removed from all InfoSecTools groups. Denying login.`, user.id, clientIp);
                            return null;
                        } else if (user.role !== adRole) {
                            console.log(`[AUTH] Syncing AD user ${user.username} role from ${user.role} to ${adRole}`);
                            user = await prisma.user.update({
                                where: { id: user.id },
                                data: { role: adRole }
                            });
                        }
                    } else {
                        if (!adRole) {
                            await logAudit("LOGIN_FAILURE", `Unlisted AD user ${cleanUsername} is not in any InfoSecTools groups. Denying login.`, undefined, clientIp);
                            return null;
                        }

                        console.log(`[AUTH] JIT provisioning AD user ${cleanUsername} with role ${adRole}`);
                        user = await prisma.user.create({
                            data: {
                                username: cleanUsername,
                                role: adRole,
                                isExternal: true,
                                isRoleOverridden: false
                            }
                        });
                    }
                }

                // If we reached here, authentication was successful (either AD or Local)
                const timestamp = new Date()
                await prisma.user.update({
                    where: { id: user.id },
                    data: { lastLogin: timestamp }
                })

                // Log the successful login
                await logAudit("USER_LOGIN", "Successful login", user.id, clientIp);

                return { 
                    id: user.id, 
                    name: user.username, 
                    role: user.role,
                    sessionTimeout: user.sessionTimeout 
                }
            }
        })
    ],
    callbacks: {
        ...authConfig.callbacks,
        async jwt({ token, user }) {
            if (user) {
                token.id = user.id;
                token.role = (user as any).role;
                token.sessionTimeout = (user as any).sessionTimeout;
                token.revoked = false;
                return token;
            }
            if (token?.id) {
                try {
                    const dbUser = await prisma.user.findUnique({
                        where: { id: String(token.id) },
                        select: { id: true, role: true, sessionTimeout: true }
                    });
                    if (!dbUser) {
                        token.revoked = true;
                        token.role = "REVOKED";
                    } else {
                        token.role = dbUser.role;
                        token.sessionTimeout = dbUser.sessionTimeout;
                        token.revoked = false;
                    }
                } catch {
                    // Fail closed if DB lookup fails unexpectedly
                }
            }
            return token;
        },
        async session({ session, token }) {
            if (!token || token.revoked) {
                return { ...session, user: undefined as any };
            }
            if (session.user) {
                session.user.id = token.id as string;
                (session.user as any).role = token.role;
                (session.user as any).sessionTimeout = token.sessionTimeout;
            }
            return session;
        }
    }
})

