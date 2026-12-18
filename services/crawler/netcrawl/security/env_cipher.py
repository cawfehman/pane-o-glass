#!/usr/bin/env python3
"""
Authenticated AES-256-GCM secret encryption helper for NetCrawl .env credentials.

Format:
    enc:v1:<base64url(12-byte-nonce || ciphertext || 16-byte-tag)>

Master key lookup order:
    1. File pointed to by NETCRAWL_MASTER_KEY_FILE
    2. /etc/pane-o-glass/crawler.key (if present)
    3. SHA-256 derived from AUTH_SECRET or NEXTAUTH_SECRET

Plaintext values (not starting with "enc:v1:") pass through untouched.
"""

from __future__ import annotations

import base64
import getpass
import hashlib
import os
import stat
import sys
from pathlib import Path
from typing import Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

PREFIX = "enc:v1:"
DEFAULT_KEY_PATHS = [
    "/etc/pane-o-glass/master.key",
    "/etc/pane-o-glass/crawler.key",
]


def is_encrypted(value: Optional[str]) -> bool:
    return isinstance(value, str) and value.strip().startswith(PREFIX)


def _load_master_key(key_file_override: Optional[str] = None) -> bytes:
    candidates = []
    if key_file_override:
        candidates.append(key_file_override)
    pog_key_file = os.getenv("PANE_O_GLASS_MASTER_KEY_FILE")
    if pog_key_file:
        candidates.append(pog_key_file)
    env_key_file = os.getenv("NETCRAWL_MASTER_KEY_FILE")
    if env_key_file:
        candidates.append(env_key_file)
    candidates.extend(DEFAULT_KEY_PATHS)

    for candidate in candidates:
        p = Path(candidate)
        if p.is_file():
            raw = p.read_text(encoding="utf-8").strip()
            if raw:
                return hashlib.sha256(raw.encode("utf-8")).digest()

    fallback_secret = os.getenv("AUTH_SECRET") or os.getenv("NEXTAUTH_SECRET")
    if fallback_secret:
        return hashlib.sha256(f"netcrawl-env-v1:{fallback_secret}".encode("utf-8")).digest()

    raise RuntimeError(
        "No NetCrawl master key available. Create /etc/pane-o-glass/crawler.key "
        "(or set NETCRAWL_MASTER_KEY_FILE / AUTH_SECRET)."
    )


def encrypt_secret(plaintext: str, key_file: Optional[str] = None) -> str:
    key = _load_master_key(key_file)
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), b"netcrawl-env-v1")
    token = base64.urlsafe_b64encode(nonce + ct).decode("ascii")
    return f"{PREFIX}{token}"


def decrypt_if_encrypted(value: Optional[str], key_file: Optional[str] = None) -> str:
    if not value:
        return ""
    stripped = value.strip()
    if not stripped.startswith(PREFIX):
        return value
    token = stripped[len(PREFIX):]
    padded = token + ("=" * ((4 - len(token) % 4) % 4))
    raw = base64.urlsafe_b64decode(padded.encode("ascii"))
    nonce, ct = raw[:12], raw[12:]
    key = _load_master_key(key_file)
    return AESGCM(key).decrypt(nonce, ct, b"netcrawl-env-v1").decode("utf-8")


def _cli() -> int:
    if len(sys.argv) < 2 or sys.argv[1] not in ("init-key", "encrypt", "decrypt"):
        print(
            "Usage:\n"
            "  python3 env_cipher.py init-key [path]      # Generate chmod-600 master key\n"
            "  python3 env_cipher.py encrypt [VAR_NAME]   # Prompt twice (hidden) & print enc:v1:...\n"
            "  python3 env_cipher.py decrypt <token>      # Verify decryption\n"
        )
        return 1

    cmd = sys.argv[1]
    if cmd == "init-key":
        target = Path(sys.argv[2] if len(sys.argv) > 2 else DEFAULT_KEY_PATHS[0])
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            print(f"Key file already exists at {target} — refusing to overwrite.")
            return 1
        key_b64 = base64.urlsafe_b64encode(os.urandom(32)).decode("ascii")
        target.write_text(key_b64 + "\n", encoding="utf-8")
        try:
            os.chmod(target, stat.S_IRUSR | stat.S_IWUSR)
        except Exception:
            pass
        print(f"Generated 256-bit master key at {target} (chmod 600).")
        return 0

    if cmd == "encrypt":
        var_name = sys.argv[2].strip() if len(sys.argv) > 2 else None
        prompt_label = f"Enter value for {var_name} (hidden): " if var_name else "Enter value to encrypt (hidden): "
        secret = getpass.getpass(prompt_label)
        if not secret:
            print("Aborted: empty input.")
            return 1
        confirm = getpass.getpass("Confirm value (hidden): ")
        if secret != confirm:
            print("Aborted: entries did not match — nothing generated.")
            return 1
        token = encrypt_secret(secret)
        print("\nVerified match. Paste this into /opt/linux-dash/.env:")
        if var_name:
            print(f'{var_name}="{token}"')
        else:
            print(token)
        return 0

    if cmd == "decrypt":
        if len(sys.argv) < 3:
            print("Provide an enc:v1:... token to decrypt.")
            return 1
        print(decrypt_if_encrypted(sys.argv[2]))
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(_cli())
