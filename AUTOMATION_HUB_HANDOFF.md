# ⚡ Ameen AI Automation Hub — Complete Local Handoff Guide

Everything built and deployed in this session so you can continue seamlessly on your local PC (in VS Code, Antigravity, OpenCode, or terminal).

---

## 1. Live Infrastructure Summary

| Component | Details |
| :--- | :--- |
| **Live Workspace URL (Custom)** | https://ameeenmv.cloud.run |
| **Live Workspace URL (Default)** | https://ameen-automation-hub-124561263598.us-east1.run.app |
| **Google Cloud Project** | `prismatic-form-qf900` (Starter Tier — Free, no billing, account `shehaaa4@gmail.com`) |
| **Region** | `us-east1` |
| **Cloud Run Service** | `ameen-automation-hub` (Node.js 22, `--no-build --run-upload --max=1 --no-cpu-boost`) |
| **Database** | Firestore Enterprise (`automation-hub-db` in `us-east1`, `--free-tier-limited`) |
| **Firebase Web App ID** | `1:124561263598:web:b9e0a4f219f951788edcff` (Google Sign-In enabled) |
| **Telegram Bot** | `@ameeen_mvbot` (Webhook set to `https://ameen-automation-hub-124561263598.us-east1.run.app/webhook/telegram`) |
| **GitHub Runner Repo** | `https://github.com/ameenmv/opencode-cloud-runner` (Public — unlimited free GitHub Actions minutes) |
| **AI Brain (Fast & Free)** | Groq `llama-3.3-70b-versatile` (Intent Router + Chat + Summaries) + `whisper-large-v3-turbo` (Voice Notes) |

---

## 2. End-to-End Architecture

```text
You on Telegram (@ameeen_mvbot — Text, Voice Note, or URL)
        │
        ▼
Google Cloud Run (ameeenmv.cloud.run — automation-hub/server.mjs)
  ├── Firestore (automation-hub-db)
  │     ├── hub_config/main     (tokens, owner Telegram ID, GOOGLE_CLIENT_ID, webhook secret)
  │     ├── hub_runs            (OpenCode tasks, statuses, PR links)
  │     ├── hub_notes           (Second Brain ideas, links, summaries, #trends)
  │     ├── hub_reminders       (Cairo-time scheduled reminders)
  │     ├── hub_sites           (Uptime monitored websites)
  │     └── hub_memory/<chatId> (Multi-turn ChatGPT/Claude conversation memory)
  ├── Groq Whisper              (Transcribes voice notes in <1s)
  ├── Groq Llama 3.3 70B        (Unified AI Companion Router + Summarizer + Trend Curator)
  └── Workspace Web UI (/)      (Tabs: Second Brain, Gmail & Calendar GSI OAuth, Reminders, Runs, Uptime)
        │
        ▼ (When action = code or research)
GitHub Actions (ameenmv/opencode-cloud-runner/.github/workflows/opencode-cloud-runner.yml)
  ├── Clones target repo (public or private via secrets.GH_PAT)
  ├── Runs OpenCode headless using 5-provider Free API Fallback Chain
  ├── Runs Self-Healing Verification Gate (verify_cmd)
  ├── Auto-creates branch ai/opencode-<run_id>, commits, pushes, opens Pull Request
  └── POSTs structured JSON callback -> https://ameeenmv.cloud.run/webhook/opencode-callback
        │
        ▼
Telegram PR Card with Inline Buttons: [🔗 Open PR] [✅ Merge PR] [🗑️ Close]
```

---

## 3. Features Already Live

### A. Telegram Personal AI Companion (`@ameeen_mvbot`)
- **Owner Lock:** First `/start` locks the bot permanently to your numeric Telegram User ID in Firestore (`hub_config/main.ALLOWED_TELEGRAM_USER_ID`).
- **Voice Notes + Egyptian Arabic:** Send voice notes or text naturally.
- **Multi-Turn Conversation Memory:** Remembers recent chat context (`hub_memory`); use `/clear` to start a fresh topic.
- **🧠 Second Brain:**
  - Save: *"احفظ فكرة مشروع كذا..."* → auto-tagged & stored in Firestore.
  - Recall: *"إيه الفكرة اللي سجلتها عن كذا؟"* → semantic AI search over all saved notes.
  - Command: `/notes`
