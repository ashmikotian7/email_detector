import email
import html
import imaplib
import re
import time
from datetime import timezone
from email.header import decode_header
from email.utils import parseaddr, parsedate_to_datetime

IMAP_PROVIDERS = {
    "gmail": ("imap.gmail.com", 993),
    "outlook": ("outlook.office365.com", 993),
    "yahoo": ("imap.mail.yahoo.com", 993),
}


def _decode_mime_text(raw_value: str) -> str:
    """Decode RFC 2047 MIME-encoded header text (e.g., Subject or Sender)."""
    if not raw_value:
        return ""
    parts = decode_header(raw_value)
    decoded = []
    for chunk, charset in parts:
        if isinstance(chunk, bytes):
            encoding = charset or "utf-8"
            try:
                decoded.append(chunk.decode(encoding, errors="replace"))
            except LookupError:
                decoded.append(chunk.decode("utf-8", errors="replace"))
        else:
            decoded.append(str(chunk))
    return "".join(decoded).strip()


def _strip_html(raw_html: str) -> str:
    """Extract readable plain text from HTML-only emails."""
    text = re.sub(r"(?is)<(script|style).*?>.*?</\1>", " ", raw_html)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def _extract_body(msg: email.message.Message) -> str:
    """Prefer plain-text part; fall back to stripped HTML body."""
    plain_parts = []
    html_parts = []

    if msg.is_multipart():
        for part in msg.walk():
            content_type = part.get_content_type()
            disposition = str(part.get("Content-Disposition", "")).lower()
            if "attachment" in disposition:
                continue

            payload = part.get_payload(decode=True)
            if payload is None:
                continue

            charset = part.get_content_charset() or "utf-8"
            try:
                decoded = payload.decode(charset, errors="replace")
            except LookupError:
                decoded = payload.decode("utf-8", errors="replace")

            if content_type == "text/plain":
                plain_parts.append(decoded)
            elif content_type == "text/html":
                html_parts.append(decoded)
    else:
        payload = msg.get_payload(decode=True)
        if payload is not None:
            charset = msg.get_content_charset() or "utf-8"
            try:
                decoded = payload.decode(charset, errors="replace")
            except LookupError:
                decoded = payload.decode("utf-8", errors="replace")

            if msg.get_content_type() == "text/html":
                html_parts.append(decoded)
            else:
                plain_parts.append(decoded)

    if plain_parts:
        return re.sub(r"\s+", " ", "\n".join(plain_parts)).strip()
    if html_parts:
        return _strip_html("\n".join(html_parts))
    return ""


def _parse_mail_timestamp(raw_date: str) -> str:
    """Convert email Date header to sortable local YYYY-MM-DD HH:MM:SS string."""
    if raw_date:
        try:
            dt = parsedate_to_datetime(raw_date)
            if dt.tzinfo is not None:
                dt = dt.astimezone()
            return dt.strftime("%Y-%m-%d %H:%M:%S")
        except Exception:
            pass
    return time.strftime("%Y-%m-%d %H:%M:%S")


def resolve_imap_server(provider: str, custom_host: str = "", custom_port: int = 993):
    """Resolve IMAP host and SSL port from a known provider or custom host."""
    key = (provider or "gmail").strip().lower()
    if key in IMAP_PROVIDERS:
        return IMAP_PROVIDERS[key]
    host = (custom_host or "").strip()
    if not host:
        raise ValueError("Please provide an IMAP host for custom provider.")
    return host, int(custom_port or 993)


def _extract_uid_from_meta(meta_bytes: bytes) -> str:
    match = re.search(rb"UID\s+(\d+)", meta_bytes or b"")
    return match.group(1).decode("ascii", errors="ignore") if match else ""


