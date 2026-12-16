# OpenCode Cloud Runner (`ameenmv/opencode-cloud-runner`)

Public GitHub Actions runner for headless OpenCode execution with unlimited free minutes, AES-256 encrypted artifacts, smart free-model fallback chain, and self-healing verification gates.

## Features
- **Smart Fallback Chain:** Automatically cascades across free OpenCode models (`deepseek-v4.1-flash-free` → `mimo-v2.6-flash-free` → `beam-free` → `nemotron-3.5-lightning-free` → `flint-40b-free`) if a model rate-limits or returns empty output.
- **Self-Healing Gate Loop:** Pass `options_json.verify_cmd` (and optional `setup_cmd` / `max_fix_attempts`) so the VM runs your tests/typecheck after OpenCode finishes and automatically loops back to fix failures before uploading the patch.
- **Curated Skills + Ripple HUD:** Loads `config/opencode.json`, `config/fable-agents.md`, and `skills/` (`tdd`, `systematic-debugging`, `code-review-audit`, `frontend-design`, `verification-before-completion`).
- **Privacy:** Clones private repos via `secrets.GH_PAT`, encrypts `opencode.patch`, `final.txt`, and `diag.txt` with per-run AES-256 keys, and supports auto-deletion of runs/logs after download.
- **Live Progress Notifications:** Optional `notify_topic` for `ntfy.sh` progress heartbeats and completion alerts.

## Required Secrets
- `GH_PAT` — GitHub Personal Access Token with read access to target repositories (required for private repos; optional for public repos).
- Optional paid/external provider keys: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`.
