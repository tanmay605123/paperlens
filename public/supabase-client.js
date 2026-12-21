/* ==========================================================================
   PaperLens – Shared Supabase Client & Auth Utilities
   Loads public config from /api/config (URL + anon key only).
   Never puts service role key or AI API key in frontend code.
   ========================================================================== */

(() => {
  "use strict";

  const SESSION_STORAGE_KEY = "paperlens-session";

  let configPromise = null;
  let clientPromise = null;
  let resolvePromise = null;

  function readStoredSession() {
    try {
      const raw = localStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.access_token || !parsed.user?.id) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function saveStoredSession(session) {
    if (!session || !session.access_token || !session.user?.id) return;
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    } catch {}
  }

  function clearStoredSession() {
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {}
  }

  async function refreshStoredSession(stored) {
    if (!stored?.refresh_token) return null;
    try {
      const res = await fetch("/api/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: stored.refresh_token }),
      });
      if (!res.ok) {
        clearStoredSession();
        return null;
      }
      const data = await res.json();
      if (data?.session?.access_token) {
        saveStoredSession(data.session);
        return data.session;
      }
      return null;
    } catch {
      return stored;
    }
  }

  function fetchConfig() {
    if (!configPromise) {
      configPromise = fetch("/api/config", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : { supabaseConfigured: false }))
        .catch(() => ({ supabaseConfigured: false }));
    }
    return configPromise;
  }

  async function isConfigured() {
    const cfg = await fetchConfig();
    return Boolean(cfg && cfg.supabaseConfigured && cfg.supabaseUrl && cfg.supabaseAnonKey);
  }

  async function getClient() {
    if (!clientPromise) {
      clientPromise = (async () => {
        const cfg = await fetchConfig();
        if (!cfg || !cfg.supabaseConfigured || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
          return null;
        }
        if (!window.supabase || typeof window.supabase.createClient !== "function") {
          console.error("Supabase browser SDK not loaded.");
          return null;
        }
        return window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
          auth: {
            flowType: "pkce",
            autoRefreshToken: true,
            persistSession: true,
            detectSessionInUrl: true,
          },
        });
      })();
    }
    return clientPromise;
  }

  async function getSession() {
    // 1. Check locally stored session (used by same-origin /api/auth/* & synced from Google OAuth)
    const stored = readStoredSession();
    if (stored) {
      const nowSec = Math.floor(Date.now() / 1000);
      const expiresAt = Number(stored.expires_at || 0);
      if (expiresAt && expiresAt - nowSec < 60) {
        const refreshed = await refreshStoredSession(stored);
        if (refreshed) return refreshed;
      } else {
        return stored;
      }
    }

    // 2. Fallback to Supabase browser client session (e.g., after Google OAuth redirect)
    const client = await getClient();
    if (!client) return null;
    try {
      const { data, error } = await client.auth.getSession();
      if (error || !data?.session) return null;
      saveStoredSession(data.session);
      return data.session;
    } catch {
      return null;
    }
  }

  async function getUser() {
    const session = await getSession();
    return session?.user || null;
  }

  async function getAccessToken() {
    const session = await getSession();
    return session?.access_token || "";
  }

  async function authFetch(url, options = {}) {
    const token = await getAccessToken();
    const headers = new Headers(options.headers || {});
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return fetch(url, { ...options, headers });
  }

  async function signOut(redirectTo = "/") {
    clearStoredSession();
    const client = await getClient();
    if (client) {
      await client.auth.signOut().catch(() => {});
    }
    if (redirectTo) {
      window.location.href = redirectTo;
    }
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim());
  }

  function evaluatePasswordStrength(password) {
    const pw = String(password || "");
    if (!pw) return { score: 0, label: "", level: "empty" };

    let score = 0;
    if (pw.length >= 8) score++;
    if (pw.length >= 12) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;

    if (pw.length < 8) return { score: 1, label: "Too short (min 8 characters)", level: "weak" };
    if (score <= 2) return { score: 2, label: "Weak", level: "weak" };
    if (score === 3) return { score: 3, label: "Fair", level: "fair" };
    if (score === 4) return { score: 4, label: "Good", level: "good" };
    return { score: 5, label: "Strong", level: "strong" };
  }

  function friendlyAuthError(err, fallback = "Something went wrong. Please try again.") {
    const msg = String(err?.message || err || "").toLowerCase();
    if (!msg) return fallback;

    if (msg.includes("invalid login credentials") || msg.includes("wrong password")) {
      return "Incorrect email or password. Please check your details and try again.";
    }
    if (msg.includes("email not confirmed")) {
      return "Please verify your email address before logging in. Check your inbox (and spam folder) for the confirmation link.";
    }
    if (
      msg.includes("already registered") ||
      msg.includes("user already exists") ||
      msg.includes("already been registered")
    ) {
      return "An account with this email is already registered. Try logging in instead.";
    }
    if (msg.includes("password should be at least") || msg.includes("weak password")) {
      return "Please choose a stronger password (at least 8 characters).";
    }
    if (msg.includes("rate limit") || msg.includes("too many requests") || msg.includes("over_email_send_rate_limit")) {
      return "Too many attempts right now. Please wait a few minutes and try again.";
    }
    if (
      msg.includes("failed to fetch") ||
      msg.includes("networkerror") ||
      msg.includes("network request failed") ||
      msg.includes("load failed")
    ) {
      return "Network error. Please check your internet connection and try again.";
    }
    if (
      msg.includes("provider is not enabled") ||
      msg.includes("unsupported provider") ||
      (msg.includes("provider") && msg.includes("disabled"))
    ) {
      return "Google sign-in is not enabled yet in Supabase Authentication → Providers → Google. Please use email and password for now.";
    }
    if (msg.includes("same password") || msg.includes("different from the old password")) {
      return "Please choose a new password that is different from your current password.";
    }
    if (msg.includes("expired") || msg.includes("invalid token") || msg.includes("otp_expired")) {
      return "This link has expired or is invalid. Please request a new one.";
    }

    return String(err?.message || fallback);
  }

  function getInitials(name, email) {
    const cleanName = String(name || "").trim();
    if (cleanName) {
      const parts = cleanName.split(/\s+/).filter(Boolean);
      if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
      return cleanName.slice(0, 2).toUpperCase();
    }
    const cleanEmail = String(email || "").trim();
    return cleanEmail ? cleanEmail.slice(0, 2).toUpperCase() : "PL";
  }

  function getDisplayName(user, profileName) {
    return (
      String(profileName || "").trim() ||
      String(user?.user_metadata?.full_name || user?.user_metadata?.name || "").trim() ||
      String(user?.email || "").split("@")[0] ||
      "Researcher"
    );
  }

  async function fetchProfile(user) {
    if (!user?.id) return null;
    try {
      const res = await authFetch("/api/profile", { cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.profile || null;
    } catch {
      return null;
    }
  }

  function hasAuthCallbackInUrl() {
    const search = window.location.search || "";
    const hash = window.location.hash || "";
    return (
      /[?&](code|token_hash|type)=/.test(search) ||
      /[#&](access_token|refresh_token|type=recovery)=?/.test(hash)
    );
  }

  function getAuthErrorFromUrl() {
    const readParams = (raw) => {
      try {
        return new URLSearchParams(raw);
      } catch {
        return new URLSearchParams();
      }
    };
    const sp = readParams(window.location.search || "");
    const hp = readParams((window.location.hash || "").replace(/^#/, ""));
    const rawDesc =
      sp.get("error_description") ||
      hp.get("error_description") ||
      sp.get("auth_error") ||
      sp.get("error") ||
      hp.get("error") ||
      "";
    if (!rawDesc) return "";
    return rawDesc.replace(/\+/g, " ").trim();
  }

  function cleanAuthParamsFromUrl() {
    try {
      const url = new URL(window.location.href);
      ["code", "state", "error", "error_code", "error_description", "auth_error"].forEach((k) =>
        url.searchParams.delete(k)
      );
      if (/[#&](access_token|refresh_token|expires_in|expires_at|token_type|error|error_code|error_description)=/.test(url.hash || "")) {
        url.hash = "";
      }
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    } catch {}
  }

  // Wait safely for Supabase's automatic PKCE / hash URL session exchange to complete
  // (shared promise so concurrent callers never race or double-exchange a single-use code).
  async function resolveSession(timeoutMs = 6000) {
    if (resolvePromise) return resolvePromise;

    resolvePromise = (async () => {
      const client = await getClient();
      if (!client) return { session: null, error: null };

      const urlErr = getAuthErrorFromUrl();
      if (urlErr) {
        return { session: null, error: urlErr };
      }

      const hadCallback = hasAuthCallbackInUrl();
      if (!hadCallback) {
        const session = await getSession();
        return { session, error: null };
      }

      // Active OAuth / email verification callback: wait for detectSessionInUrl exchange
      return await new Promise((resolve) => {
        let settled = false;
        let timer = null;
        let subscription = null;

        const finish = (session, errMsg = null) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (subscription) subscription.unsubscribe();
          if (session) {
            saveStoredSession(session);
            cleanAuthParamsFromUrl();
          }
          resolve({ session, error: errMsg });
        };

        const { data: listener } = client.auth.onAuthStateChange((event, session) => {
          if ((event === "SIGNED_IN" || event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") && session) {
            finish(session, null);
          }
        });
        subscription = listener?.subscription || null;

        client.auth
          .getSession()
          .then(({ data, error }) => {
            if (error) {
              finish(null, error.message);
            } else if (data?.session) {
              finish(data.session, null);
            }
          })
          .catch(() => {});

        timer = setTimeout(async () => {
          const { data } = await client.auth.getSession().catch(() => ({ data: null }));
          if (data?.session) {
            finish(data.session, null);
          } else {
            const lateErr = getAuthErrorFromUrl();
            finish(
              null,
              lateErr || "Sign-in could not be completed. Please try logging in again."
            );
          }
        }, timeoutMs);
      });
    })();

    try {
      return await resolvePromise;
    } finally {
      // Allow future calls (e.g. after signOut or token refresh) to re-check cleanly
      resolvePromise = null;
    }
  }

  async function safeNextUrl(defaultUrl = "/dashboard") {
    try {
      const params = new URLSearchParams(window.location.search);
      const next = params.get("next") || "";
      if (next.startsWith("/") && !next.startsWith("//") && !next.includes("\\")) {
        return next;
      }
    } catch {}
    return defaultUrl;
  }

  // Render header auth controls (Login/Sign up for guests; avatar, Dashboard, Logout for signed-in users)
  async function renderHeaderAuth(containerId = "headerAuth") {
    const container = document.getElementById(containerId);
    if (!container) return null;

    const configured = await isConfigured();
    const resolved = configured ? await resolveSession(6000) : { session: null };
    const session = resolved.session;
    const user = session?.user || null;

    container.textContent = "";

    if (user) {
      const profile = await fetchProfile(user);
      const displayName = getDisplayName(user, profile?.full_name);

      const wrap = document.createElement("div");
      wrap.className = "header-user";

      const avatarLink = document.createElement("a");
      avatarLink.href = "/dashboard";
      avatarLink.className = "header-avatar-link";
      avatarLink.title = `${displayName} — Go to Dashboard`;
      avatarLink.setAttribute("aria-label", `${displayName} — Go to Dashboard`);

      const avatar = document.createElement("span");
      avatar.className = "user-avatar";
      avatar.textContent = getInitials(displayName, user.email);
      avatarLink.appendChild(avatar);

      const dashLink = document.createElement("a");
      dashLink.href = "/dashboard";
      dashLink.className = "btn btn-ghost btn-sm header-dash-btn";
      dashLink.textContent = "Dashboard";

      const logoutBtn = document.createElement("button");
      logoutBtn.type = "button";
      logoutBtn.className = "btn btn-secondary btn-sm header-logout-btn";
      logoutBtn.textContent = "Log out";
      logoutBtn.addEventListener("click", async () => {
        logoutBtn.disabled = true;
        logoutBtn.textContent = "Logging out...";
        await signOut("/");
      });

      wrap.append(avatarLink, dashLink, logoutBtn);
      container.appendChild(wrap);
      return { user, profile };
    }

    const guestWrap = document.createElement("div");
    guestWrap.className = "header-guest";

    const loginLink = document.createElement("a");
    loginLink.href = "/login";
    loginLink.className = "btn btn-ghost btn-sm";
    loginLink.textContent = "Log in";

    const signupLink = document.createElement("a");
    signupLink.href = "/signup";
    signupLink.className = "btn btn-primary btn-sm";
    signupLink.textContent = "Sign up";

    guestWrap.append(loginLink, signupLink);
    container.appendChild(guestWrap);
    return null;
  }

  // Theme toggle shared on secondary pages (auth, dashboard, privacy, terms)
  function bindThemeToggle() {
    const toggle = document.getElementById("themeToggle");
    const label = document.getElementById("themeLabel");
    if (!toggle) return;

    const sync = () => {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      if (label) label.textContent = isDark ? "Light" : "Dark";
      toggle.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
    };

    toggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      const next = current === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("paperlens-theme", next);
      } catch {}
      sync();
    });
    sync();
  }

  // Password visibility toggle helper (usable on auth pages & dashboard settings)
  function bindPasswordToggles(root = document) {
    root.querySelectorAll("[data-toggle-password]").forEach((btn) => {
      if (btn.dataset.bound === "1") return;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        const targetId = btn.getAttribute("data-toggle-password");
        const input = document.getElementById(targetId);
        if (!input) return;
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        btn.setAttribute("aria-pressed", String(!showing));
        btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
        btn.textContent = showing ? "Show" : "Hide";
      });
    });
  }

  // Live password strength indicator helper
  function bindPasswordStrength(inputId, meterId, labelId) {
    const input = document.getElementById(inputId);
    const meter = document.getElementById(meterId);
    const label = document.getElementById(labelId);
    if (!input || !meter || !label) return;

    const update = () => {
      const res = evaluatePasswordStrength(input.value);
      meter.setAttribute("data-level", res.level);
      const bar = meter.querySelector(".strength-fill");
      if (bar) {
        const pct = res.score === 0 ? 0 : Math.min(100, res.score * 20);
        bar.style.width = `${pct}%`;
      }
      label.textContent = res.label;
    };

    input.addEventListener("input", update);
    update();
  }

  // Listen for auth state changes across tabs (only when configured)
  async function initThemeAndHeader() {
    bindThemeToggle();
    bindPasswordToggles();

    // If an OAuth callback (e.g., Google) lands on "/" instead of "/dashboard",
    // finish exchanging the PKCE code and send the user straight to their dashboard.
    const path = window.location.pathname || "/";
    if (path === "/" && (hasAuthCallbackInUrl() || getAuthErrorFromUrl())) {
      const configured = await isConfigured();
      if (configured) {
        const { session, error } = await resolveSession(6000);
        if (session?.user) {
          window.location.replace("/dashboard");
          return;
        }
        if (error) {
          window.location.replace(`/login?auth_error=${encodeURIComponent(error)}`);
          return;
        }
      }
    }

    if (document.getElementById("headerAuth")) {
      renderHeaderAuth("headerAuth");
    }
  }

  window.PaperLensAuth = {
    fetchConfig,
    isConfigured,
    getClient,
    getSession,
    saveSession: saveStoredSession,
    clearSession: clearStoredSession,
    resolveSession,
    hasAuthCallbackInUrl,
    getAuthErrorFromUrl,
    cleanAuthParamsFromUrl,
    getUser,
    getAccessToken,
    authFetch,
    signOut,
    fetchProfile,
    getInitials,
    getDisplayName,
    isValidEmail,
    evaluatePasswordStrength,
    friendlyAuthError,
    safeNextUrl,
    renderHeaderAuth,
    bindThemeToggle,
    bindPasswordToggles,
    bindPasswordStrength,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initThemeAndHeader);
  } else {
    initThemeAndHeader();
  }
})();
