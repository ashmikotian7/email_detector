import React, { useEffect, useState } from "react";
import { api } from "../api";
import { CpuIcon, MailIcon, RefreshIcon, ShieldAlertIcon, ShieldCheckIcon } from "./Icons";

function ConfidenceRing({ value, isSpam }) {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, Number(value) || 0));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className="svg-ring-wrap">
      <svg width="110" height="110" viewBox="0 0 110 110">
        <circle
          cx="55"
          cy="55"
          r={radius}
          fill="none"
          stroke="rgba(148, 163, 184, 0.22)"
          strokeWidth="9"
        />
        <circle
          cx="55"
          cy="55"
          r={radius}
          fill="none"
          stroke={isSpam ? "#f43f5e" : "#10b981"}
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform="rotate(-90 55 55)"
          style={{ transition: "stroke-dashoffset 0.55s ease" }}
        />
      </svg>
      <div className="svg-ring-label">
        <strong>{clamped}%</strong>
        <span>Confidence</span>
      </div>
    </div>
  );
}

export default function MailScanner({
  onMailChecked,
  refreshKey,
  imapConfig,
  syncingNow,
  onRunSavedSync,
  onOpenLiveSync,
}) {
  const [sender, setSender] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [liveMails, setLiveMails] = useState([]);
  const [selectedLiveId, setSelectedLiveId] = useState(null);

  useEffect(() => {
    api
      .listEmails("all")
      .then((data) => {
        const synced = (data.emails || []).filter((item) => item.source === "imap");
        setLiveMails(synced);
      })
      .catch(() => {
        // Ignore if offline
      });
  }, [refreshKey]);

  function selectLiveMail(mail) {
    setSelectedLiveId(mail.id);
    setSender(mail.sender);
    setSubject(mail.subject);
    setBody(mail.body);
    setResult(mail);
    setError("");
  }

  async function handleCheckMail(e) {
    e.preventDefault();
    if (!body.trim()) {
      setError("Please enter an email message or select a live email above.");
      return;
    }

    setLoading(true);
    setError("");
    setSelectedLiveId(null);
    try {
      const data = await api.checkIncomingMail(
        sender.trim() || "incoming@mail.com",
        subject.trim() || "(No Subject)",
        body
      );
      setResult(data);
      if (onMailChecked) onMailChecked();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  const tokens = result?.cleaned_text ? result.cleaned_text.split(" ").filter(Boolean) : [];

  return (
    <div className="split-workspace">
      {/* Left Static Pane: Live Inbox Quick-Pick + Custom Mail Inspector */}
      <section className="workspace-pane composer-pane">
        <div className="pane-header">
          <div>
            <span className="pane-kicker">LIVE INCOMING STREAM</span>
            <h2>Inspect Live or Incoming Mail</h2>
          </div>

          {imapConfig ? (
            <button
              type="button"
              className="pill-action"
              onClick={onRunSavedSync}
              disabled={syncingNow}
            >
              <RefreshIcon size={13} />{" "}
              <span>{syncingNow ? "Syncing..." : "Refresh Live Mails"}</span>
            </button>
          ) : (
            <button type="button" className="pill-action" onClick={onOpenLiveSync}>
              Connect Live Mail
            </button>
          )}
        </div>

        {/* Live Emails from Connected Mailbox */}
        <div className="live-picker-block">
          <span className="live-picker-label">
            Live Mails from Connected Inbox ({liveMails.length})
          </span>
          {liveMails.length === 0 ? (
            <p className="muted-sm">
              No live synced mails yet.{" "}
              <button type="button" className="inline-link-btn" onClick={onOpenLiveSync}>
                Connect your Gmail/Outlook inbox
              </button>{" "}
              to inspect real emails here.
            </p>
          ) : (
            <div className="live-picker-strip">
              {liveMails.slice(0, 12).map((mail) => (
                <button
                  key={mail.id}
                  type="button"
                  className={`live-mail-pill ${mail.is_spam ? "spam" : "ham"} ${
                    selectedLiveId === mail.id ? "selected" : ""
                  }`}
                  onClick={() => selectLiveMail(mail)}
                  title={`${mail.sender} — ${mail.subject}`}
                >
                  <span className={`pill-dot ${mail.is_spam ? "spam" : "ham"}`} />
                  <span className="pill-subject">{mail.subject}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <form onSubmit={handleCheckMail} className="editor-form">
          <div className="editor-meta-grid">
            <label className="line-field">
              <span>From</span>
              <input
                type="text"
                value={sender}
                onChange={(e) => setSender(e.target.value)}
                placeholder="sender@example.com"
              />
            </label>
            <label className="line-field">
              <span>Subject</span>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Email subject line..."
              />
            </label>
          </div>

          <label className="line-field body-grow">
            <span>Message Body</span>
            <textarea
              rows={8}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Select a live mail above or paste any email content here to check SPAM / HAM..."
            />
          </label>

          {error && <div className="alert error">{error}</div>}

          <div className="editor-footer">
            <button type="submit" className="btn primary" disabled={loading}>
              <CpuIcon size={16} />
              <span>{loading ? "Running Pipeline..." : "Classify Mail"}</span>
            </button>
            {(sender || subject || body || result) && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setSelectedLiveId(null);
                  setSender("");
                  setSubject("");
                  setBody("");
                  setResult(null);
                  setError("");
                }}
              >
                Clear
              </button>
            )}
          </div>
        </form>
      </section>

      {/* Right Scrollable Pane: Live Verdict & Vertical ML Pipeline */}
      <section className={`workspace-pane verdict-pane ${result ? (result.is_spam ? "tone-spam" : "tone-ham") : ""}`}>
        {!result ? (
          <div className="standby-stage">
            <div className="standby-icon">
              <MailIcon size={28} />
            </div>
            <h3>Ready to Inspect Incoming Mail</h3>
            <p className="muted">
              Click any live email from your inbox on the left or paste a new email. The backend
              executes the ML pipeline and renders the verdict here.
            </p>

            <div className="pipeline-timeline muted-timeline">
              <div className="tl-item">
                <span className="tl-node">1</span>
                <div>
                  <strong>Data Preprocessing</strong>
                  <p className="muted-sm">Lowercase, Regex URL/symbol cleanup, NLTK stopwords &amp; Porter stemming</p>
                </div>
              </div>
              <div className="tl-item">
                <span className="tl-node">2</span>
                <div>
                  <strong>TF-IDF Feature Extraction</strong>
                  <p className="muted-sm">Unigram &amp; bigram word-importance scoring</p>
                </div>
              </div>
              <div className="tl-item">
                <span className="tl-node">3</span>
                <div>
                  <strong>Multinomial Naive Bayes</strong>
                  <p className="muted-sm">Probabilistic SPAM / HAM classification via saved model</p>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="live-verdict-stage">
            <div className="verdict-top-flex">
              <div>
                <span className={`badge ${result.is_spam ? "spam" : "ham"}`}>
                  {result.is_spam ? <ShieldAlertIcon size={13} /> : <ShieldCheckIcon size={13} />}
                  <span>{result.prediction}</span>
                </span>
                <h2 className="verdict-title-lg">
                  {result.is_spam
                    ? "THIS MAIL IS SPAM"
                    : "THIS MAIL IS HAM (LEGITIMATE)"}
                </h2>
                <p className="muted-sm">
                  From <strong>{result.sender}</strong> · {result.mail_date || result.created_at}
                </p>
              </div>
              <ConfidenceRing value={result.confidence} isSpam={result.is_spam} />
            </div>

            {/* Slim Probability Meters */}
            <div className="slim-meters">
              <div className="slim-meter-row">
                <div className="prob-label">
                  <span>Spam Risk Probability</span>
                  <strong className="spam-clr">{result.spam_probability}%</strong>
                </div>
                <div className="progress-track">
                  <div
                    className="progress-fill spam"
                    style={{ width: `${result.spam_probability}%` }}
                  />
                </div>
              </div>

              <div className="slim-meter-row">
                <div className="prob-label">
                  <span>Legitimate (Ham) Probability</span>
                  <strong className="ham-clr">{result.ham_probability}%</strong>
                </div>
                <div className="progress-track">
                  <div
                    className="progress-fill ham"
                    style={{ width: `${result.ham_probability}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Connected Vertical Pipeline Trace */}
            <div className="pipeline-timeline">
              <div className="tl-item active">
                <span className="tl-node">1</span>
                <div className="tl-body">
                  <strong>Regex + NLTK Extracted Tokens</strong>
                  <div className="token-cloud">
                    {tokens.length > 0 ? (
                      <>
                        {tokens.slice(0, 24).map((tok, idx) => (
                          <span key={`${tok}-${idx}`} className="token-chip">
                            {tok}
                          </span>
                        ))}
                        {tokens.length > 24 && (
                          <span className="token-chip">+{tokens.length - 24} more</span>
                        )}
                      </>
                    ) : (
                      <span className="muted-sm">(no tokens extracted)</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="tl-item active">
                <span className="tl-node">2</span>
                <div className="tl-body">
                  <strong>TF-IDF + Multinomial Naive Bayes Output</strong>
                  <p className={`inline-verdict ${result.is_spam ? "spam" : "ham"}`}>
                    {result.verdict_message}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
