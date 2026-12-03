import React, { useState } from "react";
import { api, setStoredToken } from "../api";
import { CpuIcon, LockIcon } from "./Icons";

export default function AuthView({ onAuthenticated, backendOnline, modelMetrics }) {
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const accuracyText = modelMetrics?.accuracy ? `${modelMetrics.accuracy}%` : "95.74%";
  const precisionText = modelMetrics?.precision ? `${modelMetrics.precision}%` : "95.97%";
  const datasetText = modelMetrics?.total_samples
    ? modelMetrics.total_samples.toLocaleString()
    : "195,101";

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const data =
        mode === "login"
          ? await api.login(email, password)
          : await api.register(name, email, password);
      setStoredToken(data.token);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function fillDemo() {
    setMode("login");
    setError("");
    setEmail("user@mailguard.com");
    setPassword("user123");
  }

  return (
    <div className="split-auth-shell">
      {/* Left Pastel Editorial Canvas */}
      <section className="split-auth-left">
        <div className="brand-lockup">
          <span className="brand-wordmark">Email Spam Detection</span>
        </div>

        <div className="hero-content">
          <div className="eyebrow-tag">
            <CpuIcon size={14} />
            <span>ML Threat Intelligence</span>
          </div>

          <h1 className="editorial-title">
            Stop <span className="gradient-text">SPAM &amp; Phishing</span> before it reaches your inbox.
          </h1>
          <p className="editorial-sub">
            An open real-time classification pipeline powered by Regex + NLTK preprocessing,
            TF-IDF feature extraction, and Multinomial Naive Bayes.
          </p>

          <div className="hairline-stats">
            <div className="h-stat">
              <strong>{accuracyText}</strong>
              <span>Test Accuracy</span>
            </div>
            <div className="h-divider" />
            <div className="h-stat">
              <strong>{precisionText}</strong>
              <span>Spam Precision</span>
            </div>
            <div className="h-divider" />
            <div className="h-stat">
              <strong>{datasetText}</strong>
              <span>Dataset Mails (80/20)</span>
            </div>
          </div>

          <div className="vertical-mini-flow">
            <div className="vm-step">
              <span className="vm-dot" />
              <span>Incoming Mail → Regex &amp; NLTK Cleaning</span>
            </div>
            <div className="vm-step">
              <span className="vm-dot" />
              <span>TF-IDF Vectorizer → Multinomial Naive Bayes</span>
            </div>
            <div className="vm-step">
              <span className="vm-dot accent" />
              <span>Instant Verdict: SPAM or HAM + Confidence</span>
            </div>
          </div>
        </div>

        <div className="split-auth-footer">
          <div className={`status-pill ${backendOnline ? "online" : "offline"}`}>
            <span className="dot" />
            {backendOnline ? "Flask Backend Connected" : "Backend Offline (run python backend.py)"}
          </div>
        </div>
      </section>

      {/* Right Full-Height Pure White Auth Surface */}
      <section className="split-auth-right">
        <div className="auth-form-pane">
          <div className="auth-pane-header">
            <h2>{mode === "login" ? "Sign in to workspace" : "Create your account"}</h2>
            <p className="muted">
              {mode === "login"
                ? "Enter your credentials to receive a signed JWT session."
                : "Register a standard user account with protected inbox access."}
            </p>
          </div>

          <div className="underline-tabs">
            <button
              type="button"
              className={`u-tab ${mode === "login" ? "active" : ""}`}
              onClick={() => {
                setMode("login");
                setError("");
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={`u-tab ${mode === "register" ? "active" : ""}`}
              onClick={() => {
                setMode("register");
                setError("");
              }}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="form-stack">
            {mode === "register" && (
              <label className="line-field">
                <span>Full Name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Johnson"
                  required
                />
              </label>
            )}

            <label className="line-field">
              <span>Email Address</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@mailguard.com"
                required
              />
            </label>

            <label className="line-field">
              <span>Password</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
              />
            </label>

            {error && <div className="alert error">{error}</div>}

            <button type="submit" className="btn primary full-width" disabled={loading}>
              <LockIcon size={16} />
              <span>
                {loading
                  ? "Authenticating..."
                  : mode === "login"
                  ? "Continue to Scanner"
                  : "Register & Continue"}
              </span>
            </button>
          </form>

          <div className="demo-strip">
            <span className="demo-label">Quick Demo Account:</span>
            <div className="demo-pills">
              <button type="button" className="pill-action" onClick={fillDemo}>
                Fill Demo User
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
