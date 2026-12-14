import base64
import hashlib
import hmac
import json
import os
import sqlite3
import time
from functools import wraps
from flask import g, jsonify, request
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("DB_PATH", os.path.join(BASE_DIR, "spam_detector.db"))
JWT_SECRET = os.environ.get("JWT_SECRET", "mailguard-dev-secret-change-in-prod")
JWT_EXPIRY_SECONDS = 60 * 60 * 12  # 12 hours


def get_db():
    """Open a SQLite connection with dict-like Row access."""
    db_dir = os.path.dirname(os.path.abspath(DB_PATH))
    if db_dir and not os.path.exists(db_dir):
        os.makedirs(db_dir, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    """Create tables and seed default demo Admin & User accounts."""
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user',
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS emails (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                sender TEXT NOT NULL,
                subject TEXT NOT NULL,
                body TEXT NOT NULL,
                prediction TEXT NOT NULL,
                is_spam INTEGER NOT NULL,
                confidence REAL NOT NULL,
                spam_probability REAL NOT NULL,
                ham_probability REAL NOT NULL,
                cleaned_text TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'manual',
                external_uid TEXT,
                mail_date TEXT,
                user_corrected INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users (id)
            )
            """
        )

        # Safe migration for existing databases created before IMAP sync / feedback
        existing_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info(emails)").fetchall()
        }
        if "source" not in existing_cols:
            conn.execute("ALTER TABLE emails ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'")
        if "external_uid" not in existing_cols:
            conn.execute("ALTER TABLE emails ADD COLUMN external_uid TEXT")
        if "mail_date" not in existing_cols:
            conn.execute("ALTER TABLE emails ADD COLUMN mail_date TEXT")
        if "user_corrected" not in existing_cols:
            conn.execute("ALTER TABLE emails ADD COLUMN user_corrected INTEGER NOT NULL DEFAULT 0")

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS email_feedback (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                email_id INTEGER,
                sender TEXT NOT NULL,
                subject TEXT NOT NULL,
                body TEXT NOT NULL,
                cleaned_text TEXT NOT NULL,
                true_label INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(user_id, email_id),
                FOREIGN KEY (user_id) REFERENCES users (id)
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS imap_configs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER UNIQUE NOT NULL,
                provider TEXT NOT NULL,
                mail_email TEXT NOT NULL,
                encrypted_password TEXT NOT NULL,
                imap_host TEXT NOT NULL DEFAULT '',
                imap_port INTEGER NOT NULL DEFAULT 993,
                fetch_limit INTEGER NOT NULL DEFAULT 10,
                last_synced_at TEXT,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users (id)
            )
            """
        )

        # Seed default accounts if missing so interviews/demos work immediately
        now = time.strftime("%Y-%m-%d %H:%M:%S")
        demo_accounts = [
            ("Admin User", "admin@mailguard.com", "admin123", "admin"),
            ("Demo User", "user@mailguard.com", "user123", "user"),
        ]
        for name, email, raw_pw, role in demo_accounts:
            existing = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
            if not existing:
                conn.execute(
                    "INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
                    (name, email, generate_password_hash(raw_pw), role, now),
                )
        conn.commit()


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_jwt(user: dict) -> str:
    """Create a standard HS256 JWT token."""
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode("utf-8"))
    payload_data = {
        "sub": user["id"],
        "name": user["name"],
        "email": user["email"],
        "role": user["role"],
        "iat": int(time.time()),
        "exp": int(time.time()) + JWT_EXPIRY_SECONDS,
    }
    payload = _b64url_encode(json.dumps(payload_data).encode("utf-8"))
    signing_input = f"{header}.{payload}".encode("ascii")
    signature = _b64url_encode(hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{signature}"


def decode_jwt(token: str) -> dict:
    """Verify JWT signature and expiration, returning payload or raising ValueError."""
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("Invalid token format")

    header_b64, payload_b64, sig_b64 = parts
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = _b64url_encode(hmac.new(JWT_SECRET.encode("utf-8"), signing_input, hashlib.sha256).digest())

    if not hmac.compare_digest(sig_b64, expected_sig):
        raise ValueError("Invalid token signature")

    payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    if payload.get("exp", 0) < int(time.time()):
        raise ValueError("Token has expired")
    return payload


def verify_user_credentials(email: str, password: str):
    """Look up user by email and verify password hash."""
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, name, email, password_hash, role, created_at FROM users WHERE email = ?",
            (email.strip().lower(),),
        ).fetchone()
    if not row or not check_password_hash(row["password_hash"], password):
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "role": row["role"],
        "created_at": row["created_at"],
    }


def register_user(name: str, email: str, password: str):
    """Create a standard 'user' account (role cannot be self-elevated)."""
    clean_email = email.strip().lower()
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    with get_db() as conn:
        existing = conn.execute("SELECT id FROM users WHERE email = ?", (clean_email,)).fetchone()
        if existing:
            return None
        cursor = conn.execute(
            "INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'user', ?)",
            (name.strip(), clean_email, generate_password_hash(password), now),
        )
        conn.commit()
        user_id = cursor.lastrowid
    return {
        "id": user_id,
        "name": name.strip(),
        "email": clean_email,
        "role": "user",
        "created_at": now,
    }