def fetch_imap_emails(
    email_address: str,
    app_password: str,
    provider: str = "gmail",
    custom_host: str = "",
    custom_port: int = 993,
    folder: str = "INBOX",
    limit=10,
    known_uids: set[str] | None = None,
) -> list[dict]:
    """
    Connect over SSL to an IMAP server using Python's built-in imaplib,
    fetch the latest `limit` emails (or all emails when limit is 'all' or <= 0)
    without marking them read (BODY.PEEK), and return normalized metadata.
    Uses header pre-filtering against `known_uids` and batched UID fetches
    so large mailboxes sync orders of magnitude faster.
    """
    host, port = resolve_imap_server(provider, custom_host, custom_port)
    fetch_all = str(limit).strip().lower() == "all" or (
        isinstance(limit, (int, float)) and int(limit) <= 0
    )
    safe_limit = None if fetch_all else max(1, int(limit or 10))
    provider_key = (provider or "gmail").strip().lower()
    # Google/Yahoo/Microsoft display 16-char App Passwords in 4-char space-separated groups
    clean_password = "".join(app_password.split()) if provider_key in IMAP_PROVIDERS else app_password.strip()
    norm_email = email_address.strip().lower()

    client = None
    try:
        client = imaplib.IMAP4_SSL(host, port, timeout=30)
        client.login(email_address.strip(), clean_password)

        status, _ = client.select(folder, readonly=True)
        if status != "OK":
            raise ValueError(f"Could not open mailbox folder '{folder}'.")

        status, search_data = client.uid("search", None, "ALL")
        if status != "OK" or not search_data or not search_data[0]:
            return []

        uids = search_data[0].split()
        # Process oldest -> newest so DB insertion order matches chronology
        latest_uids = uids if safe_limit is None else uids[-safe_limit:]

        # Fast header pre-check: skip emails already saved in SQLite without downloading bodies
        uids_to_fetch = latest_uids
        if known_uids and len(latest_uids) > 10:
            filtered = []
            header_batch_size = 200
            for i in range(0, len(latest_uids), header_batch_size):
                batch = latest_uids[i : i + header_batch_size]
                uid_list = b",".join(batch)
                status, hdr_data = client.uid(
                    "fetch", uid_list, "(UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"
                )
                if status != "OK" or not hdr_data:
                    filtered.extend(batch)
                    continue

                seen_in_batch = set()
                for item in hdr_data:
                    if not (isinstance(item, tuple) and len(item) >= 2):
                        continue
                    uid_str = _extract_uid_from_meta(item[0])
                    if not uid_str:
                        continue
                    seen_in_batch.add(uid_str.encode("ascii"))
                    hdr_msg = email.message_from_bytes(item[1])
                    msg_id = (hdr_msg.get("Message-ID") or "").strip()
                    ext_uid = f"{host}:{norm_email}:{msg_id or uid_str}"
                    if ext_uid not in known_uids:
                        filtered.append(uid_str.encode("ascii"))

                # Preserve any UID whose header wasn't parsed cleanly
                for b_uid in batch:
                    if b_uid not in seen_in_batch and b_uid not in filtered:
                        filtered.append(b_uid)
            uids_to_fetch = filtered

        fetched = []
        body_batch_size = 50
        for i in range(0, len(uids_to_fetch), body_batch_size):
            batch = uids_to_fetch[i : i + body_batch_size]
            uid_list = b",".join(batch)
            status, msg_data = client.uid("fetch", uid_list, "(UID BODY.PEEK[])")
            if status != "OK" or not msg_data:
                continue

            for item in msg_data:
                if not (isinstance(item, tuple) and len(item) >= 2):
                    continue
                raw_bytes = item[1]
                if not raw_bytes:
                    continue
                uid_str = _extract_uid_from_meta(item[0])

                parsed = email.message_from_bytes(raw_bytes)
                sender_raw = _decode_mime_text(parsed.get("From", ""))
                _, sender_addr = parseaddr(sender_raw)
                sender = sender_addr or sender_raw or "unknown@sender.com"
                subject = _decode_mime_text(parsed.get("Subject", "")) or "(No Subject)"
                body = _extract_body(parsed) or subject
                mail_date = _parse_mail_timestamp(parsed.get("Date", ""))
                message_id = (parsed.get("Message-ID") or "").strip()
                external_uid = f"{host}:{norm_email}:{message_id or uid_str}"

                fetched.append({
                    "external_uid": external_uid,
                    "sender": sender,
                    "subject": subject,
                    "body": body[:5000],
                    "mail_date": mail_date,
                })

        # Keep chronological order (oldest -> newest) before DB insertion
        fetched.sort(key=lambda m: m["mail_date"])
        return fetched
    except imaplib.IMAP4.error as exc:
        raw_err = exc.args[0] if exc.args else str(exc)
        if isinstance(raw_err, bytes):
            raw_err = raw_err.decode("utf-8", errors="replace")
        raise ValueError(
            f"IMAP error ({raw_err}). Check that your email matches the account that generated "
            "the 16-char App Password and that IMAP access is enabled in your mailbox settings."
        ) from exc
    except OSError as exc:
        raise ValueError(f"Could not connect to IMAP server {host}:{port} ({exc}).") from exc
    finally:
        if client is not None:
            try:
                client.logout()
            except Exception:
                pass
