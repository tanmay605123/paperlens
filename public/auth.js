/* ==========================================================================
   PaperLens – Auth Pages Controller (/signup, /login, /forgot-password, /reset-password)
   ========================================================================== */

(() => {
  "use strict";

  const Auth = window.PaperLensAuth;
  if (!Auth) return;

  const page = document.body.getAttribute("data-auth-page") || "";

  function showAlert(id, message, type = "error") {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = `alert alert-${type}`;
    el.textContent = message;
    el.hidden = false;
  }

  function clearAlert(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = "";
    el.hidden = true;
  }

  function setButtonLoading(btn, isLoading, loadingText, defaultText) {
    if (!btn) return;
    btn.disabled = isLoading;
    btn.setAttribute("aria-busy", String(isLoading));
    btn.textContent = isLoading ? loadingText : defaultText;
  }

  async function ensureConfiguredBanner() {
    const configured = await Auth.isConfigured();
    if (!configured) {
      showAlert(
        "authAlert",
        "Accounts are not configured yet. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to your environment variables and redeploy.",
        "warning"
      );
    }
    return configured;
  }

  function bindGoogleButton(btnId) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.addEventListener("click", async () => {
      if (btn.disabled) return;
      clearAlert("authAlert");
      const defaultText = btn.dataset.defaultText || btn.textContent.trim();
      btn.dataset.defaultText = defaultText;

      const client = await Auth.getClient();
      if (!client) {
        showAlert("authAlert", "Supabase is not configured yet.", "warning");
        return;
      }

      setButtonLoading(btn, true, "Redirecting to Google...", defaultText);
      try {
        const nextUrl = await Auth.safeNextUrl("/dashboard");
        const { error } = await client.auth.signInWithOAuth({
          provider: "google",
          options: {
            redirectTo: `${window.location.origin}${nextUrl}`,
          },
        });
        if (error) throw error;
      } catch (err) {
        showAlert("authAlert", Auth.friendlyAuthError(err, "Could not start Google sign-in."));
        setButtonLoading(btn, false, "", defaultText);
      }
    });
  }

  async function redirectIfSignedIn() {
    const { session, error } = await Auth.resolveSession(6000);
    if (error) {
      showAlert("authAlert", Auth.friendlyAuthError(error, "Sign-in failed. Please try again."));
      Auth.cleanAuthParamsFromUrl();
      return false;
    }
    if (session?.user) {
      const nextUrl = await Auth.safeNextUrl("/dashboard");
      window.location.replace(nextUrl);
      return true;
    }
    return false;
  }

  async function initSignup() {
    await ensureConfiguredBanner();
    if (await redirectIfSignedIn()) return;

    Auth.bindPasswordStrength("password", "passwordStrength", "passwordStrengthLabel");
    bindGoogleButton("googleAuthBtn");

    const form = document.getElementById("signupForm");
    const submitBtn = document.getElementById("signupSubmitBtn");
    if (!form) return;

    let submitting = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (submitting) return;
      clearAlert("authAlert");

      const fullName = (document.getElementById("fullName")?.value || "").trim();
      const email = (document.getElementById("email")?.value || "").trim().toLowerCase();
      const password = document.getElementById("password")?.value || "";
      const confirmPassword = document.getElementById("confirmPassword")?.value || "";

      if (fullName.length < 2) {
        showAlert("authAlert", "Please enter your full name (at least 2 characters).");
        document.getElementById("fullName")?.focus();
        return;
      }
      if (!Auth.isValidEmail(email)) {
        showAlert("authAlert", "Please enter a valid email address.");
        document.getElementById("email")?.focus();
        return;
      }
      if (password.length < 8) {
        showAlert("authAlert", "Password must be at least 8 characters long.");
        document.getElementById("password")?.focus();
        return;
      }
      if (password !== confirmPassword) {
        showAlert("authAlert", "Passwords do not match. Please re-enter them.");
        document.getElementById("confirmPassword")?.focus();
        return;
      }

      submitting = true;
      setButtonLoading(submitBtn, true, "Creating account...", "Create account");

      try {
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fullName, email, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || "Could not create your account. Please try again.");
        }

        if (data?.session?.access_token) {
          Auth.saveSession(data.session);
          const nextUrl = await Auth.safeNextUrl("/dashboard");
          window.location.href = nextUrl;
          return;
        }

        form.reset();
        showAlert(
          "authAlert",
          data?.message || "Account created! Please log in to continue.",
          "success"
        );
      } catch (err) {
        showAlert("authAlert", Auth.friendlyAuthError(err, "Could not create your account. Please try again."));
      } finally {
        submitting = false;
        setButtonLoading(submitBtn, false, "", "Create account");
      }
    });
  }

  async function initLogin() {
    await ensureConfiguredBanner();

    const params = new URLSearchParams(window.location.search);
    const urlError = Auth.getAuthErrorFromUrl();
    if (urlError) {
      showAlert("authAlert", Auth.friendlyAuthError(urlError, "Sign-in failed. Please try again."));
      Auth.cleanAuthParamsFromUrl();
    } else if (params.get("verified") === "1") {
      showAlert("authAlert", "Email verified! You can now log in to your PaperLens account.", "success");
    } else if (params.get("reset") === "1") {
      showAlert("authAlert", "Your password has been updated. Please log in with your new password.", "success");
    } else if (params.get("deleted") === "1") {
      showAlert("authAlert", "Your account and all saved data have been deleted.", "success");
    }

    if (await redirectIfSignedIn()) return;

    bindGoogleButton("googleAuthBtn");

    const form = document.getElementById("loginForm");
    const submitBtn = document.getElementById("loginSubmitBtn");
    if (!form) return;

    let submitting = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (submitting) return;
      clearAlert("authAlert");

      const email = (document.getElementById("email")?.value || "").trim().toLowerCase();
      const password = document.getElementById("password")?.value || "";

      if (!Auth.isValidEmail(email)) {
        showAlert("authAlert", "Please enter a valid email address.");
        document.getElementById("email")?.focus();
        return;
      }
      if (!password) {
        showAlert("authAlert", "Please enter your password.");
        document.getElementById("password")?.focus();
        return;
      }

      submitting = true;
      setButtonLoading(submitBtn, true, "Logging in...", "Log in");

      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || "Incorrect email or password. Please try again.");
        }
        if (!data?.session?.access_token) {
          throw new Error("Could not establish session. Please try again.");
        }

        Auth.saveSession(data.session);
        const nextUrl = await Auth.safeNextUrl("/dashboard");
        window.location.href = nextUrl;
      } catch (err) {
        showAlert("authAlert", Auth.friendlyAuthError(err, "Could not log in. Please check your credentials."));
      } finally {
        submitting = false;
        setButtonLoading(submitBtn, false, "", "Log in");
      }
    });
  }

  async function initForgotPassword() {
    await ensureConfiguredBanner();

    const form = document.getElementById("forgotForm");
    const submitBtn = document.getElementById("forgotSubmitBtn");
    if (!form) return;

    let submitting = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (submitting) return;
      clearAlert("authAlert");

      const email = (document.getElementById("email")?.value || "").trim().toLowerCase();
      if (!Auth.isValidEmail(email)) {
        showAlert("authAlert", "Please enter a valid email address.");
        document.getElementById("email")?.focus();
        return;
      }

      submitting = true;
      setButtonLoading(submitBtn, true, "Sending reset link...", "Send reset link");

      try {
        const res = await fetch("/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || "Could not send reset email. Please try again.");
        }

        form.reset();
        showAlert(
          "authAlert",
          data?.message ||
            `If an account exists for ${email}, we sent a password reset link. Please check your inbox and spam folder.`,
          "success"
        );
      } catch (err) {
        showAlert("authAlert", Auth.friendlyAuthError(err, "Could not send reset email. Please try again."));
      } finally {
        submitting = false;
        setButtonLoading(submitBtn, false, "", "Send reset link");
      }
    });
  }

  async function initResetPassword() {
    const configured = await ensureConfiguredBanner();
    Auth.bindPasswordStrength("newPassword", "passwordStrength", "passwordStrengthLabel");

    const form = document.getElementById("resetForm");
    const submitBtn = document.getElementById("resetSubmitBtn");
    if (!form || !configured) return;

    const client = await Auth.getClient();
    if (!client) return;

    // Wait briefly for Supabase PKCE / recovery URL exchange to establish session
    let hasRecoverySession = false;
    const checkSession = async () => {
      const { data } = await client.auth.getSession();
      return Boolean(data?.session);
    };

    client.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || session) {
        hasRecoverySession = true;
        clearAlert("authAlert");
      }
    });

    hasRecoverySession = await checkSession();
    if (!hasRecoverySession) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      hasRecoverySession = await checkSession();
    }

    if (!hasRecoverySession) {
      showAlert(
        "authAlert",
        "Your password reset link is missing, invalid, or expired. Please request a new reset link from the Forgot Password page.",
        "warning"
      );
    }

    let submitting = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (submitting) return;
      clearAlert("authAlert");

      const newPassword = document.getElementById("newPassword")?.value || "";
      const confirmPassword = document.getElementById("confirmPassword")?.value || "";

      if (newPassword.length < 8) {
        showAlert("authAlert", "Password must be at least 8 characters long.");
        document.getElementById("newPassword")?.focus();
        return;
      }
      if (newPassword !== confirmPassword) {
        showAlert("authAlert", "Passwords do not match.");
        document.getElementById("confirmPassword")?.focus();
        return;
      }

      const activeSession = await checkSession();
      if (!activeSession) {
        showAlert("authAlert", "Your reset session has expired. Please request a new password reset link.");
        return;
      }

      submitting = true;
      setButtonLoading(submitBtn, true, "Updating password...", "Update password");

      try {
        const res = await Auth.authFetch("/api/auth/update-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: newPassword }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || "Could not update your password. Please try again.");
        }

        await Auth.signOut("/login?reset=1");
      } catch (err) {
        showAlert("authAlert", Auth.friendlyAuthError(err, "Could not update your password. Please try again."));
      } finally {
        submitting = false;
        setButtonLoading(submitBtn, false, "", "Update password");
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (page === "signup") initSignup();
    else if (page === "login") initLogin();
    else if (page === "forgot-password") initForgotPassword();
    else if (page === "reset-password") initResetPassword();
  });
})();
