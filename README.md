# Pharmacy Backend

Backend API for a multi-branch pharmacy chain, built with NestJS, Prisma and PostgreSQL.

> Learning project, work in progress. Built step by step as a full-stack training project.

## The idea

A pharmacy chain runs several branches under one brand. The catalogue is shared: a product exists once, and each branch sets its own selling price and availability. Stock is tracked per branch and per batch, because medicines expire. Every unit belongs to a batch with an expiry date, and a sale takes from the batch closest to expiry first. Purchases bring stock in, sales take it out, returns put it back, and each change leaves a movement record. Staff have accounts with roles, and roles carry permissions that are checked before an action runs.

## Features

- Multi-branch catalogue with per-branch pricing and availability
- Batches with expiry dates, and stock tracked per branch and per batch
- Stock movements: receiving, issuing, and transfers between branches
- Purchase invoices from suppliers, from draft to approved
- Sales that use the nearest-expiry batches first
- Returns and sale cancellation that put stock back
- Accounts: registration, email verification, sign-in, password reset
- Roles and permissions
- Customer and staff profiles

## Tech stack

| Area | Stack |
| --- | --- |
| Framework | NestJS 12, TypeScript 6, ESM |
| Database | PostgreSQL, Prisma 7 with the pg driver adapter |
| Auth | JWT with Passport, argon2 password hashing |
| Validation | class-validator, class-transformer |
| Email | Brevo transactional email API |
| Tooling | Vitest, oxlint, Prettier |

## Requirements

- Node.js 20 or newer
- PostgreSQL
- A Brevo API key and a verified sender address, used for account emails

## Getting started

```bash
git clone https://github.com/Abdelrahman0000/pharmacy-backend.git
cd pharmacy-backend
npm install
```

Create a `.env` file in the project root:

```dotenv
DATABASE_URL="postgresql://user:password@localhost:5432/pharmacy?schema=public"
JWT_SECRET="replace-with-a-long-random-string"
JWT_EXPIRES_IN="1h"
BREVO_API_KEY="xkeysib-xxxxxxxxxxxxxxxx"
MAIL_FROM="Pharmora <no-reply@example.com>"
DELIVERY_OTP_SECRET="replace-with-a-long-random-string"
FRONTEND_URL="http://localhost:5173"
PORT=3000
```

`DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `DELIVERY_OTP_SECRET`, `BREVO_API_KEY` and `MAIL_FROM` are required. `FRONTEND_URL` is required in production and is the comma-separated list of origins allowed by CORS. `PORT` is optional and defaults to `3000`. The application validates these at startup and refuses to boot when one is missing. `.env.example` lists the full contract.

Generate the Prisma client, apply the migrations, then start the server:

```bash
npx prisma generate --config prisma7.config.ts
npx prisma migrate dev --config prisma7.config.ts
npm run start:dev
```

Prisma is configured through `prisma7.config.ts`, so the `--config` flag is needed on every Prisma command. The generated client is written to `src/generated/prisma` and is git ignored, so it has to be generated after a fresh clone.

The database also needs the role and permission records the app expects before the first sign-in.

## Project structure

```
prisma/
  schema.prisma        data model
  migrations/          migration history
prisma7.config.ts      Prisma CLI config
src/
  main.ts              bootstrap
  app.module.ts        root module
  prisma/              database client
  auth/                registration, sign-in, email verification, password reset, JWT
  users/               customer and staff profiles
  products/            shared catalogue
  branches/            branches
  branch-products/     per-branch price and availability
  batches/             batches and expiry dates
  inventory/           stock levels and movements
  suppliers/           suppliers
  purchases/           purchase invoices
  sales/               sales, returns, cancellation
  email/               outgoing account emails
  password/            password reset emails