- **⏰ Smart Reminders (Cairo Time `Africa/Cairo`):**
  - Set: *"فكرني بكرة الساعة 5 أكلم العميل"* → converts Cairo time to UTC ISO and saves.
  - Delivered automatically with 3 buttons: **`✅ تم`**, **`⏰ أجّل ساعة`**, **`📅 لبكرة`**.
  - Command: `/reminders`
- **📺 YouTube & Article Summarizer:**
  - Paste any YouTube link or article URL → extracts transcript/content → sends **الزتونة في 5 نقط بالمصري + خطوات عملية** and auto-saves to Second Brain.
- **🔥 Daily AI & Tech Trend Digest:**
  - Pulls live from **Hacker News Top Stories**, **GitHub Trending repos**, and **Dev.to** → Groq curates top 6 items in Egyptian Arabic + archives under `#trends`.
  - Runs automatically **twice daily** (9:00 AM & 8:00 PM Cairo) and on demand via `/trends`.
- **💻 OpenCode Cloud Runner + Auto-PR:**
  - *"ادخل على ريبو new_portfolio عدّل كذا"* → dispatches `opencode-cloud-runner.yml` with `create_pr: true` → returns PR card with one-tap **`✅ Merge PR`** (squash merge) and **`🗑️ Close`**.
  - Commands: `/status`, `/prs`
- **🟢 Website Uptime Monitor:**
  - `/addsite https://example.com` and `/uptime` (also checked automatically every 30 minutes).

### B. Scheduled Automations (`.github/workflows/hub-cron.yml`)
- **Every 10 minutes:** `POST https://ameeenmv.cloud.run/cron/reminders`
- **Every 30 minutes:** `POST https://ameeenmv.cloud.run/cron/uptime-check`
- **9:00 AM Cairo (`0 7 * * *` UTC):** `POST /cron/daily-briefing` + `POST /cron/daily-trends`
- **8:00 PM Cairo (`0 18 * * *` UTC):** `POST /cron/daily-trends`

