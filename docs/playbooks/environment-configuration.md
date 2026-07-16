---
name: Environment Configuration
description: Use when setting up local environment variables, bootstrapping a new development environment, or checking which root .env values are required for core app features.
---

# Environment Configuration

Create a `.env` file in the project root. Use `.env.example` for the full option set.

## Minimum Local Setup

```env
# Required for LLM features
DEEPSEEK_API_KEY=your_key
MODEL_NAME=deepseek-v4-flash

# Required for Voice feature
GEMINI_API_KEY=your_key

# Database
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/lumoralingo_practice

# Authentication (Generate with: openssl rand -hex 32)
SECRET_KEY=your-32-byte-hex-secret-key
ALLOW_REGISTRATION=true
```

## Notes

- Keep runtime app settings in the project root `.env`.
- Self-host operators start from `deploy/self-host/.env.example`; the installed
  user-owned configuration lives at `/opt/lumoralingo/shared/.env`.
- For dictionary remote mode in local development, also verify the dictionary runtime env described in `docs/playbooks/dictionary-runtime.md`.

## Related Playbooks

- Database setup and migrations: `docs/playbooks/database-management.md`
- Dictionary runtime env: `docs/playbooks/dictionary-runtime.md`
