# PaperLens – Supabase Setup & Launch Checklist

## 1. Run the Database SQL

1. Create a Supabase project at [supabase.com](https://supabase.com).
2. Open **SQL Editor → New query**.
3. Paste the entire contents of [supabase/schema.sql](supabase/schema.sql) and click **Run**.
   This creates:
   - `public.profiles` and `public.comparisons`
   - Index `comparisons_user_id_created_at_idx`
   - `on_auth_user_created` trigger (`handle_new_user`)
   - Least-privilege `GRANT`s and strict RLS policies (`TO authenticated`, `(select auth.uid()) = ...`)

## 2. Vercel Environment Variables (names only)

Add these in **Vercel → Project Settings → Environment Variables** (and in local `.env` for development):

- `API_KEY` *(existing Gemini key — backend only)*
- `GEMINI_MODEL` *(optional — defaults to `gemini-3.5-flash-lite`)*
- `SUPABASE_URL` *(e.g. `https://sbnaeeakyxtnfcqdtwsb.supabase.co`)*
- `SUPABASE_PUBLISHABLE_KEY` *(public publishable key — also supports legacy `SUPABASE_ANON_KEY`)*
- `SUPABASE_JWKS_URL` *(e.g. `https://sbnaeeakyxtnfcqdtwsb.supabase.co/auth/v1/.well-known/jwks.json`)*
- `SUPABASE_SECRET_KEY` *(backend only — used exclusively by `POST /api/account/delete`; also supports legacy `SUPABASE_SERVICE_ROLE_KEY`)*
- `COOKIE_SECRET` *(optional random string for signing the guest one-time trial cookie)*

> **Security:** Never put `SUPABASE_SECRET_KEY` or `API_KEY` in any frontend file. Only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are served to the browser via `GET /api/config`.

## 3. CSP in `vercel.json`

`vercel.json`'s `Content-Security-Policy` `connect-src` directive is already configured for `https://sbnaeeakyxtnfcqdtwsb.supabase.co`.

## 4. Supabase Auth Settings

In **Supabase Dashboard → Authentication**:

1. **URL Configuration:**
   - **Site URL:** `https://paperlens-one.vercel.app`
   - **Redirect URLs:**
     - `https://paperlens-one.vercel.app/login?verified=1`
     - `https://paperlens-one.vercel.app/reset-password`
     - `https://paperlens-one.vercel.app/dashboard`
     - *(For local testing also add `http://localhost:3000/login?verified=1`, `http://localhost:3000/reset-password`, `http://localhost:3000/dashboard`.)*
2. **Email Provider (Sign In / Providers → Email):**
   - Enable **Confirm email** so users must verify their email before their first login.
   - Set minimum password length to **8**.
3. **Google Login (Optional — Sign In / Providers → Google):**
   - In [Google Cloud Console](https://console.cloud.google.com/apis/credentials), create an **OAuth 2.0 Client ID** (Web application).
   - Add Authorized JavaScript Origin: `https://paperlens-one.vercel.app`
   - Add Authorized Redirect URI: `https://<project>.supabase.co/auth/v1/callback` (shown directly in Supabase's Google provider settings).
   - Copy the Client ID and Client Secret into **Supabase → Authentication → Providers → Google**, toggle **Enabled**, and save.

## 5. Redeploy

After setting the environment variables and updating `https://<project>.supabase.co` in `vercel.json`:

1. Commit and push to `main` (or run `vercel --prod`).
2. Verify `GET https://paperlens-one.vercel.app/api/health` returns `"supabaseConfigured": true`.

## 6. Test Checklist

- [ ] **Guest trial:** Open `/` in an incognito window → compare 2 papers once → verify result renders with a Sign up prompt. Try comparing a 2nd time → verify it asks you to sign up/log in (`403 AUTH_REQUIRED`).
- [ ] **Signup validation:** Test invalid email, < 8 char password, mismatched confirm password, and show/hide toggles on `/signup`.
- [ ] **Email verification:** Sign up with a real email → confirm you cannot log in before clicking the verification link → click link → lands on `/login?verified=1`.
- [ ] **Login & Password Reset:** Log in → test `/forgot-password` → open reset link → set new password on `/reset-password` → log in with new password.
- [ ] **Auto-save & Retry:** While signed in, compare 2 papers → confirm `"Saved to your dashboard"` toast and `"View in dashboard"` button appear. Generate a literature review → confirm it updates the saved row.
- [ ] **Dashboard:** Check welcome name, stats cards (Total Comparisons, Papers Analysed, Last Activity), Last Comparison card, search, sort (Newest/Oldest), Open modal, Rename, Copy, `.docx` / `.txt` download, Load more pagination, and Delete confirmation.
- [ ] **Profile & Account Deletion:** Update full name → reload → persists. Change password. On a throwaway account, delete account → type `DELETE` → confirm redirect to `/login?deleted=1` and login fails afterward.
- [ ] **RLS Isolation:** Create a second account → log in → verify the Dashboard is empty and cannot view, rename, or delete Account A's comparisons (even via direct REST calls with Account B's JWT).
- [ ] **SEO & Security Headers:** Confirm `/` is indexable while `/login`, `/signup`, `/dashboard`, `/forgot-password`, `/reset-password` return `X-Robots-Tag: noindex, nofollow` and appear in `/robots.txt` as `Disallow`.
