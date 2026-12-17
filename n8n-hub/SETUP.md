# ⚡ Free 24/7 n8n Automation Hub (Hugging Face Spaces + OpenCode Runner)

Complete zero-cost setup to run **n8n** on Hugging Face Spaces (2 vCPU / 16 GB RAM Free Tier) connected to **Telegram** and **`ameenmv/opencode-cloud-runner`** for fast Voice/Text → Auto-PR coding automation.

---

## Step 1: Create Free PostgreSQL Database (2 minutes)

Pick **Neon** (recommended, easiest) or **Supabase** (no credit card needed for either):
1. Go to [neon.tech](https://neon.tech) → Sign in with GitHub → **Create Project** (`n8n-hub`).
2. Copy the connection details:
   - `Host` (e.g. `ep-xxx.eu-central-1.aws.neon.tech`)
   - `Database` (`neondb`)
   - `User` (`neondb_owner`)
   - `Password`
   - `Port` (`5432`)

---

## Step 2: Create Telegram Bot + Get Your User ID (1 minute)

1. Open Telegram → message **@BotFather** → `/newbot` → copy the **Bot Token**.
2. Message **@userinfobot** → copy your numeric **Id** (e.g. `123456789`).

---

## Step 3: Deploy n8n on Hugging Face Spaces (3 minutes)

1. Go to [huggingface.co/new-space](https://huggingface.co/new-space):
   - **Space name:** `n8n-hub` (or any name)
   - **SDK:** `Docker` → **Blank**
   - **Hardware:** `CPU basic (2 vCPU, 16 GB RAM) — Free`
   - **Visibility:** **Public** *(required so Telegram & GitHub webhooks reach n8n; your n8n UI stays locked behind your email/password login)*
2. Upload the 2 files from `n8n-hub/hf-space/` into your Space:
   - `Dockerfile`
   - `README.md`
3. Go to **Space Settings → Variables and secrets** and add:

### Variables
| Name | Value |
| :--- | :--- |
| `DB_TYPE` | `postgresdb` |
| `DB_POSTGRESDB_HOST` | `<your-neon-host>` |
| `DB_POSTGRESDB_PORT` | `5432` |
| `DB_POSTGRESDB_DATABASE` | `neondb` |
| `DB_POSTGRESDB_USER` | `<your-neon-user>` |
| `DB_POSTGRESDB_SSL_ENABLED` | `true` |
| `DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED` | `false` |
| `N8N_HOST` | `<hf-user>-<space-name>.hf.space` |
| `WEBHOOK_URL` | `https://<hf-user>-<space-name>.hf.space/` |
| `N8N_EDITOR_BASE_URL` | `https://<hf-user>-<space-name>.hf.space/` |
| `ALLOWED_TELEGRAM_USER_ID` | `<your-telegram-numeric-id>` |

### Secrets
| Name | Value |
| :--- | :--- |
| `DB_POSTGRESDB_PASSWORD` | `<your-neon-password>` |
| `N8N_ENCRYPTION_KEY` | `<any random 32+ char string>` |
| `TELEGRAM_BOT_TOKEN` | `<token from @BotFather>` |
| `GROQ_API_KEY` | `<free key from console.groq.com>` |
| `GH_PAT` | `<GitHub PAT with repo + workflow scopes>` |
| `RUNNER_WEBHOOK_SECRET` | `<any random secret string>` |

4. Wait ~2 minutes until status turns **Running**, then open `https://<hf-user>-<space-name>.hf.space` directly in a browser tab and create your n8n Owner account.

---

## Step 4: Keep Your Space Awake 24/7 (30 seconds)

In GitHub repo **`ameenmv/opencode-cloud-runner`** → **Settings → Secrets and variables → Actions → Variables** → add:
- `N8N_SPACE_URL` = `https://<hf-user>-<space-name>.hf.space`

The included `.github/workflows/keep-n8n-awake.yml` will ping your Space every 6 hours automatically for free!

---

## Step 5: Import the 3 Ready Workflows into n8n (2 minutes)

In n8n, click **+ Create Workflow → ⋮ (top right) → Import from File** (or **Import from URL** using raw GitHub URLs) for:
1. `n8n-hub/workflows/01-telegram-ai-coding-commander.json`
   - Open the **Telegram Trigger** node → add your **Telegram API** credential (paste your Bot Token) → toggle **Active** ON.
2. `n8n-hub/workflows/02-opencode-callback-to-telegram.json`
   - Just toggle **Active** ON! (It reads your Secrets automatically via `$env`.)
3. `n8n-hub/workflows/03-daily-dev-briefing-and-uptime.json`
   - Optionally add your live website URLs in the **Check Live Websites** node → toggle **Active** ON.

> **Important:** Make sure `GH_PAT` in **`ameenmv/opencode-cloud-runner` → Settings → Secrets** has `repo` (write) permission so Auto-PR can push branches and open Pull Requests!

---

## Test It!

Send a text or **voice note** in Egyptian Arabic or English to your Telegram bot:
> *"ادخل على ريبو opencode-cloud-runner راجع الـ README وقولي إيه اللي ممكن يتحسن"* (Research mode)
> *"ادخل على ريبو new_portfolio ضيف meta description للـ SEO"* (Code + Auto-PR mode → tap **✅ Merge PR** right from Telegram!)
