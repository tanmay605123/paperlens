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

      const client = await Auth.getClient();
      if (!client) {
        showAlert("authAlert", "Supabase is not configured yet.", "warning");
        return;
      }

      submitting = true;
      setButtonLoading(submitBtn, true, "Creating account...", "Create account");

      try {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName },
            emailRedirectTo: `${window.location.origin}/login?verified=1`,
          },
        });

        if (error) throw error;

        // Supabase returns identities: [] if the email is already registered (when email confirm is on)
        if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          showAlert("authAlert", "An account with this email is already registered. Try logging in instead.");
          return;
        }

        // Enforce email verification before first login: sign out if session was created unexpectedly
        if (data?.session && !data?.user?.email_confirmed_at) {
          await client.auth.signOut().catch(() => {});
        } else if (data?.session && data?.user?.email_confirmed_at) {
          // If email is already confirmed (e.g., auto-confirm enabled), send directly to dashboard
          const nextUrl = await Auth.safeNextUrl("/dashboard");
          window.location.href = nextUrl;
          return;
        }

        form.reset();
        const meter = document.getElementById("passwordStrength");
        if (meter) meter.setAttribute("data-level", "empty");
        const bar = meter?.querySelector(".strength-fill");
        if (bar) bar.style.width = "0%";
        const strengthLabel = document.getElementById("passwordStrengthLabel");
        if (strengthLabel) strengthLabel.textContent = "";

        showAlert(
          "authAlert",
          `Account created! We sent a verification link to ${email}. Please verify your email before logging in.`,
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

      const client = await Auth.getClient();
      if (!client) {
        showAlert("authAlert", "Supabase is not configured yet.", "warning");
        return;
      }

      submitting = true;
      setButtonLoading(submitBtn, true, "Logging in...", "Log in");

      try {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;

        if (!data?.user?.email_confirmed_at) {
          await client.auth.signOut().catch(() => {});
          showAlert(
            "authAlert",
            "Please verify your email address before your first login. Check your inbox (and spam folder) for the link."
          );
          return;
        }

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

      const client = await Auth.getClient();
      if (!client) {
        showAlert("authAlert", "Supabase is not configured yet.", "warning");
        return;
      }

      submitting = true;
      setButtonLoading(submitBtn, true, "Sending reset link...", "Send reset link");

      try {
        const { error } = await client.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;

        form.reset();
        showAlert(
          "authAlert",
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
        const { error } = await client.auth.updateUser({ password: newPassword });
        if (error) throw error;

        await client.auth.signOut().catch(() => {});
        window.location.href = "/login?reset=1";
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