```

## API surface

Routes have no global prefix. Authentication is a bearer JWT unless the route is listed as public.

### Public catalogue

| Method | Path |
| --- | --- |
| GET | `/branch-products` |
| POST | `/branch-products` |
| DELETE | `/branch-products/:id` |
| GET | `/branch-products/:id` |
| PUT | `/branch-products/:id` |
| GET | `/branch-products/manage` |
| GET | `/branches` |
| POST | `/branches` |
| DELETE | `/branches/:id` |
| GET | `/branches/:id` |
| PUT | `/branches/:id` |
| PATCH | `/branches/:id/activate` |
| GET | `/branches/inactive` |
| GET | `/categories` |
| POST | `/categories` |
| DELETE | `/categories/:id` |
| PUT | `/categories/:id` |
| PATCH | `/categories/:id/activate` |
| GET | `/categories/:key` |
| GET | `/categories/manage` |
| GET | `/delivery/branch-zone-rates` |
| POST | `/delivery/branch-zone-rates` |
| PATCH | `/delivery/branch-zone-rates/:id` |
| GET | `/delivery/zones` |
| POST | `/delivery/zones` |
| GET | `/delivery/zones/:id` |
| PATCH | `/delivery/zones/:id` |
| PATCH | `/delivery/zones/:id/activate` |
| PATCH | `/delivery/zones/:id/deactivate` |
| GET | `/products` |
| POST | `/products` |
| DELETE | `/products/:id` |
| GET | `/products/:id` |
| PUT | `/products/:id` |
| PATCH | `/products/:id/activate` |
| GET | `/products/all` |
| GET | `/products/filter` |
| GET | `/products/manage/:id` |

### Account

| Method | Path |
| --- | --- |
| POST | `/auth/forgot-password` |
| POST | `/auth/login` |
| POST | `/auth/register` |
| POST | `/auth/reset-password` |
| POST | `/auth/verify-email` |
| GET | `/users` |
| GET | `/users/:id` |
| GET | `/users/me` |

### Customer ordering

| Method | Path |
| --- | --- |
| DELETE | `/cart` |
| GET | `/cart` |
| POST | `/cart/items` |
| DELETE | `/cart/items/:id` |
| PATCH | `/cart/items/:id` |
| POST | `/checkout` |
| GET | `/delivery/addresses` |
| POST | `/delivery/addresses` |
| DELETE | `/delivery/addresses/:id` |
| PATCH | `/delivery/addresses/:id` |
| GET | `/notifications` |
| PATCH | `/notifications/:id/read` |
| PATCH | `/notifications/read-all` |
| GET | `/notifications/unread-count` |
| GET | `/orders/mine` |
| GET | `/orders/mine/:id` |

### Branch operations

| Method | Path |
| --- | --- |
| GET | `/batches` |
| GET | `/batches/:id` |
| PUT | `/batches/:id` |
| GET | `/inventory/movements` |
| GET | `/inventory/requests` |
| POST | `/inventory/requests/:id/approve` |
| POST | `/inventory/requests/:id/reject` |
| POST | `/inventory/stock-in` |
| POST | `/inventory/stock-out` |
| POST | `/inventory/transfer` |
| GET | `/orders` |
| GET | `/orders/:id` |
| PATCH | `/orders/:id/prepare` |
| PATCH | `/orders/:id/ready` |
| GET | `/orders/mine` |
| GET | `/orders/mine/:id` |
| GET | `/purchases` |
| POST | `/purchases` |
| DELETE | `/purchases/:id` |
| GET | `/purchases/:id` |
| PUT | `/purchases/:id` |
| POST | `/purchases/:id/approve` |
| GET | `/sales` |
| POST | `/sales` |
| GET | `/sales/:id` |
| PATCH | `/sales/:id/cancel` |
| GET | `/sales/returns` |
| POST | `/sales/returns` |
| GET | `/sales/returns/:id` |
| GET | `/suppliers` |
| POST | `/suppliers` |
| DELETE | `/suppliers/:id` |
| GET | `/suppliers/:id` |
| PATCH | `/suppliers/:id` |

### Delivery operations

| Method | Path |
| --- | --- |
| POST | `/delivery/branches/recommendations` |
| PATCH | `/delivery/orders/:orderId/collect-cash` |
| PATCH | `/delivery/orders/:orderId/confirm` |
| PATCH | `/delivery/orders/:orderId/fail` |
| PATCH | `/delivery/orders/:orderId/inspect-return` |
| PATCH | `/delivery/orders/:orderId/receive-return` |
| PATCH | `/delivery/orders/:orderId/resend-otp` |
| POST | `/delivery/trips` |
| PATCH | `/delivery/trips/:id/complete` |
| PATCH | `/delivery/trips/:id/return` |
| PATCH | `/delivery/trips/:id/start` |

### Staff management

| Method | Path |
| --- | --- |
| GET | `/branch-managers` |
| POST | `/branch-managers` |
| DELETE | `/branch-managers/:id` |
| GET | `/branch-managers/:id` |
| PATCH | `/branch-managers/:id` |
| GET | `/employees` |
| POST | `/employees` |
| DELETE | `/employees/:id` |
| GET | `/employees/:id` |
| PATCH | `/employees/:id` |

### Other

| Method | Path |
| --- | --- |
| GET | `/` |
## Authentication, roles and branch access

Accounts are created by registration only; staff endpoints assign a role to an existing verified account and never create one. Passwords are hashed with argon2. Sign-in requires a verified email address, returns a JWT, and every request re-reads the user and role so a deactivated user or role loses access immediately.

Roles are rows, not an enum: `CUSTOMER`, `EMPLOYEE`, `BRANCH_MANAGER`, `MULTI_BRANCH_MANAGER` and `COMPANY_OWNER`. Permissions are rows too, linked to roles through `RolePermission`, and a route declares the permission codes it needs. Both the role and the permission have to be active.

Branch access comes from `UserBranch` rows, not from the token: a manager reads only the branches they are assigned to, and `COMPANY_OWNER` is the only role that reads across every branch without an assignment.

## Delivery and orders

- One order belongs to one branch. An order is never split across branches.
- Supported delivery services today are `STANDARD` and `EXPRESS`; `SCHEDULED` and `SUPER_EXPRESS` are refused with an explicit message because their rules (a chosen window with capacity, an individual trip) are not implemented.
- Cash on delivery is the only payment method.
- Stock is reserved at checkout inside a serializable transaction with bounded retries. Allocation follows FEFO (nearest expiry first) and skips batches inside the 30-day minimum shelf-life window.
- `STANDARD` deliveries may be grouped into a trip; `EXPRESS` uses an individual trip and needs an available driver on duty.
- Delivery confirmation uses an HMAC-based OTP that the customer receives by email. There is deliberately no expiry deadline on it.
- Cancelling an order releases its reservations; a returned delivery is inspected and the stock is restored through the same movement log.

## Deployment

The environment contract, migration steps and post-deploy checks are in [DEPLOYMENT.md](DEPLOYMENT.md).

## Scripts

| Script | What it does |
| --- | --- |
| `npm run build` | Compile the project |
| `npm run start` | Run the app |
| `npm run start:dev` | Run with reload |
| `npm run start:prod` | Run the built output |
| `npm run lint` | Lint with oxlint |
| `npm run format` | Format with Prettier |
| `npm test` | Unit tests |
| `npm run test:integration` | Database-backed integration tests |
| `npm run test:e2e` | End-to-end HTTP tests (isolated Postgres) |

## Testing

Three layers run in CI on every push and every pull request:

| Layer | Config | Database |
| --- | --- | --- |
| Unit | `vitest.config.ts` | none |
| Integration | `vitest.config.integration.ts` | `pharmacy_test_db` |
| E2E | `vitest.config.e2e.ts` | `pharmacy_test_db` |

### Running the integration and E2E suites locally

Both suites talk to a real Postgres and share one resolver,
`test/integration/support/test-environment.ts`. They refuse to start unless the
target is local and named `pharmacy_test_db` (see
`test/integration/support/database-target.ts`).

```bash
# 1. Start a throwaway Postgres
docker run --rm -d --name pharmacy-test-db \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=pharmacy_test_db -p 5432:5432 postgres:16-alpine

