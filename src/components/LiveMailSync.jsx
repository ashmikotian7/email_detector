import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { ArrowUpDownIcon, LockIcon, LogOutIcon, MailIcon, RefreshIcon, ShieldAlertIcon, ShieldCheckIcon } from "./Icons";
import { formatAlignedDateTime, getMailTimestamp, sortAndGroupEmailsByDate } from "../utils/dateUtils";

const PROVIDERS = [
  { id: "gmail", label: "Gmail", host: "imap.gmail.com" },
  { id: "outlook", label: "Outlook / 365", host: "outlook.office365.com" },
  { id: "yahoo", label: "Yahoo Mail", host: "imap.mail.yahoo.com" },
  { id: "custom", label: "Custom IMAP", host: "" },
];

function toSelectValue(rawLimit) {
  if (rawLimit === 0 || String(rawLimit).toLowerCase() === "all") return "all";
  return String(rawLimit || 10);
}

function toApiLimit(selectVal) {
  return selectVal === "all" ? 0 : Number(selectVal) || 10;
}

export default function LiveMailSync({
  imapConfig,
  autoSyncEnabled,
  syncingNow,
  syncError,
  refreshKey,
  onToggleAutoSync,
  onRunSavedSync,
  onConfigUpdated,
  onSynced,
}) {
  const [provider, setProvider] = useState(imapConfig?.provider || "gmail");
  const [emailAddress, setEmailAddress] = useState(imapConfig?.email || "");
  const [appPassword, setAppPassword] = useState("");
  const [customHost, setCustomHost] = useState(imapConfig?.imap_host || "");
  const [customPort, setCustomPort] = useState(imapConfig?.imap_port || 993);
  const [limit, setLimit] = useState(toSelectValue(imapConfig?.limit));
  const [editingCreds, setEditingCreds] = useState(!imapConfig);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [syncedMails, setSyncedMails] = useState([]);
  const [lastSyncStats, setLastSyncStats] = useState(null);
  const [sortOrder, setSortOrder] = useState("desc");

  useEffect(() => {
    if (imapConfig) {
      setProvider(imapConfig.provider || "gmail");
      setEmailAddress(imapConfig.email || "");
      setCustomHost(imapConfig.imap_host || "");
      setCustomPort(imapConfig.imap_port || 993);
      setLimit(toSelectValue(imapConfig.limit));
      setEditingCreds(false);
    } else {
      setEditingCreds(true);
    }
  }, [imapConfig]);

  // Always load persisted IMAP emails in chronological order (newest first) when connected
  useEffect(() => {
    if (!imapConfig) {
      setSyncedMails([]);
      return;
    }
    api
      .listEmails("all")
      .then((data) => {
        const list = (data.emails || []).filter((item) => item.source === "imap");
        setSyncedMails(list);
      })
      .catch(() => {
        // Ignore if offline
      });
  }, [refreshKey, imapConfig]);

  const selectedProvider = PROVIDERS.find((p) => p.id === provider);

  const limitedMails = useMemo(
    () => (limit === "all" ? syncedMails : syncedMails.slice(0, Number(limit) || 10)),
    [syncedMails, limit]
  );

  const { sorted: visibleMails, groups: groupedMails } = useMemo(
    () =>
      sortAndGroupEmailsByDate(limitedMails, {
        sortOrder,
      }),
    [limitedMails, sortOrder]
  );

  async function handleConnectAndSync(e) {
    e.preventDefault();
    if (!emailAddress.trim() || !appPassword) {
      setError("Please enter your email address and App Password.");
      return;
    }

    setLoading(true);
    setError("");
    try {
      const data = await api.syncImap({
        provider,
        email: emailAddress.trim(),
        app_password: appPassword,
        imap_host: customHost.trim(),
        imap_port: Number(customPort) || 993,
        limit: toApiLimit(limit),
      });
      setAppPassword("");
      setEditingCreds(false);
      setLastSyncStats(data);
      if (data.config && onConfigUpdated) onConfigUpdated(data.config);
      if (onSynced) onSynced();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleLimitChangeAndSync(nextLimitVal) {
    setLimit(nextLimitVal);
    if (imapConfig && !editingCreds && onRunSavedSync) {
      const data = await onRunSavedSync(toApiLimit(nextLimitVal));
      if (data) setLastSyncStats(data);
    }
  }

  async function handleManualSavedSync() {
    if (!onRunSavedSync) return;
    const data = await onRunSavedSync(toApiLimit(limit));
    if (data) setLastSyncStats(data);
  }

  async function handleLogoutMail() {
    setError("");
    try {
      await api.deleteImapConfig();
      const data = await api.listEmails("all").catch(() => ({ emails: [] }));
      const imapEmails = (data.emails || []).filter((item) => item.source === "imap");
      if (imapEmails.length > 0) {
        await Promise.allSettled(imapEmails.map((item) => api.deleteEmail(item.id)));
      }
      if (onConfigUpdated) onConfigUpdated(null);
      setSyncedMails([]);
      setLastSyncStats(null);
      setEmailAddress("");
      setAppPassword("");
      setEditingCreds(true);
      if (onSynced) onSynced();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="split-workspace">
      {/* Left Static Pane: Saved Connection or Credential Setup */}
      <section className="workspace-pane composer-pane">
        <div className="pane-header">
          <div>
            <span className="pane-kicker">PERSISTENT LIVE IMAP SYNC</span>
            <h2>{imapConfig && !editingCreds ? "Connected Email Account" : "Connect Real Email Inbox"}</h2>
            <p className="muted-sm" style={{ marginTop: "4px" }}>
              Your App Password is saved securely (encrypted) per account so it stays connected across
              logout &amp; login and auto-checks for new mails.
            </p>
          </div>
        </div>

        {imapConfig && !editingCreds ? (
          <div className="saved-imap-panel">
            <div className="saved-imap-status">
              <div className="status-pill online">
                <span className="dot" />
                <span>Permanently Connected ({imapConfig.provider.toUpperCase()})</span>
              </div>
              <p className="saved-imap-email">{imapConfig.email}</p>
              <p className="muted-sm">
                Last synced: <strong>{imapConfig.last_synced_at || "Just now"}</strong>
              </p>
            </div>

            <label className="line-field">
              <span>Latest Mails to Fetch &amp; Display</span>
              <select
                className="line-select"
                value={limit}
                onChange={(e) => handleLimitChangeAndSync(e.target.value)}
                disabled={syncingNow}
              >
                <option value="5">Latest 5 emails</option>
                <option value="10">Latest 10 emails</option>
                <option value="15">Latest 15 emails</option>
                <option value="25">Latest 25 emails</option>
                <option value="all">All emails</option>
              </select>
            </label>

            <div className="auto-sync-toggle-row">
              <div>
                <strong>Real-Time Auto-Sync (Every 15s)</strong>
                <p className="muted-sm">Automatically fetches &amp; classifies new incoming emails in the UI</p>
              </div>
              <button
                type="button"
                className={`toggle-pill ${autoSyncEnabled ? "on" : "off"}`}
                onClick={onToggleAutoSync}
              >
                {autoSyncEnabled ? "AUTO ON" : "PAUSED"}
              </button>
            </div>

            {(error || syncError) && <div className="alert error">{error || syncError}</div>}

            <div className="editor-footer" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn primary"
                onClick={handleManualSavedSync}
                disabled={syncingNow}
              >
                <RefreshIcon size={16} />
                <span>{syncingNow ? "Checking Mailbox..." : "Sync New Mails Now"}</span>
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={() => setEditingCreds(true)}
              >
                Update Password / Settings
              </button>
              <button
                type="button"
                className="btn ghost-danger"
                onClick={handleLogoutMail}
              >
                <LogOutIcon size={15} />
                <span>Logout Mail &amp; Clear List</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="provider-pills">
              {PROVIDERS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`provider-pill ${provider === p.id ? "active" : ""}`}
                  onClick={() => {
                    setProvider(p.id);
                    setError("");
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleConnectAndSync} className="editor-form">
              <label className="line-field">
                <span>Email Address</span>
                <input
                  type="email"
                  value={emailAddress}
                  onChange={(e) => setEmailAddress(e.target.value)}
                  placeholder={provider === "outlook" ? "you@outlook.com" : "you@gmail.com"}
                  required
                />
              </label>

              <label className="line-field">
                <span>App Password (16-character — saved permanently)</span>
                <input
                  type="password"
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder="xxxx xxxx xxxx xxxx"
                  required
                />
              </label>

              {provider === "custom" ? (
                <div className="editor-meta-grid">
                  <label className="line-field">
                    <span>IMAP Host</span>
                    <input
                      type="text"
                      value={customHost}
                      onChange={(e) => setCustomHost(e.target.value)}
                      placeholder="imap.yourdomain.com"
                      required
                    />
                  </label>
                  <label className="line-field">
                    <span>SSL Port</span>
                    <input
                      type="number"
                      value={customPort}
                      onChange={(e) => setCustomPort(e.target.value)}
                      min={1}
                      max={65535}
                    />
                  </label>
                </div>
              ) : (
                <div className="imap-server-note">
                  <span>Server:</span> <code>{selectedProvider?.host}:993 (SSL)</code>
                </div>
              )}

              <label className="line-field">
                <span>Latest Mails to Fetch</span>
                <select
                  className="line-select"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                >
                  <option value="5">Latest 5 emails</option>
                  <option value="10">Latest 10 emails</option>
                  <option value="15">Latest 15 emails</option>
                  <option value="25">Latest 25 emails</option>
                  <option value="all">All emails</option>
                </select>
              </label>

              {error && <div className="alert error">{error}</div>}

              <div className="editor-footer" style={{ flexWrap: "wrap" }}>
                <button type="submit" className="btn primary" disabled={loading}>
                  <RefreshIcon size={16} />
                  <span>{loading ? "Verifying & Saving..." : "Save & Sync Live Mail"}</span>
                </button>
                {imapConfig && (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => {
                      setEditingCreds(false);
                      setError("");
                    }}
                  >
                    Cancel
                  </button>
                )}
                {(imapConfig || syncedMails.length > 0) && (
                  <button
                    type="button"
                    className="btn ghost-danger"
                    onClick={handleLogoutMail}
                  >
                    <LogOutIcon size={15} />
                    <span>Logout &amp; Clear Mail List</span>
                  </button>
                )}
              </div>
            </form>
          </>
        )}

        <div className="imap-help-box">
          <div className="imap-help-title">
            <LockIcon size={14} />
            <span>How Gmail / Outlook App Password Sync Works</span>
          </div>
          <ol className="imap-steps">
            <li>In Gmail, open <strong>Settings → See all settings → Forwarding and POP/IMAP</strong> and ensure <strong>IMAP is enabled</strong>.</li>
            <li>Enable <strong>2-Step Verification</strong> on your Google account and generate a 16-character <strong>App password</strong>.</li>
            <li>Enter it once above — it is encrypted in SQLite so your mailbox stays connected across logout/login and auto-updates when new mail arrives.</li>
          </ol>
        </div>
      </section>

      {/* Right Scrollable Pane: Chronological Synced Emails Feed */}
      <section className="workspace-pane verdict-pane">
        {syncedMails.length === 0 ? (
          <div className="standby-stage">
            <div className="standby-icon">
              <MailIcon size={28} />
            </div>
            <h3>Live Inbox Feed Standby</h3>
            <p className="muted">
              Connect your Gmail or Outlook inbox once on the left. All fetched emails and any newly
              arriving mails will appear here and in <strong>Inbox Stream</strong> sorted by date &amp; time.
            </p>
          </div>
        ) : (
          <div className="sync-results-stage">
            <div className="pane-header" style={{ marginBottom: "16px" }}>
              <div>
                <span className="pane-kicker">
                  CHRONOLOGICAL LIVE FEED ({sortOrder === "desc" ? "NEWEST FIRST" : "OLDEST FIRST"})
                </span>
                <h2>
                  Synced Mail Verdicts ({visibleMails.length}
                  {limit !== "all" && syncedMails.length > visibleMails.length
                    ? ` of ${syncedMails.length}`
                    : ""}
                  )
                </h2>
              </div>
              <button
                type="button"
                className="pill-action sort-toggle-btn"
                onClick={() => setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"))}
                title="Toggle chronological sort order"
              >
                <ArrowUpDownIcon size={13} />
                <span>{sortOrder === "desc" ? "Newest First" : "Oldest First"}</span>
              </button>
            </div>

            {lastSyncStats && (
              <div className="hairline-stats band-metrics" style={{ marginBottom: "18px" }}>
                <div className="h-stat">
                  <strong>{lastSyncStats.fetched_count}</strong>
                  <span>Checked</span>
                </div>
                <div className="h-divider" />
                <div className="h-stat">
                  <strong>{lastSyncStats.newly_classified}</strong>
                  <span>New Arrived</span>
                </div>
                <div className="h-divider" />
                <div className="h-stat spam-num">
                  <strong>{lastSyncStats.spam_count}</strong>
                  <span>New SPAM</span>
                </div>
                <div className="h-divider" />
                <div className="h-stat ham-num">
                  <strong>{lastSyncStats.ham_count}</strong>
                  <span>New HAM</span>
                </div>
              </div>
            )}

            {groupedMails.length === 0 ? (
              <div className="empty-state">
                No synced mails found for the selected date filter.
              </div>
            ) : (
              <div className="date-grouped-stream">
                {groupedMails.map((group) => (
                  <div key={group.dateKey} className="date-group-block">
                    <div className="date-group-header">
                      <span className="date-group-title">{group.heading}</span>
                      <span className="date-group-count">
                        {group.emails.length} {group.emails.length === 1 ? "mail" : "mails"}
                      </span>
                    </div>

                    <div className="stream-list">
                      {group.emails.map((mail) => {
                        const { dateLabel, timeLabel } = formatAlignedDateTime(getMailTimestamp(mail));
                        return (
                          <article key={mail.id} className={`stream-row ${mail.is_spam ? "spam" : "ham"}`}>
                            <div className="stream-left-bar" />
                            <div className="mail-datetime-col" title={getMailTimestamp(mail)}>
                              <span className="mail-time-val">{timeLabel}</span>
                              <span className="mail-date-val">{dateLabel}</span>
                            </div>
                            <div className="stream-content">
                              <div className="stream-top">
                                <div className="stream-title-group">
                                  <span className={`badge ${mail.is_spam ? "spam" : "ham"}`}>
                                    {mail.is_spam ? (
                                      <>
                                        <ShieldAlertIcon size={12} /> SPAM
                                      </>
                                    ) : (
                                      <>
                                        <ShieldCheckIcon size={12} /> HAM
                                      </>
                                    )}
                                  </span>
                                  <strong className="stream-subject">{mail.subject}</strong>
                                </div>
                                <span className="conf-pill">{mail.confidence}% conf</span>
                              </div>

                              <div className="mail-sender-row">
                                <span className="muted-sm">
                                  From: <strong>{mail.sender}</strong>
                                </span>
                              </div>

                              <p className={`mail-verdict-banner ${mail.is_spam ? "spam" : "ham"}`}>
                                {mail.is_spam
                                  ? "🚨 This mail is SPAM"
                                  : "✅ This mail is HAM (Legitimate)"}
                              </p>
                              <p className="mail-body-text">
                                {mail.body.length > 220 ? `${mail.body.slice(0, 220)}...` : mail.body}
                              </p>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
