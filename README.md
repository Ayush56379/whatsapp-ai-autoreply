# WhatsApp AI Auto-Reply Backend

Multi-account WhatsApp Web session service using Baileys, PostgreSQL persistence, and per-account AI settings. Node.js 20+.

## Deploy on Render
- Runtime: Node
- Build: `npm install`
- Start: `npm start`
- Health: `/health`
- Required environment: `DATABASE_URL`, `API_SECRET`
- Optional: `DEFAULT_PROVIDER`, `DEFAULT_MODEL`, `DEFAULT_PROMPT`, `DEFAULT_REPLY_LENGTH`, `DEFAULT_COOLDOWN_SECONDS`, provider API keys.

All API routes except `/health` require `x-api-secret` matching `API_SECRET`. Never commit `.env` or session credentials. Each account's auth state and AI settings are stored independently in PostgreSQL. The process restores saved sessions on startup.

## API
`GET /health`, `GET /stats`, `GET /accounts`, `POST /accounts`, `DELETE /accounts/:id`, `POST /accounts/:id/connect`, `POST /accounts/:id/disconnect`, `POST /accounts/:id/reconnect`, `GET /accounts/:id/status`, `GET /accounts/:id/qr`, `GET /accounts/:id/messages`, `GET /accounts/:id/conversations`, `GET /accounts/:id/logs`, `GET /accounts/:id/ai-settings`, `PUT /accounts/:id/ai-settings`, `POST /cleanup`.

Use only accounts and devices you own or are authorized to administer. Avoid bulk unsolicited messaging; this service responds to inbound private messages only by default.
