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
| Email | Resend |
| Tooling | Vitest, oxlint, Prettier |

## Requirements

- Node.js 20 or newer
- PostgreSQL
- A Resend API key, used for account emails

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
RESEND_API_KEY="re_xxxxxxxxxxxxxxxx"
FRONTEND_URL="http://localhost:3000"
PORT=3000
```

`DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `RESEND_API_KEY` and `FRONTEND_URL` are required. `PORT` is optional and defaults to `3000`.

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
| `npm run test:e2e` | End-to-end tests |

Tests are still being added.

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
