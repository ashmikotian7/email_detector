import json
import os
import time
from flask import Flask, g, jsonify, request, send_from_directory
from auth import (
    create_jwt,
    create_password_reset,
    delete_imap_config,
    get_db,
    get_imap_config,
    get_user_feedback,
    init_db,
    register_user,
    reset_user_password,
    save_email_feedback,
    save_imap_config,
    send_password_reset_email,
    token_required,
    update_imap_last_synced,
    verify_password_reset,
    verify_user_credentials,
)
from imap_sync import fetch_imap_emails
from predict import build_feedback_model, get_pipeline, predict_email

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIST_DIR = os.path.join(BASE_DIR, "frontend", "dist")

app = Flask(__name__, static_folder=FRONTEND_DIST_DIR, static_url_path="")

# Initialize SQLite DB (users + incoming emails) and load saved ML Pipeline
init_db()
pipeline = get_pipeline()
_feedback_models = {}


def _get_feedback_model(user_id: int, refresh: bool = False):
    """Return cached per-user adaptive feedback model, rebuilding from SQLite if needed."""
    if refresh or user_id not in _feedback_models:
        _feedback_models[user_id] = build_feedback_model(get_user_feedback(user_id))
    return _feedback_models[user_id]


def _reclassify_user_emails(user_id: int, feedback_model) -> dict:
    """Re-score all user emails that have not been manually corrected."""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, sender, subject, body FROM emails WHERE user_id = ? AND user_corrected = 0",
            (user_id,),
        ).fetchall()

        spam_count = 0
        ham_count = 0
        for row in rows:
            full_text = f"{row['subject']} {row['body']}".strip()
            result = predict_email(
                full_text,
                pipeline,
                sender=row["sender"],
                subject=row["subject"],
                feedback_model=feedback_model,
            )
            conn.execute(
                """
                UPDATE emails
                SET prediction = ?, is_spam = ?, confidence = ?,
                    spam_probability = ?, ham_probability = ?, cleaned_text = ?
                WHERE id = ?
                """,
                (
                    result["prediction"],
                    1 if result["is_spam"] else 0,
                    result["confidence"],
                    result["spam_probability"],
                    result["ham_probability"],
                    result["cleaned_text"],
                    row["id"],
                ),
            )
            if result["is_spam"]:
                spam_count += 1
            else:
                ham_count += 1
        conn.commit()

    return {
        "reclassified_count": len(rows),
        "spam_count": spam_count,
        "ham_count": ham_count,
    }


@app.after_request
def add_cors_headers(response):
    """Allow React frontend (Vite dev server) to call Flask API."""
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    return response


@app.before_request
def handle_preflight():
    """Handle CORS preflight requests without shadowing unmatched /api/* routes with 405."""
    if request.method == "OPTIONS" and request.path.startswith("/api/"):
        return ("", 204)


# ------------------------------------------------------------------
# Health & Pipeline Info
# ------------------------------------------------------------------
@app.route("/api/health", methods=["GET"])
def health_check():
    metrics_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "model_metrics.json")
    metrics = None
    if os.path.exists(metrics_path):
        try:
            with open(metrics_path, "r", encoding="utf-8") as f:
                metrics = json.load(f)
        except Exception:
            metrics = None

    return jsonify({
        "status": "online",
        "service": "Email Spam Detection API",
        "pipeline": "Regex + NLTK -> TF-IDF -> Ensemble (Logistic Regression + Multinomial NB)",
        "metrics": metrics,
    }), 200


