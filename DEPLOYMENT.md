# Deployment checklist

The API runs as a serverless deployment, so every instance is short-lived and nothing may be kept in process memory: shared state (rate limits, counters, sessions) has to live in Postgres.

## 1. Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string used by Prisma |
| `JWT_SECRET` | yes | Signs access tokens; a long random string |
| `JWT_EXPIRES_IN` | yes | Access token lifetime, for example `1h` |
| `DELIVERY_OTP_SECRET` | yes | HMAC key for delivery confirmation codes |
| `BREVO_API_KEY` | yes | Brevo transactional email key |
| `MAIL_FROM` | yes | Sender for account and OTP emails, `Name <address>` |
| `FRONTEND_URL` | yes | Origin used in verification and reset links; also the CORS allowlist (comma separated) |
| `PORT` | no | Defaults to `3000` |
| `NODE_ENV` | no | `production` in production |
| `CHAT_AUTO_CLOSE_DAYS` | no | Defaults to `7`; days after order delivery before lazy conversation closure |
| `CHAT_STORAGE_DRIVER` | no | `local` for development; defaults to `s3` in production |
| `CHAT_STORAGE_PATH` | no | Private local attachment directory; keep outside the public web root |
| `CHAT_S3_ENDPOINT` | required for S3 | S3-compatible endpoint, such as the Cloudflare R2 account endpoint |
| `CHAT_S3_BUCKET` | required for S3 | Private bucket for chat attachments |
| `CHAT_S3_REGION` | required for S3 | S3 region; use `auto` for Cloudflare R2 |
| `CHAT_S3_ACCESS_KEY_ID` | required for S3 | S3-compatible access key |
| `CHAT_S3_SECRET_ACCESS_KEY` | required for S3 | S3-compatible secret key |

The application validates these at startup and refuses to boot when one is missing, so a misconfigured deploy fails immediately instead of running with a silently open CORS policy.

## 2. Before deploying

1. `npm ci`
2. `npx prisma generate --config prisma7.config.ts`
3. `npm run build`
4. `npm run lint`
5. `npm test`
6. Integration and E2E suites against a throwaway Postgres (never a shared or production database)

## 3. Database

1. Take a backup before the deploy.
2. Run `npx prisma migrate deploy --config prisma7.config.ts` against the target database. Never edit an applied migration.
3. Confirm `npx prisma migrate status --config prisma7.config.ts` reports no pending migration.
4. Roles and permissions are rows, not code: the deploy needs the five roles (`CUSTOMER`, `EMPLOYEE`, `BRANCH_MANAGER`, `MULTI_BRANCH_MANAGER`, `COMPANY_OWNER`) and the permission codes the routes declare. Without them every guarded route answers 403.

## 4. Deploy

1. Deploy the built output.
2. Confirm the function cold-starts with the production environment.
3. `GET /` returns the welcome payload.

## 5. After deploying

1. Sign in with a verified account and load `/users/me`.
2. Load the catalogue (`/products`, `/products/filter`) and one branch (`/branches`).
3. Place a test order in a staging branch and cancel it, to confirm reservations are created and released.
4. Confirm an account email arrives (verification or password reset).

## 6. Rollback

1. Redeploy the previous build.
2. Migrations are forward-only: a migration that dropped or renamed a column needs a written rollback before the previous build can run. Take the backup in step 3 seriously.

## Operational notes

- Email goes through the Brevo API. The provider has to have the sender domain verified or every send fails at runtime.
- CORS is driven by `FRONTEND_URL`. The storefront normally calls the API through a same-origin rewrite, so the browser never sends a cross-origin request, but the value is still required for the links inside emails.
- Delivery confirmation codes have no expiry deadline by design. Do not add one without changing the operational runbook.

## Chat transport and storage

Chat REST endpoints work on the existing API deployment and remain the source of truth for message history and reconnect catch-up. Real-time WebSocket transport requires a long-running Node.js service that supports persistent connections; do not expect a serverless function deployment to maintain Socket.IO connections. The chat attachment bucket must remain private, and files must only be served through the authenticated chat download endpoints. In production, configure the S3-compatible variables before enabling attachment uploads.