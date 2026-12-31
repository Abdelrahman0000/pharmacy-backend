# Demo staff accounts

This seed creates or refreshes demo staff accounts for every active branch. It is opt-in and refuses to run when `NODE_ENV=production`.

## Accounts per branch

- 1 branch manager with the `BRANCH_MANAGER` role and `BRANCH_MANAGER` job title.
- 2 employees with the `EMPLOYEE` role and `EMPLOYEE` job title.
- 2 delivery agents with the `EMPLOYEE` role and `DELIVERY_AGENT` job title.

All five accounts are assigned to their branch and marked on duty. Delivery agents are therefore eligible for the dispatch list until they are assigned an active trip.

## Login credentials

All demo accounts use this shared password:

```text
PharmoraDemo@2027
```

Emails are deterministic and include the branch database ID:

| Account | Email |
| --- | --- |
| Branch manager | `demo.manager.branch<BRANCH_ID>@pharmora.test` |
| Employee 1 | `demo.employee01.branch<BRANCH_ID>@pharmora.test` |
| Employee 2 | `demo.employee02.branch<BRANCH_ID>@pharmora.test` |
| Delivery agent 1 | `demo.driver01.branch<BRANCH_ID>@pharmora.test` |
| Delivery agent 2 | `demo.driver02.branch<BRANCH_ID>@pharmora.test` |

Replace `<BRANCH_ID>` with the active branch ID. The seed prints the exact branch names, emails, and phone numbers after it runs.

## Run locally

First apply migrations and seed the standard roles and permissions:

```powershell
npm run db:seed
```

Then explicitly enable and run the demo seed:

```powershell
$env:ALLOW_DEMO_STAFF_SEED="true"
npm run db:seed:demo-staff
Remove-Item Env:ALLOW_DEMO_STAFF_SEED
```

The password is stored as an Argon2 hash. Re-running the command is safe: it updates the same demo accounts by email instead of creating duplicates, and restores their active branch assignment and on-duty status.

Do not run this against production. These are intentionally public, predictable demo credentials and must only be used in an isolated development or staging database.
