import React, { useState } from "react";
import { api, setStoredToken } from "../api";
import { CpuIcon, LockIcon } from "./Icons";

export default function AuthView({ onAuthenticated, backendOnline, modelMetrics }) {
  const [mode, setMode] = useState("login");
  const [resetStep, setResetStep] = useState("request");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [devPreview, setDevPreview] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const accuracyText = modelMetrics?.accuracy ? `${modelMetrics.accuracy}%` : "95.74%";
  const precisionText = modelMetrics?.precision ? `${modelMetrics.precision}%` : "95.97%";
  const datasetText = modelMetrics?.total_samples
    ? modelMetrics.total_samples.toLocaleString()
    : "195,101";

  function switchMode(nextMode) {
    setMode(nextMode);
    setError("");
    setNotice("");
    if (nextMode === "forgot") {
      setResetStep("request");
      setResetCode("");
      setNewPassword("");
      setConfirmPassword("");
      setDevPreview(null);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setNotice("");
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

  async function handleRequestReset(e) {
    e.preventDefault();
    setError("");
    setNotice("");
    setDevPreview(null);
    setLoading(true);
    try {
      const data = await api.forgotPassword(email.trim());
      if (data?.dev_preview) {
        setDevPreview(data.dev_preview);
      }
      setNotice(
        data?.message ||
          "If that email is registered, a 6-digit reset code has been sent."
      );
      setResetStep("verify");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyResetCode(e) {
    e.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);
    try {
      await api.verifyResetToken({
        email: email.trim(),
        code: resetCode.trim(),
      });
      setNotice("Code verified. Enter your new password below.");
      setResetStep("reset");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword(e) {
    e.preventDefault();
    setError("");
    setNotice("");
    if (newPassword.length < 4) {
      setError("New password must be at least 4 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      await api.resetPassword({
        email: email.trim(),
        code: resetCode.trim(),
        new_password: newPassword,
      });
      setPassword("");
      setResetCode("");
      setNewPassword("");
      setConfirmPassword("");
      setDevPreview(null);
      setMode("login");
      setNotice("Password reset successful. Sign in with your new password.");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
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
            <h2>
              {mode === "login"
                ? "Sign in to workspace"
                : mode === "register"
                ? "Create your account"
                : "Reset your password"}
            </h2>
            <p className="muted">
              {mode === "login"
                ? "Enter your credentials to receive a signed JWT session."
                : mode === "register"
                ? "Register a standard user account with protected inbox access."
                : resetStep === "request"
                ? "Enter your account email to receive a 6-digit verification code."
                : resetStep === "verify"
                ? "Enter the 6-digit reset code sent to your email."
                : "Choose a new password (minimum 4 characters)."}
            </p>
          </div>

          {mode !== "forgot" ? (
            <>
              <div className="underline-tabs">
                <button
                  type="button"
                  className={`u-tab ${mode === "login" ? "active" : ""}`}
                  onClick={() => switchMode("login")}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  className={`u-tab ${mode === "register" ? "active" : ""}`}
                  onClick={() => switchMode("register")}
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

                {mode === "login" && (
                  <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "-6px" }}>
                    <button
                      type="button"
                      className="pill-action"
                      onClick={() => switchMode("forgot")}
                    >
                      Forgot password?
                    </button>
                  </div>
                )}

                {notice && <div className="alert success">{notice}</div>}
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
            </>
          ) : (
            <div className="form-stack">
              {resetStep === "request" && (
                <form onSubmit={handleRequestReset} className="form-stack">
                  <label className="line-field">
                    <span>Registered Email Address</span>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@mailguard.com"
                      required
                    />
                  </label>

                  {error && <div className="alert error">{error}</div>}

                  <button type="submit" className="btn primary full-width" disabled={loading}>
                    <LockIcon size={16} />
                    <span>{loading ? "Sending Code..." : "Send Reset Code"}</span>
                  </button>
                </form>
              )}

              {resetStep === "verify" && (
                <form onSubmit={handleVerifyResetCode} className="form-stack">
                  <label className="line-field">
                    <span>Email Address</span>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </label>

                  <label className="line-field">
                    <span>6-Digit Reset Code</span>
                    <input
                      type="text"
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value)}
                      placeholder="123456"
                      maxLength={6}
                      required
                    />
                  </label>

                  {notice && <div className="alert success">{notice}</div>}
                  {devPreview?.code && (
                    <div className="alert success">
                      Dev Preview Code: <strong>{devPreview.code}</strong>
                    </div>
                  )}
                  {error && <div className="alert error">{error}</div>}

                  <button type="submit" className="btn primary full-width" disabled={loading}>
                    <LockIcon size={16} />
                    <span>{loading ? "Verifying..." : "Verify Code"}</span>
                  </button>

                  <button
                    type="button"
                    className="btn ghost full-width"
                    onClick={handleRequestReset}
                    disabled={loading}
                  >
                    Resend Code
                  </button>
                </form>
              )}

              {resetStep === "reset" && (
                <form onSubmit={handleResetPassword} className="form-stack">
                  <label className="line-field">
                    <span>New Password</span>
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Minimum 4 characters"
                      minLength={4}
                      required
                    />
                  </label>

                  <label className="line-field">
                    <span>Confirm New Password</span>
                    <input
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      minLength={4}
                      required
                    />
                  </label>

                  {notice && <div className="alert success">{notice}</div>}
                  {error && <div className="alert error">{error}</div>}

                  <button type="submit" className="btn primary full-width" disabled={loading}>
                    <LockIcon size={16} />
                    <span>{loading ? "Updating Password..." : "Reset Password"}</span>
                  </button>
                </form>
              )}

              <button
                type="button"
                className="btn ghost full-width"
                onClick={() => switchMode("login")}
              >
                Back to Sign In
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
