const API_BASE =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "/api" : "http://localhost:5000/api");

export function getStoredToken() {
  return localStorage.getItem("mailguard_token");
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem("mailguard_token", token);
  } else {
    localStorage.removeItem("mailguard_token");
  }
}

async function apiRequest(path, options = {}) {
  const token = getStoredToken();
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

export const api = {
  health: () => apiRequest("/health"),
  login: (email, password) =>
    apiRequest("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  register: (name, email, password) =>
    apiRequest("/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    }),
  forgotPassword: (email) =>
    apiRequest("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  verifyResetToken: (payload) =>
    apiRequest("/auth/verify-reset-token", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  resetPassword: (payload) =>
    apiRequest("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  me: () => apiRequest("/auth/me"),
  checkIncomingMail: (sender, subject, body) =>
    apiRequest("/emails/incoming", {
      method: "POST",
      body: JSON.stringify({ sender, subject, body }),
    }),
  syncImap: (payload = {}) =>
    apiRequest("/emails/sync-imap", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getImapConfig: () => apiRequest("/emails/imap-config"),
  deleteImapConfig: () =>
    apiRequest("/emails/imap-config", {
      method: "DELETE",
    }),
  listEmails: (filter = "all") => apiRequest(`/emails?filter=${filter}`),
  deleteEmail: (id) =>
    apiRequest(`/emails/${id}`, {
      method: "DELETE",
    }),
};
