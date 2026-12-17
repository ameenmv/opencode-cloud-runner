---
title: n8n Automation Hub
emoji: ⚡
colorFrom: indigo
colorTo: purple
sdk: docker
app_port: 7860
pinned: false
---

# ⚡ n8n Personal Automation Hub (Hugging Face Spaces)

Self-hosted **n8n** running 24/7 on Hugging Face Spaces (2 vCPU / 16 GB RAM Free Tier) with persistent PostgreSQL storage (Neon or Supabase).

## Required Space Variables & Secrets

Go to **Space Settings → Variables and secrets** and add:

### Variables (non-sensitive)
- `DB_TYPE` = `postgresdb`
- `DB_POSTGRESDB_HOST` = `<your-neon-or-supabase-host>`
- `DB_POSTGRESDB_PORT` = `5432` (or `6543` for Supabase Transaction Pooler)
- `DB_POSTGRESDB_DATABASE` = `neondb` (or `postgres` for Supabase)
- `DB_POSTGRESDB_USER` = `<your-db-user>`
- `DB_POSTGRESDB_SSL_ENABLED` = `true`
- `DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED` = `false`
- `N8N_HOST` = `<your-hf-username>-<your-space-name>.hf.space`
- `WEBHOOK_URL` = `https://<your-hf-username>-<your-space-name>.hf.space/`
- `N8N_EDITOR_BASE_URL` = `https://<your-hf-username>-<your-space-name>.hf.space/`

### Secrets (sensitive)
- `DB_POSTGRESDB_PASSWORD` = `<your-db-password>`
- `N8N_ENCRYPTION_KEY` = `<random 32+ char string, e.g. openssl rand -hex 24>`

> **Important:** Keep this Space **Public** so Telegram & GitHub Actions webhooks can reach it. Your n8n editor is still protected by your n8n owner email/password, and every workflow checks your Telegram User ID or Webhook Secret.