# 2. Point the suites at it
cat > .env.test <<'EOF'
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db
JWT_SECRET=local-test-jwt-secret
EOF

# 3. Build the schema, then run
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db" \
  npx prisma migrate deploy --config prisma7.config.ts
npm run test:integration
npm run test:e2e
```

`.env.test` is gitignored. If your Postgres uses different credentials, change
the URL in `.env.test`; never change the resolver or the validator.

`TEST_DATABASE_URL` resolves in this order:

1. A value exported in the process environment (CI, `export`, `env -i`).
2. A value declared in `.env.test` at the repository root.
3. Otherwise the suite fails with `TEST_DATABASE_URL is not set`. There is no
   credential fallback, so a missing configuration is never silently replaced
   by a default user and password.

`test/global-setup.ts` applies `prisma migrate deploy` to that database before
the first E2E spec runs. `test/setup-e2e.ts` and
`test/integration/support/setup.ts` assert the same target and fill inert
defaults for `DELIVERY_OTP_SECRET` and `FRONTEND_URL`. Every E2E spec truncates
all tables in `beforeEach`, so specs are order-independent; `fileParallelism`
stays off because they share one schema.

### What the E2E suite covers

| Spec | Focus |
| --- | --- |
| `smoke` | Root route, 401 on protected routes, body validation |
| `auth` | Register, verify, login, password reset, token reuse |
| `authorization` | Role and permission matrix, branch scoping, ownership |
| `cart-checkout` | Cart lifecycle, checkout, reservation, totals |
| `orders` | Staff order state machine and branch restrictions |
| `delivery` | Zones, addresses, trips, driver assignment, OTP, cash, returns |
| `inventory` | Batches, FEFO allocation, stock requests, transfers, ledger |
| `purchases-catalogue` | Suppliers, purchases, products, branches, branch products |
| `notifications` | Order and delivery notification recipients |
| `staff-management` | Employees, branch managers, actor authorization |
| `db-safety` | Idempotency, concurrency, rollback, schema invariants |

`test/e2e/support/app.ts` replaces the email transport with an in-memory
recorder, so verification links and delivery OTPs are read from memory instead of
being sent. No test performs a network call.

## Roadmap

| # | Step | Status |
| --- | --- | --- |
| 1 | Accounts and access: JWT sign-in, roles, permissions | In progress |
| 2 | Orders and stock reservation | Next |
| 3 | Drug offers | Planned |
| 4 | New and best-selling product queries | Planned |
| 5 | Notifications and expiry alerts | Planned |
| 6 | Customer and staff chat over WebSocket | Planned |
| 7 | AI features | Planned |
| 8 | Delivery | Planned |
| 9 | Deeper multi-branch operations | Planned |
## Order chat

Customer conversations are created from an owned order. Customers can read and reply to their own conversation; employees can see assigned and unassigned conversations in their active branches, while managers can see all conversations in their active branches. Employees must claim an unassigned conversation before replying. Managers can claim, assign, unassign, close, and reopen conversations. `UserBranch.isOnDuty` controls who receives queue notifications and who can subscribe to the real-time branch queue; active branch membership controls REST visibility and claim/reply access.

Messages are ordered by a per-conversation sequence and accept a UUID `clientMessageId` for idempotency. REST is the source of truth and supports catch-up with `afterSeq` or history pagination with `beforeSeq`. The two cursors cannot be combined. Read state is monotonic and can be advanced with `upToSeq`.

### Chat routes

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/chat/orders/:orderId/conversation` | Create or return the conversation for an owned order |
| GET | `/chat/conversations` | List the customer's conversations (`status`, `orderId`, `page`, `limit`) |
| GET | `/chat/conversations/:conversationId` | Read customer-safe conversation and order details |
| GET | `/chat/conversations/:conversationId/messages` | Read messages using `afterSeq` or `beforeSeq` |
| POST | `/chat/conversations/:conversationId/messages` | Send a text or attachment-only message |
| PATCH | `/chat/conversations/:conversationId/read` | Advance the read cursor with optional `upToSeq` |
| POST | `/chat/conversations/:conversationId/attachments` | Upload one private attachment (multipart field `file`) |
| GET | `/chat/attachments/:attachmentId` | Download an attached file after access checks |
| GET | `/chat/staff/conversations` | List staff conversations (`status`, `assigned=me\|unassigned\|any`, `branchId`, `unreadOnly`, `page`, `limit`) |
| GET | `/chat/staff/conversations/:conversationId` | Read staff conversation, customer basics, and order details |
| GET | `/chat/staff/conversations/:conversationId/messages` | Read staff conversation messages |
| POST | `/chat/staff/conversations/:conversationId/messages` | Staff reply |
| PATCH | `/chat/staff/conversations/:conversationId/read` | Advance the staff read cursor with optional `upToSeq` |
| PATCH | `/chat/staff/conversations/:conversationId/claim` | Claim an unassigned conversation |
| PATCH | `/chat/staff/conversations/:conversationId/assign` | Manager assigns an employee (`employeeId`) |
| PATCH | `/chat/staff/conversations/:conversationId/unassign` | Manager returns a conversation to the queue |
| PATCH | `/chat/staff/conversations/:conversationId/close` | Manager closes a conversation |
| PATCH | `/chat/staff/conversations/:conversationId/reopen` | Manager reopens a conversation |
| POST | `/chat/staff/conversations/:conversationId/attachments` | Upload a staff attachment |
| GET | `/chat/staff/attachments/:attachmentId` | Download an attached file as staff |