### C. Google Workspace (Gmail & Calendar) inside `https://ameeenmv.cloud.run`
- Uses **Client-Side Google Identity Services (GSI)** OAuth 2.0 (in-memory token only, zero client secret).
- Pre-enabled APIs on `prismatic-form-qf900`: `gmail.googleapis.com`, `calendar-json.googleapis.com`, `drive.googleapis.com`, `sheets.googleapis.com`, `tasks.googleapis.com`.
- **One-time setup to activate Gmail & Calendar tab:**
  1. Open [OAuth Clients](https://console.cloud.google.com/auth/clients?project=prismatic-form-qf900&utm_source=antigravity) and copy your **Web Client ID** (`*.apps.googleusercontent.com`).
  2. Open https://ameeenmv.cloud.run → **`📧 Gmail & Calendar`** tab → paste Client ID → **Save Client ID** → click **`Authorize Google Workspace`**.
  3. If you see `Error 403: access_denied`, add your email under Test Users at [OAuth Audience](https://console.cloud.google.com/auth/audience?project=prismatic-form-qf900&utm_source=antigravity).

### D. Optional n8n Self-Hosting Kit (`n8n-hub/`)
- Also pushed to `ameenmv/opencode-cloud-runner/n8n-hub/` if you ever want a visual n8n instance later (note: Hugging Face free `cpu-basic` now requires HF PRO for Docker Spaces, so use **Oracle Cloud Always Free** or **Render Free + Neon Postgres** if you deploy n8n later).
- Includes 3 ready-to-import workflow JSONs in `n8n-hub/workflows/`.

---

## 4. How to Continue Locally on Your PC

### Step 1: Clone the Repo (Contains Everything)
All runner workflows, cron jobs, n8n templates, **and** the full Cloud Run `automation-hub/` source code are synced in `ameenmv/opencode-cloud-runner`:

```bash
git clone https://github.com/ameenmv/opencode-cloud-runner.git
cd opencode-cloud-runner
```

Directory layout:
```text
opencode-cloud-runner/
├── .github/workflows/
│   ├── opencode-cloud-runner.yml   # Headless OpenCode + Auto-PR + Webhook Callback
│   ├── hub-cron.yml                # Reminders (10m), Uptime (30m), Briefing (9am), Trends (9am & 8pm Cairo)
│   └── keep-n8n-awake.yml          # Optional keep-alive ping
├── automation-hub/                 # Cloud Run Personal AI Companion source code
│   ├── server.mjs                  # Full server (Telegram, Groq, Summarizer, Trends, Workspace UI)
│   ├── db.mjs                      # Firestore Enterprise persistence layer
│   ├── package.json                # Only @google-cloud/firestore
│   ├── .firebaserc                 # Bound to prismatic-form-qf900
│   └── .gcloudignore
├── n8n-hub/                        # Optional n8n Docker kit + 3 workflow JSONs + SETUP.md
├── config/                         # OpenCode config & agent rules
├── skills/                         # Curated OpenCode skills
└── AUTOMATION_HUB_HANDOFF.md       # This guide
```

### Step 2: Edit & Redeploy to Google Cloud Run from Your PC
Make sure you have [Google Cloud CLI (`gcloud`)](https://cloud.google.com/sdk/docs/install) installed and signed in with `shehaaa4@gmail.com`:

```bash
gcloud auth login
gcloud config set project prismatic-form-qf900
```

Whenever you edit `automation-hub/server.mjs` or `automation-hub/db.mjs`:

```bash
cd automation-hub
npm install
node --check server.mjs && node --check db.mjs

CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy ameen-automation-hub \
  --project="prismatic-form-qf900" \
  --source . --no-build --base-image=nodejs22 --run-upload \
  --region=us-east1 --allow-unauthenticated \
  --labels=managed-by=antigravity --max=1 --no-cpu-boost \
  --set-env-vars="FIRESTORE_DATABASE_ID=automation-hub-db" \
  --quiet
```

> All secrets (`TELEGRAM_BOT_TOKEN`, `GROQ_API_KEY`, `RUNNER_GH_PAT`, `RUNNER_WEBHOOK_SECRET`, `ALLOWED_TELEGRAM_USER_ID`, `GOOGLE_CLIENT_ID`) are already stored inside **Firestore (`automation-hub-db` → `hub_config/main`)**, so redeploying never wipes your config!

### Step 3: View Live Logs (for Debugging)
```bash
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="ameen-automation-hub"' \
  --project="prismatic-form-qf900" --limit=30 --quiet
```

---

## 5. Checklist of Recommended Next Upgrades
- [ ] Send `/start` to `@ameeen_mvbot` to lock ownership to your Telegram account.
- [ ] Test `/trends`, paste a YouTube link, and try *"فكرني بعد 15 دقيقة أجرب البوت"*.
- [ ] Paste your Google Web Client ID in `https://ameeenmv.cloud.run` → **`📧 Gmail & Calendar`** tab.
- [ ] Add `GH_PAT` (with `repo` write scope) in `ameenmv/opencode-cloud-runner` → **Settings → Secrets → Actions** so Auto-PR can push branches to private & public repos.
- [ ] Next features you can easily add to `automation-hub/server.mjs`:
  - **Voice/Photo Expense Tracker** (`/expenses` + monthly breakdown)
  - **`/new <repo>`** to scaffold brand-new GitHub repos from Telegram
  - **Freelance Proposal Generator** & **Mini-CRM** for clients/payments
  - **CI Failure Auto-Fixer** webhook with one-tap `🔧 Fix Automatically` button