# ------------------------------------------------------------------
# Authentication Routes (Register / Login / Profile)
# ------------------------------------------------------------------
@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    email = str(data.get("email", "")).strip()
    password = str(data.get("password", ""))

    if not name or not email or len(password) < 4:
        return jsonify({"error": "Name, valid email, and password (min 4 chars) are required."}), 400

    user = register_user(name, email, password)
    if not user:
        return jsonify({"error": "An account with this email already exists."}), 409

    token = create_jwt(user)
    return jsonify({"token": token, "user": user}), 201


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip()
    password = str(data.get("password", ""))

    if not email or not password:
        return jsonify({"error": "Email and password are required."}), 400

    user = verify_user_credentials(email, password)
    if not user:
        return jsonify({"error": "Invalid email or password."}), 401

    token = create_jwt(user)
    return jsonify({"token": token, "user": user}), 200


@app.route("/api/auth/me", methods=["GET"])
@token_required
def auth_me():
    return jsonify({"user": g.current_user}), 200


@app.route("/api/auth/forgot-password", methods=["POST"])
def auth_forgot_password():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()

    if not email or "@" not in email:
        return jsonify({"error": "A valid email address is required."}), 400

    reset_data = create_password_reset(email)
    if not reset_data:
        return jsonify({
            "message": "If an account with that email exists, a password reset code has been sent.",
        }), 200

    try:
        delivery_info = send_password_reset_email(
            to_email=reset_data["email"],
            name=reset_data["name"],
            reset_code=reset_data["reset_code"],
            reset_token=reset_data["reset_token"],
        )
    except Exception as exc:
        return jsonify({"error": f"Failed to send reset email: {exc}"}), 502

    response = {
        "message": "If an account with that email exists, a password reset code has been sent.",
        "delivery": delivery_info["delivery"],
        "expires_in_seconds": reset_data["expires_in_seconds"],
    }
    if not delivery_info["sent"]:
        response["reset_code"] = reset_data["reset_code"]
        response["reset_token"] = reset_data["reset_token"]

    return jsonify(response), 200


@app.route("/api/auth/verify-reset-token", methods=["POST"])
def auth_verify_reset_token():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip()
    code = str(data.get("code", data.get("reset_code", ""))).strip()
    token = str(data.get("token", data.get("reset_token", ""))).strip()

    valid, error = verify_password_reset(email=email, code=code, token=token)
    if not valid:
        return jsonify({"valid": False, "error": error}), 400

    return jsonify({"valid": True}), 200


@app.route("/api/auth/reset-password", methods=["POST"])
def auth_reset_password():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip()
    code = str(data.get("code", data.get("reset_code", ""))).strip()
    token = str(data.get("token", data.get("reset_token", ""))).strip()
    new_password = str(data.get("new_password", data.get("password", "")))

    if len(new_password) < 4:
        return jsonify({"error": "New password must be at least 4 characters."}), 400

    success, error = reset_user_password(
        new_password=new_password,
        email=email,
        code=code,
        token=token,
    )
    if not success:
        return jsonify({"error": error}), 400

    return jsonify({"message": "Password has been reset successfully. You can now log in."}), 200


