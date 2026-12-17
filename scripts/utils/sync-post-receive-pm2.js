const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function main() {
    // Only run on Linux (production server)
    if (process.platform !== 'linux') {
        return;
    }

    console.log('[Deploy Post-Build] Checking production PM2 services and git hooks...');

    // 0. Automatically sync any Guardian Watchlist or Blacklist IPs from .env into PostgreSQL
    try {
        console.log("[Deploy Post-Build] Syncing Guardian IPs from .env into database...");
        const syncScript = path.resolve(__dirname, "../../dist-scripts/utils/sync-env-guardian.js");
        if (fs.existsSync(syncScript)) {
            execSync(`node "${syncScript}"`, { stdio: "inherit" });
        } else {
            const localScript = path.resolve(process.cwd(), "dist-scripts/utils/sync-env-guardian.js");
            if (fs.existsSync(localScript)) {
                execSync(`node "${localScript}"`, { stdio: "inherit" });
            }
        }
    } catch (e) {
        console.warn("[Deploy Post-Build] Warning syncing Guardian IPs from .env:", e.message);
    }

    // 1. Ensure PM2 restarts citrix-guardian immediately
    try {
        console.log('[Deploy Post-Build] Ensuring citrix-guardian is active in PM2...');
        try {
            execSync('pm2 restart citrix-guardian --silent', { stdio: 'ignore' });
            console.log('[Deploy Post-Build] Successfully restarted citrix-guardian in PM2.');
        } catch {
            console.log('[Deploy Post-Build] Starting citrix-guardian for the first time in PM2...');
            execSync('pm2 start dist-scripts/cron/citrix-guardian.js --name citrix-guardian --silent', { stdio: 'ignore' });
            execSync('pm2 save --silent', { stdio: 'ignore' });
            console.log('[Deploy Post-Build] Started and saved citrix-guardian in PM2.');
        }
    } catch (e) {
        console.warn('[Deploy Post-Build] Warning reloading PM2:', e.message);
    }

    // 1b. Ensure PM2 restarts anyconnect-prewarm immediately
    try {
        console.log('[Deploy Post-Build] Ensuring anyconnect-prewarm is active in PM2...');
        try {
            execSync('pm2 restart anyconnect-prewarm --silent', { stdio: 'ignore' });
            console.log('[Deploy Post-Build] Successfully restarted anyconnect-prewarm in PM2.');
        } catch {
            console.log('[Deploy Post-Build] Starting anyconnect-prewarm for the first time in PM2...');
            execSync('pm2 start dist-scripts/cron/prewarm-anyconnect.js --name anyconnect-prewarm --silent -- --daemon', { stdio: 'ignore' });
            execSync('pm2 save --silent', { stdio: 'ignore' });
            console.log('[Deploy Post-Build] Started and saved anyconnect-prewarm in PM2.');
        }
    } catch (e) {
        console.warn('[Deploy Post-Build] Warning reloading anyconnect-prewarm:', e.message);
    }

    // 2. Automatically update post-receive hook so Step [4/4] always reloads citrix-guardian and anyconnect-prewarm on every future deploy
    const potentialHookPaths = Array.from(new Set([
        '/home/rivera/git-server/linux-dash.git/hooks/post-receive',
        '/home/rivera/git-server/pane-o-glass.git/hooks/post-receive',
        path.resolve(process.env.HOME || '/home/rivera', 'git-server/linux-dash.git/hooks/post-receive'),
        path.resolve(process.env.HOME || '/home/rivera', 'git-server/pane-o-glass.git/hooks/post-receive')
    ]));

    for (const hookPath of potentialHookPaths) {
        try {
            if (fs.existsSync(hookPath)) {
                let hookContent = fs.readFileSync(hookPath, 'utf8');
                let modified = false;

                // Ensure npm install runs before npm run build so dependency upgrades always match .next output
                if (hookContent.includes('npm run build') && !hookContent.includes('npm install') && !hookContent.includes('npm ci')) {
                    hookContent = hookContent.replace(/npm run build/, 'npm install --no-audit --no-fund && npm run build');
                    modified = true;
                }

                // Match both "pm2 reload ..." and "pm2 restart ..."
                const pm2Regex = /pm2\s+(reload|restart)\s+([^\n]+)/g;

                if (pm2Regex.test(hookContent)) {
                    hookContent = hookContent.replace(pm2Regex, (match, action, procs) => {
                        let trimmed = procs.trim();
                        if (!trimmed.includes('citrix-guardian')) trimmed += ' citrix-guardian';
                        if (!trimmed.includes('anyconnect-prewarm')) trimmed += ' anyconnect-prewarm';
                        return `pm2 ${action} ${trimmed}`;
                    });
                    modified = true;
                } else {
                    if (!hookContent.includes('citrix-guardian')) {
                        hookContent += '\npm2 restart citrix-guardian || pm2 start dist-scripts/cron/citrix-guardian.js --name citrix-guardian\n';
                        modified = true;
                    }
                    if (!hookContent.includes('anyconnect-prewarm')) {
                        hookContent += '\npm2 restart anyconnect-prewarm || pm2 start dist-scripts/cron/prewarm-anyconnect.js --name anyconnect-prewarm -- --daemon\n';
                        modified = true;
                    }
                }

                if (modified) {
                    fs.writeFileSync(hookPath, hookContent, 'utf8');
                    fs.chmodSync(hookPath, '755');
                    console.log(`[Deploy Post-Build] Updated ${hookPath} to automatically reload daemons on every deploy!`);
                } else {
                    console.log(`[Deploy Post-Build] Hook ${hookPath} already contains daemon reload commands.`);
                }
            }
        } catch (err) {
            console.warn(`[Deploy Post-Build] Note: Could not update ${hookPath}:`, err.message);
        }
    }
}

main();