def token_required(fn):
    """Authentication middleware: ensures request carries a valid Bearer JWT."""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        auth_header = request.headers.get("Authorization", "")
        if not auth_header.startswith("Bearer "):
            return jsonify({"error": "Authentication required. Missing Bearer token."}), 401

        token = auth_header.split(" ", 1)[1].strip()
        try:
            payload = decode_jwt(token)
        except ValueError as exc:
            return jsonify({"error": f"Authentication failed: {exc}"}), 401

        g.current_user = payload
        return fn(*args, **kwargs)

    return wrapper


# ------------------------------------------------------------------
# Encrypted IMAP Credential Persistence (Stdlib Authenticated XOR)
# ------------------------------------------------------------------
def _derive_keystream(nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hashlib.sha256(
            JWT_SECRET.encode("utf-8") + nonce + counter.to_bytes(4, "big")
        ).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_secret(plaintext: str) -> str:
    nonce = os.urandom(16)
    data = plaintext.encode("utf-8")
    stream = _derive_keystream(nonce, len(data))
    cipher = bytes(a ^ b for a, b in zip(data, stream))
    tag = hmac.new(JWT_SECRET.encode("utf-8"), nonce + cipher, hashlib.sha256).digest()
    return f"{_b64url_encode(nonce)}.{_b64url_encode(cipher)}.{_b64url_encode(tag)}"


def decrypt_secret(token: str) -> str:
    parts = (token or "").split(".")
    if len(parts) != 3:
        raise ValueError("Corrupted stored credential.")
    nonce = _b64url_decode(parts[0])
    cipher = _b64url_decode(parts[1])
    tag = _b64url_decode(parts[2])
    expected = hmac.new(JWT_SECRET.encode("utf-8"), nonce + cipher, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        raise ValueError("Stored credential failed integrity check.")
    stream = _derive_keystream(nonce, len(cipher))
    return bytes(a ^ b for a, b in zip(cipher, stream)).decode("utf-8")


def _normalize_fetch_limit(fetch_limit) -> int:
    """Store 0 for 'all', otherwise positive integer count."""
    if str(fetch_limit).strip().lower() == "all":
        return 0
    try:
        val = int(fetch_limit)
        return 0 if val <= 0 else val
    except (TypeError, ValueError):
        return 10


def save_imap_config(
    user_id: int,
    provider: str,
    mail_email: str,
    app_password: str,
    imap_host: str = "",
    imap_port: int = 993,
    fetch_limit=10,
):
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    encrypted_pw = encrypt_secret(app_password)
    stored_limit = _normalize_fetch_limit(fetch_limit)
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO imap_configs (
                user_id, provider, mail_email, encrypted_password,
                imap_host, imap_port, fetch_limit, last_synced_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                provider = excluded.provider,
                mail_email = excluded.mail_email,
                encrypted_password = excluded.encrypted_password,
                imap_host = excluded.imap_host,
                imap_port = excluded.imap_port,
                fetch_limit = excluded.fetch_limit,
                last_synced_at = excluded.last_synced_at,
                updated_at = excluded.updated_at
            """,
            (
                user_id,
                provider,
                mail_email.strip(),
                encrypted_pw,
                imap_host.strip(),
                int(imap_port or 993),
                stored_limit,
                now,
                now,
            ),
        )
        conn.commit()


def update_imap_last_synced(user_id: int, fetch_limit=None):
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    with get_db() as conn:
        if fetch_limit is not None:
            stored_limit = _normalize_fetch_limit(fetch_limit)
            conn.execute(
                "UPDATE imap_configs SET fetch_limit = ?, last_synced_at = ?, updated_at = ? WHERE user_id = ?",
                (stored_limit, now, now, user_id),
            )
        else:
            conn.execute(
                "UPDATE imap_configs SET last_synced_at = ?, updated_at = ? WHERE user_id = ?",
                (now, now, user_id),
            )
        conn.commit()


def get_imap_config(user_id: int, include_password: bool = False):
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM imap_configs WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    if not row:
        return None
    config = {
        "provider": row["provider"],
        "email": row["mail_email"],
        "imap_host": row["imap_host"],
        "imap_port": row["imap_port"],
        "limit": row["fetch_limit"],
        "last_synced_at": row["last_synced_at"],
        "updated_at": row["updated_at"],
    }
    if include_password:
        config["app_password"] = decrypt_secret(row["encrypted_password"])
    return config


def delete_imap_config(user_id: int):
    with get_db() as conn:
        conn.execute("DELETE FROM imap_configs WHERE user_id = ?", (user_id,))
        conn.commit()


def save_email_feedback(
    user_id: int,
    email_id: int,
    sender: str,
    subject: str,
    body: str,
    cleaned_text: str,
    true_label: int,
):
    """Persist or update a user's spam/ham correction for adaptive learning."""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO email_feedback (
                user_id, email_id, sender, subject, body, cleaned_text, true_label, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, email_id) DO UPDATE SET
                sender = excluded.sender,
                subject = excluded.subject,
                body = excluded.body,
                cleaned_text = excluded.cleaned_text,
                true_label = excluded.true_label,
                created_at = excluded.created_at
            """,
            (user_id, email_id, sender, subject, body, cleaned_text, int(true_label), now),
        )
        conn.commit()


def get_user_feedback(user_id: int) -> list[dict]:
    """Fetch all saved feedback examples for a user."""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT email_id, sender, subject, body, cleaned_text, true_label, created_at
            FROM email_feedback
            WHERE user_id = ?
            ORDER BY id ASC
            """,
            (user_id,),
        ).fetchall()
    return [dict(row) for row in rows]
