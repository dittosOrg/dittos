# Dittos backend

## Run locally

1. Copy `.env.example` to `.env` and set the SMTP values and the inbox that should receive project inquiries.
2. Install dependencies with `bun install`.
3. Start the API with `bun run src/index.ts`.

The API listens on `PORT` (default `3000`). `POST /project` validates a project inquiry and emails the name, reply email, service, timeline, and brief to `PROJECT_INBOX`.

For a frontend hosted on a different origin, set `FRONTEND_URL` to that exact origin and set the `backend-url` meta tag in `frontend/index.html` to the API origin, such as `http://localhost:3000`. Leave the meta tag empty when the frontend and API share an origin or `/project` is routed to the API by a reverse proxy.

SMTP configuration uses `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, and `PROJECT_INBOX`. `MAIL_FROM` defaults to `SMTP_USER`. Use an SMTP account or provider that is authorized to send from the configured address.
