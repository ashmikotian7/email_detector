import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, getStoredToken, setStoredToken } from "./api";
import AuthView from "./components/AuthView";
import MailScanner from "./components/MailScanner";
import LiveMailSync from "./components/LiveMailSync";
import InboxList from "./components/InboxList";
import { InboxIcon, LogOutIcon, MailIcon, RefreshIcon } from "./components/Icons";

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [backendOnline, setBackendOnline] = useState(false);
  const [modelMetrics, setModelMetrics] = useState(null);
  const [activeTab, setActiveTab] = useState("scanner");
  const [inboxRefreshKey, setInboxRefreshKey] = useState(0);
  const [stats, setStats] = useState({ total: 0, spam: 0, ham: 0 });

  // Persistent IMAP auto-sync state
  const [imapConfig, setImapConfig] = useState(null);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(true);
  const [syncingNow, setSyncingNow] = useState(false);
  const [liveNotice, setLiveNotice] = useState(null);
  const [syncError, setSyncError] = useState("");
  const syncInFlightRef = useRef(false);

  const refreshStats = useCallback(async (hasImap) => {
    try {
      const data = await api.listEmails("all");
      const list = (data.emails || []).filter((e) => hasImap || e.source !== "imap");
      const spam = list.filter((e) => e.is_spam).length;
      setStats({ total: list.length, spam, ham: list.length - spam });
    } catch {
      // Ignore if unauthenticated
    }
  }, []);

  const runSavedImapSync = useCallback(async (isBackground = false, limitOverride = undefined) => {
    if (syncInFlightRef.current) return null;
    syncInFlightRef.current = true;
    setSyncingNow(true);
    if (!isBackground) setSyncError("");
    try {
      const payload = { use_saved: true };
      if (limitOverride !== undefined) payload.limit = limitOverride;
      const data = await api.syncImap(payload);
      if (data?.config) setImapConfig(data.config);
      if (data?.newly_classified > 0) {
        setInboxRefreshKey((k) => k + 1);
        setLiveNotice({
          count: data.newly_classified,
          spam: data.spam_count,
          ham: data.ham_count,
          time: new Date().toLocaleTimeString(),
        });
      } else if (!isBackground) {
        setInboxRefreshKey((k) => k + 1);
      }
      setSyncError("");
      return data;
    } catch (err) {
      if (!isBackground) {
        setSyncError(err.message);
      }
      return null;
    } finally {
      syncInFlightRef.current = false;
      setSyncingNow(false);
    }
  }, []);

  // Load backend health + restore existing JWT session
  useEffect(() => {
    const checkHealth = () => {
      api
        .health()
        .then((data) => {
          setBackendOnline(true);
          if (data?.metrics) setModelMetrics(data.metrics);
        })
        .catch(() => setBackendOnline(false));
    };

    checkHealth();
    const intervalId = setInterval(checkHealth, 10000);

    const token = getStoredToken();
    if (!token) {
      setCheckingAuth(false);
      return () => clearInterval(intervalId);
    }

    api
      .me()
      .then((data) => {
        setUser(data.user);
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => {
        setCheckingAuth(false);
      });

    return () => clearInterval(intervalId);
  }, []);

  // On login / session restore: load saved IMAP config and auto-fetch new mails immediately
  useEffect(() => {
    if (!user) return;

    let cancelled = false;
    api
      .getImapConfig()
      .then((res) => {
        if (cancelled) return;
        if (res.configured && res.config) {
          setImapConfig(res.config);
          runSavedImapSync(true);
        } else {
          setImapConfig(null);
        }
      })
      .catch(() => {
        // Ignore if offline
      });

    return () => {
      cancelled = true;
    };
  }, [user, runSavedImapSync]);

  // Refresh inbox KPI stats whenever user, inboxRefreshKey, or imapConfig changes
  useEffect(() => {
    if (user) {
      refreshStats(Boolean(imapConfig));
    }
  }, [user, inboxRefreshKey, imapConfig, refreshStats]);

  // Live background polling every 15s when IMAP is saved & autoSyncEnabled is on
  useEffect(() => {
    if (!user || !imapConfig || !autoSyncEnabled) return;
    const pollId = setInterval(() => {
      runSavedImapSync(true);
    }, 15000);
    return () => clearInterval(pollId);
  }, [user, imapConfig, autoSyncEnabled, runSavedImapSync]);

  function handleLogout() {
    setStoredToken(null);
    setUser(null);
    setImapConfig(null);
    setLiveNotice(null);
    setSyncError("");
    setActiveTab("scanner");
    setStats({ total: 0, spam: 0, ham: 0 });
  }

  if (checkingAuth) {
    return (
      <div className="center-screen">
        <div className="loader-pill">Verifying JWT Session...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        backendOnline={backendOnline}
        modelMetrics={modelMetrics}
        onAuthenticated={(loggedInUser) => {
          setUser(loggedInUser);
          setBackendOnline(true);
        }}
      />
    );
  }

  const accuracyLabel = modelMetrics?.accuracy ? `${modelMetrics.accuracy}%` : "95.74%";

  return (
    <div className="workspace-layout">
      {/* Fixed Left Navigation Rail */}
      <aside className="side-rail">
        <div className="rail-top">
          <div className="brand-lockup">
            <div>
              <strong className="brand-wordmark">Email Spam Detection</strong>
              <span className="rail-sub">ML Threat Classifier</span>
            </div>
          </div>

          <nav className="rail-nav">
            <button
              type="button"
              className={`rail-link ${activeTab === "scanner" ? "active" : ""}`}
              onClick={() => setActiveTab("scanner")}
            >
              <MailIcon size={18} />
              <span>Mail Scanner</span>
            </button>

            <button
              type="button"
              className={`rail-link ${activeTab === "sync" ? "active" : ""}`}
              onClick={() => setActiveTab("sync")}
            >
              <RefreshIcon size={18} />
              <span>Live Mail Sync</span>
              {imapConfig && <span className="rail-live-dot" title="IMAP Connected" />}
            </button>

            <button
              type="button"
              className={`rail-link ${activeTab === "inbox" ? "active" : ""}`}
              onClick={() => setActiveTab("inbox")}
            >
              <InboxIcon size={18} />
              <span>Inbox Stream</span>
              <span className="rail-count">{stats.total}</span>
            </button>
          </nav>
        </div>

        <div className="rail-bottom">
          <div className={`status-pill ${backendOnline ? "online" : "offline"}`}>
            <span className="dot" />
            <span>{backendOnline ? "Backend Online" : "Backend Offline"}</span>
          </div>

          <div className="rail-user">
            <div className="rail-user-meta">
              <span className="rail-email">{user.email}</span>
            </div>
            <button type="button" className="btn ghost compact-btn full-width" onClick={handleLogout}>
              <LogOutIcon size={15} />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Full-Bleed Open Main Canvas */}
      <div className="main-canvas">
        {/* Continuous Hairline Telemetry Ribbon */}
        <header className="telemetry-ribbon">
          <div className="tele-item">
            <span className="tele-label">Scanned Mails</span>
            <strong className="tele-val">{stats.total}</strong>
          </div>
          <div className="tele-sep" />
          <div className="tele-item">
            <span className="tele-label">SPAM Blocked</span>
            <strong className="tele-val spam-clr">{stats.spam}</strong>
          </div>
          <div className="tele-sep" />
          <div className="tele-item">
            <span className="tele-label">HAM Verified</span>
            <strong className="tele-val ham-clr">{stats.ham}</strong>
          </div>
          <div className="tele-sep" />
          <div className="tele-item">
            <span className="tele-label">Model Accuracy</span>
            <strong className="tele-val primary-clr">{accuracyLabel}</strong>
          </div>
          {imapConfig && (
            <>
              <div className="tele-sep" />
              <div className="tele-item tele-right">
                <span className="tele-label">Live Mail:</span>
                <div className="tele-sync-group">
                  <span className="tele-sync-badge">
                    {syncingNow
                      ? "Checking..."
                      : autoSyncEnabled
                      ? "Auto-Sync (15s)"
                      : "Connected"}
                  </span>
                  <button
                    type="button"
                    className="pill-action"
                    onClick={() => runSavedImapSync(false)}
                    disabled={syncingNow}
                  >
                    {syncingNow ? "Syncing..." : "Sync Now"}
                  </button>
                </div>
              </div>
            </>
          )}
        </header>

        {/* Real-time New Mail Arrival Banner */}
        {liveNotice && (
          <div className="live-arrival-bar">
            <span>
              <strong>New Incoming Mail Synced ({liveNotice.time}):</strong> {liveNotice.count} new{" "}
              {liveNotice.count === 1 ? "email" : "emails"} classified (
              <strong className="spam-clr">{liveNotice.spam} SPAM</strong>,{" "}
              <strong className="ham-clr">{liveNotice.ham} HAM</strong>)
            </span>
            <div className="live-arrival-actions">
              <button
                type="button"
                className="pill-action"
                onClick={() => {
                  setActiveTab("inbox");
                  setLiveNotice(null);
                }}
              >
                View Inbox
              </button>
              <button
                type="button"
                className="dismiss-x"
                onClick={() => setLiveNotice(null)}
                title="Dismiss"
              >
                ×
              </button>
            </div>
          </div>
        )}

        <div className="canvas-body">
          {activeTab === "scanner" && (
            <MailScanner
              refreshKey={inboxRefreshKey}
              imapConfig={imapConfig}
              syncingNow={syncingNow}
              onRunSavedSync={() => runSavedImapSync(false)}
              onOpenLiveSync={() => setActiveTab("sync")}
              onMailChecked={() => setInboxRefreshKey((k) => k + 1)}
            />
          )}
          {activeTab === "sync" && (
            <LiveMailSync
              imapConfig={imapConfig}
              autoSyncEnabled={autoSyncEnabled}
              syncingNow={syncingNow}
              syncError={syncError}
              refreshKey={inboxRefreshKey}
              onToggleAutoSync={() => setAutoSyncEnabled((v) => !v)}
              onRunSavedSync={(limitVal) => runSavedImapSync(false, limitVal)}
              onConfigUpdated={(cfg) => {
                setImapConfig(cfg);
                if (!cfg) {
                  setLiveNotice(null);
                  setSyncError("");
                }
              }}
              onSynced={() => setInboxRefreshKey((k) => k + 1)}
            />
          )}
          {activeTab === "inbox" && (
            <InboxList
              refreshKey={inboxRefreshKey}
              imapConnected={Boolean(imapConfig)}
              onInboxChange={() => setInboxRefreshKey((k) => k + 1)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