# ------------------------------------------------------------------
# Incoming Mail Classification & Inbox Routes (Authenticated Users)
# ------------------------------------------------------------------
@app.route("/api/emails/incoming", methods=["POST"])
@token_required
def receive_and_classify_email():
    """
    Runs incoming email (subject + body) through the ML pipeline,
    saves the verdict to the user's inbox, and clearly states SPAM or HAM.
    """
    data = request.get_json(silent=True) or {}
    sender = str(data.get("sender", "unknown@sender.com")).strip() or "unknown@sender.com"
    subject = str(data.get("subject", "(No Subject)")).strip() or "(No Subject)"
    body = str(data.get("body", data.get("email", ""))).strip()

    if not body:
        return jsonify({"error": "Email body cannot be empty."}), 400

    # Combine subject + body so the ML pipeline evaluates full mail content
    user_id = g.current_user["sub"]
    full_text = f"{subject} {body}".strip()
    result = predict_email(
        full_text,
        pipeline,
        sender=sender,
        subject=subject,
        feedback_model=_get_feedback_model(user_id),
    )

    verdict_message = (
        "This incoming mail is SPAM"
        if result["is_spam"]
        else "This incoming mail is HAM (Legitimate Mail)"
    )
    now = time.strftime("%Y-%m-%d %H:%M:%S")

    with get_db() as conn:
        cursor = conn.execute(
            """
            INSERT INTO emails (
                user_id, sender, subject, body, prediction, is_spam,
                confidence, spam_probability, ham_probability, cleaned_text,
                mail_date, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                sender,
                subject,
                body,
                result["prediction"],
                1 if result["is_spam"] else 0,
                result["confidence"],
                result["spam_probability"],
                result["ham_probability"],
                result["cleaned_text"],
                now,
                now,
            ),
        )
        conn.commit()
        email_id = cursor.lastrowid

    return jsonify({
        "id": email_id,
        "sender": sender,
        "subject": subject,
        "body": body,
        "source": "manual",
        "mail_date": now,
        "verdict_message": verdict_message,
        "created_at": now,
        **result,
    }), 201


@app.route("/api/emails/imap-config", methods=["GET", "DELETE"])
@token_required
def manage_saved_imap_config():
    """Get or clear the user's saved IMAP connection without deleting inbox emails."""
    user_id = g.current_user["sub"]
    if request.method == "DELETE":
        delete_imap_config(user_id)
        return jsonify({"disconnected": True}), 200

    cfg = get_imap_config(user_id, include_password=False)
    return jsonify({
        "configured": cfg is not None,
        "config": cfg,
    }), 200


@app.route("/api/emails/sync-imap", methods=["POST"])
@token_required
def sync_imap_inbox():
    """
    Connects to the user's real email inbox via IMAP (SSL + App Password).
    If credentials are supplied, verifies & permanently saves them (encrypted)
    for future logins and live auto-sync. If omitted, reuses saved credentials.
    """
    user_id = g.current_user["sub"]
    data = request.get_json(silent=True) or {}
    raw_password = str(data.get("app_password", ""))
    use_saved = bool(data.get("use_saved")) or not raw_password

    if use_saved:
        saved = get_imap_config(user_id, include_password=True)
        if not saved:
            return jsonify({
                "error": "No saved IMAP credentials found. Enter your email and App Password once to connect."
            }), 400
        mail_email = saved["email"]
        app_password = saved["app_password"]
        provider = saved["provider"]
        custom_host = saved["imap_host"]
        custom_port = saved["imap_port"]
        limit = data.get("limit", saved["limit"])
    else:
        mail_email = str(data.get("email", "")).strip()
        app_password = raw_password
        provider = str(data.get("provider", "gmail")).strip().lower()
        custom_host = str(data.get("imap_host", "")).strip()
        custom_port = data.get("imap_port", 993)
        limit = data.get("limit", 10)

        if not mail_email or not app_password:
            return jsonify({"error": "Email address and App Password are required."}), 400

    with get_db() as conn:
        known_uids = {
            row["external_uid"]
            for row in conn.execute(
                "SELECT external_uid FROM emails WHERE user_id = ? AND external_uid IS NOT NULL",
                (user_id,),
            ).fetchall()
        }

    try:
        raw_emails = fetch_imap_emails(
            email_address=mail_email,
            app_password=app_password,
            provider=provider,
            custom_host=custom_host,
            custom_port=custom_port,
            limit=limit,
            known_uids=known_uids,
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    # Persist credentials on first successful sync, or update last_synced_at & limit
    if not use_saved:
        save_imap_config(
            user_id=user_id,
            provider=provider,
            mail_email=mail_email,
            app_password=app_password,
            imap_host=custom_host,
            imap_port=custom_port,
            fetch_limit=limit,
        )
    else:
        update_imap_last_synced(user_id, fetch_limit=data.get("limit"))

    now = time.strftime("%Y-%m-%d %H:%M:%S")
    newly_classified = []
    skipped_duplicates = 0
    spam_count = 0
    ham_count = 0

    feedback_model = _get_feedback_model(user_id)
    with get_db() as conn:
        for item in raw_emails:
            mail_date = item.get("mail_date") or now
            existing = conn.execute(
                "SELECT id, mail_date FROM emails WHERE user_id = ? AND external_uid = ?",
                (user_id, item["external_uid"]),
            ).fetchone()
            if existing:
                if existing["mail_date"] != mail_date:
                    conn.execute(
                        "UPDATE emails SET mail_date = ? WHERE id = ?",
                        (mail_date, existing["id"]),
                    )
                skipped_duplicates += 1
                continue

            full_text = f"{item['subject']} {item['body']}".strip()
            result = predict_email(
                full_text,
                pipeline,
                sender=item["sender"],
                subject=item["subject"],
                feedback_model=feedback_model,
            )
            verdict_message = (
                "This incoming mail is SPAM"
                if result["is_spam"]
                else "This incoming mail is HAM (Legitimate Mail)"
            )

            cursor = conn.execute(
                """
                INSERT INTO emails (
                    user_id, sender, subject, body, prediction, is_spam,
                    confidence, spam_probability, ham_probability, cleaned_text,
                    source, external_uid, mail_date, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'imap', ?, ?, ?)
                """,
                (
                    user_id,
                    item["sender"],
                    item["subject"],
                    item["body"],
                    result["prediction"],
                    1 if result["is_spam"] else 0,
                    result["confidence"],
                    result["spam_probability"],
                    result["ham_probability"],
                    result["cleaned_text"],
                    item["external_uid"],
                    mail_date,
                    now,
                ),
            )
            email_id = cursor.lastrowid
            if result["is_spam"]:
                spam_count += 1
            else:
                ham_count += 1

            newly_classified.append({
                "id": email_id,
                "sender": item["sender"],
                "subject": item["subject"],
                "body": item["body"],
                "source": "imap",
                "mail_date": mail_date,
                "verdict_message": verdict_message,
                "created_at": now,
                **result,
            })

        conn.commit()

    # Return newest-first so UI displays the latest email at the top
    newly_classified_desc = list(reversed(newly_classified))

    return jsonify({
        "fetched_count": len(raw_emails),
        "newly_classified": len(newly_classified_desc),
        "skipped_duplicates": skipped_duplicates,
        "spam_count": spam_count,
        "ham_count": ham_count,
        "config": get_imap_config(user_id, include_password=False),
        "emails": newly_classified_desc,
    }), 200


@app.route("/api/emails", methods=["GET"])
@token_required
def list_user_emails():
    """List incoming emails belonging to the authenticated user (newest first)."""
    filter_type = request.args.get("filter", "all").lower()
    user_id = g.current_user["sub"]

    query = "SELECT * FROM emails WHERE user_id = ?"
    params = [user_id]
    if filter_type == "spam":
        query += " AND is_spam = 1"
    elif filter_type == "ham":
        query += " AND is_spam = 0"
    query += " ORDER BY COALESCE(mail_date, created_at) DESC, id DESC"

    with get_db() as conn:
        rows = conn.execute(query, params).fetchall()

    emails = [
        {
            **dict(row),
            "is_spam": bool(row["is_spam"]),
            "verdict_message": (
                "This incoming mail is SPAM"
                if row["is_spam"]
                else "This incoming mail is HAM (Legitimate Mail)"
            ),
        }
        for row in rows
    ]
    return jsonify({"emails": emails}), 200


@app.route("/api/emails/<int:email_id>", methods=["DELETE"])
@token_required
def delete_email(email_id):
    """Allow users to delete their own mail."""
    user_id = g.current_user["sub"]

    with get_db() as conn:
        row = conn.execute("SELECT id, user_id FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            return jsonify({"error": "Email not found."}), 404
        if row["user_id"] != user_id:
            return jsonify({"error": "Forbidden: You can only delete your own emails."}), 403

        conn.execute("DELETE FROM emails WHERE id = ?", (email_id,))
        conn.commit()

    return jsonify({"deleted_id": email_id}), 200


@app.route("/api/emails/<int:email_id>/feedback", methods=["POST"])
@token_required
def submit_email_feedback(email_id):
    """
    Record a user's SPAM/HAM correction for an email, retrain the user's
    lightweight adaptive feedback model, and reclassify uncorrected inbox emails.
    """
    user_id = g.current_user["sub"]
    data = request.get_json(silent=True) or {}

    if "is_spam" in data:
        is_spam = bool(data["is_spam"])
    elif "prediction" in data:
        pred_str = str(data["prediction"]).strip().upper()
        if pred_str not in ("SPAM", "HAM"):
            return jsonify({"error": "prediction must be 'SPAM' or 'HAM'."}), 400
        is_spam = pred_str == "SPAM"
    else:
        return jsonify({"error": "Provide 'is_spam' (boolean) or 'prediction' ('SPAM'/'HAM')."}), 400

    with get_db() as conn:
        row = conn.execute(
            "SELECT id, user_id, sender, subject, body, cleaned_text FROM emails WHERE id = ?",
            (email_id,),
        ).fetchone()
        if not row:
            return jsonify({"error": "Email not found."}), 404
        if row["user_id"] != user_id:
            return jsonify({"error": "Forbidden: You can only update your own emails."}), 403

        label = "SPAM" if is_spam else "HAM"
        spam_prob = 100.0 if is_spam else 0.0
        ham_prob = 0.0 if is_spam else 100.0

        conn.execute(
            """
            UPDATE emails
            SET prediction = ?, is_spam = ?, confidence = 100.0,
                spam_probability = ?, ham_probability = ?, user_corrected = 1
            WHERE id = ?
            """,
            (label, 1 if is_spam else 0, spam_prob, ham_prob, email_id),
        )
        conn.commit()

    save_email_feedback(
        user_id=user_id,
        email_id=email_id,
        sender=row["sender"],
        subject=row["subject"],
        body=row["body"],
        cleaned_text=row["cleaned_text"],
        true_label=1 if is_spam else 0,
    )

    feedback_model = _get_feedback_model(user_id, refresh=True)
    reclassify_stats = _reclassify_user_emails(user_id, feedback_model)

    return jsonify({
        "email_id": email_id,
        "prediction": label,
        "is_spam": is_spam,
        "user_corrected": True,
        "verdict_message": (
            "This incoming mail is SPAM"
            if is_spam
            else "This incoming mail is HAM (Legitimate Mail)"
        ),
        **reclassify_stats,
    }), 200


@app.route("/api/emails/reclassify", methods=["POST"])
@token_required
def reclassify_emails():
    """Re-score all uncorrected emails for the authenticated user."""
    user_id = g.current_user["sub"]
    feedback_model = _get_feedback_model(user_id, refresh=True)
    stats = _reclassify_user_emails(user_id, feedback_model)
    return jsonify(stats), 200


@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def serve_frontend(path):
    """Serve built React SPA from frontend/dist in production."""
    if path.startswith("api/"):
        return jsonify({"error": "API endpoint not found."}), 404

    if os.path.isdir(FRONTEND_DIST_DIR):
        candidate = os.path.join(FRONTEND_DIST_DIR, path)
        if path and os.path.isfile(candidate):
            return send_from_directory(FRONTEND_DIST_DIR, path)
        index_path = os.path.join(FRONTEND_DIST_DIR, "index.html")
        if os.path.isfile(index_path):
            return send_from_directory(FRONTEND_DIST_DIR, "index.html")

    return jsonify({
        "status": "online",
        "service": "Email Spam Detection API",
        "health_endpoint": "/api/health",
    }), 200


if __name__ == "__main__":
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", 5000))
    print(f"[*] Starting Email Spam Detection Backend at http://{host}:{port}")
    app.run(host=host, port=port, debug=False)