Customer and staff routes are role-separated. Customer list filters are `status` and `orderId`; staff list filters are `status`, `assigned`, `branchId`, and `unreadOnly`.

Staff assignment is released in the same transaction when an employee is deactivated or transferred out of a branch, or when a branch manager's assignment ends. The conversation receives a system message, branch management is notified, and the affected user's chat rooms are revoked after commit.

Messages accept `body` (up to 2,000 characters), `clientMessageId` (UUID), and optional `attachmentIds` (up to four). A message must contain text or at least one attachment. Uploads are limited to 5 MB and are validated from their file signatures; supported formats are PDF, JPEG, PNG, and WebP. SVG is not accepted. Pending uploads are single-use and are cleaned up after 24 hours.

### Chat storage

Development and tests use private local storage by default. Set `CHAT_STORAGE_PATH` to a directory outside the public web root. Production defaults to the S3-compatible driver; configure `CHAT_S3_ENDPOINT`, `CHAT_S3_BUCKET`, `CHAT_S3_REGION`, `CHAT_S3_ACCESS_KEY_ID`, and `CHAT_S3_SECRET_ACCESS_KEY`. Cloudflare R2 can be used through its S3 endpoint. Do not expose the bucket publicly; downloads must go through the authenticated API.

`CHAT_AUTO_CLOSE_DAYS` defaults to `7`. The API lazily closes an open conversation for customer replies after the order's terminal event (delivery or cancellation) plus the configured window; reopening resets the window. Staff replies do not trigger this customer auto-close rule. Socket.IO is available at the `/chat` namespace. Clients authenticate with `{ auth: { token } }`, then emit `chat:join` or `chat:leave` with a `conversationId`. On-duty employees and branch managers can subscribe to a branch queue with `chat:queue:join` or `chat:queue:leave` and a `branchId`. The server emits `chat:message`, `chat:assignment`, `chat:read`, `chat:conversation:updated`, `chat:new-conversation`, `chat:queue:updated`, `chat:access-revoked`, `auth:error`, and `auth:expired`; message sends remain REST operations and REST catch-up with `afterSeq` remains the source of truth. Persistent Socket.IO connections require a long-running Node.js host; a serverless function deployment cannot provide the real-time transport.