# Property & Auto Tracker

A phone app for property tax, home insurance, rent, car insurance, leases and registrations. It's the claude.ai tracker rebuilt as an installable web app (PWA). It installs on Android from Chrome and syncs between your phone and computer.

**App:** `https://<github-account>.github.io/real-estate-tracker/` (after step 3)

## One-time setup (about 15 minutes)

### 1. Supabase (database, photo storage and sign-in; free)

You can use a new project, or the one from another app. Rows and photos are locked to your own login, so sharing a project is safe.

1. In the Supabase dashboard, open the project, then **SQL Editor → New query**. Paste all of `supabase/migrations/0001_tracker.sql` and click **Run**.
2. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up".
3. **Authentication → Users → Add user → Create new user**: enter your email and a password, and tick **Auto Confirm User**. If the project already has your user from another app, skip this step.
4. **Authentication → URL Configuration**: add the app URL to **Redirect URLs**. "Forgot password?" uses it.
5. **Project Settings → API**: copy the **Project URL** and the **anon public** key.

### 2. Automatic bill reading (optional; uses your Anthropic API key)

Without this step, **Scan a bill** still works for free: it sends the photo to your Claude app, and you paste Claude's reply back into the tracker. With it, scanning fills in the bill on its own.

1. **Edge Functions → Deploy a new function → Via editor**. Name it `read-bill`, paste `supabase/functions/read-bill/index.ts`, and deploy. Leave **Enforce JWT verification** on.
2. **Edge Functions → Secrets**: add `ANTHROPIC_API_KEY` with a key from console.anthropic.com. A scan costs about a cent.

### 3. GitHub Pages (hosting; free)

1. In the repo: **Settings → Pages → Source: GitHub Actions**.
2. **Settings → Secrets and variables → Actions → Variables** tab: add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` with the values from step 1.5.
3. **Actions → Deploy to GitHub Pages → Run workflow**.

### 4. Install on Android

1. Open the app URL in Chrome, then tap **⋮ → Add to home screen → Install**.
2. Sign in.
3. Bring your data over. On your computer, open the app, sign in, and go to **⚙ Settings → Import a backup file**. Pick `backup/tracker-backup.json`. It holds all your properties, cars, bills and the 13 document photos. It stays on your computer and is never pushed to GitHub.

## Run it on your computer

```bash
npm install
npm run dev
```

Without a `.env.local` file, the app runs in preview mode and saves to that browser only. To use your real data, copy `.env.example` to `.env.local` and paste in the two Supabase values.

## How it's built

The app is plain JavaScript built with Vite and vite-plugin-pwa, hosted on GitHub Pages.

- **`src/app.js`:** the tracker itself (grid, tabs, cards, forms, scanning), ported from the claude.ai version.
- **`src/backend.js`:** the storage layer.
  - Records live in one Supabase table, `tracker_docs`, with one row per property, car or bill and its fields in `data`.
  - Photos go in the private `tracker-photos` bucket.
  - Changes show up live on your other devices.
- **`supabase/functions/read-bill`:** reads a bill photo with Claude (`claude-opus-5-5`). Your API key stays in Supabase and never reaches the phone.
