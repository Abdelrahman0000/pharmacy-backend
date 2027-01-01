# Pharmora admin dashboard — specification

A specification for a staff-facing dashboard on top of this backend: what the API already
supports, what has no user interface today, what is missing on the server side, and the order in
which the dashboard should be built.

**Status:** specification only. No screen has been built, no endpoint was added, and nothing in
this document describes working software.

**Basis:** the backend at `main`, commit `580d835` (21 December 2026), read directly from the
source: every controller, DTO, service, the Prisma schema, the seed and `main.ts`. The storefront
repository (`pharmacy-store`, commit of the same day) was read to establish which endpoints a
frontend already calls. Where this document says something does not exist, it was checked against
the code rather than assumed.

**Vocabulary used throughout**

- **Exists** — the route, field or permission is in the code at that commit and behaves as described.
- **Missing** — it is not in the code. Marked `MISSING` and numbered (`M1`, `M2`, …) so it can be
  turned into issues without ambiguity.
- **PROPOSED** — a name or shape suggested by this document that does not exist today. Every
  proposed permission code, field and route is labelled; none of them should be mistaken for
  current behaviour.

Unmerged pull requests on the repository are **not** counted as existing behaviour. Where one of
them changes something this document relies on, it is called out explicitly.

---

## 1. What the backend is today

A NestJS + Prisma + PostgreSQL API for a pharmacy chain: one shared catalogue, per-branch pricing,
batch and expiry tracking, purchases from suppliers, counter sales with returns, an online
storefront with cart, checkout, delivery dispatch and cash collection, in-app notifications, and
role/permission-based staff accounts.

Two frontends exist:

| Repository | What it is | Management screens |
| --- | --- | --- |
| `pharmacy-store` | Customer storefront (React, Vite). Catalogue, cart, checkout, addresses, order history, notifications | None. It has no admin route, no staff login screen and no call to a single staff endpoint |
| this repository | API only | — |

So the position today is: **the backend can run the pharmacy, and nobody can operate it without
curl.** That is the gap this dashboard closes.

### 1.1 API conventions a dashboard has to follow

| Topic | Behaviour in the code |
| --- | --- |
| Base path | No global prefix. Routes are `/orders`, `/auth/login`, not `/api/orders` |
| Auth | `Authorization: Bearer <jwt>` on every protected route. `JwtStrategy` re-reads the user on each request and rejects an inactive user or an inactive role |
| Token lifetime | One access token, lifetime from `JWT_EXPIRES_IN` (README example: `1h`). There is **no refresh token and no logout route** (`M16`) |
| Validation | Global `ValidationPipe` with `whitelist: true` **and `forbidNonWhitelisted: true`** — an unknown property in a request body is a 400, not ignored. Dashboard forms must send exactly the DTO fields |
| CORS | `origin: FRONTEND_URL.split(',')`. The dashboard's origin must be listed there, or the browser will block every call |
| Money | Prisma `Decimal` columns serialise as **strings** (`"12.50"`), not numbers. Format on display, never `parseFloat` into arithmetic that decides a total |
| Dates | ISO-8601 strings. `expiryDate` on batches, stock requests and purchase items is a `YYYY-MM-DD` calendar date, converted through `Africa/Cairo` in the batch service |
| List shapes | **Not uniform**: orders and purchases return `{ data, meta: { total, page, limit, totalPages } }`, stock requests return `{ data, pagination: { … } }`. The dashboard needs a normaliser or it will break per screen |
| Pagination | `page` (1-based) + `limit` on the list endpoints that paginate; `limit` is capped at 100, and 60 on the product filter |
| Errors | Nest exceptions: `{ statusCode, message, error }`. `message` is sometimes a string, sometimes an array (validation). Services throw domain messages that are safe to show ("Only DRAFT purchases can be cancelled") |
| Empty results | Lists return empty arrays, not 404. Detail routes return 404 for missing or out-of-scope rows — a branch manager asking for another branch's order gets **404, not 403** |

### 1.2 Roles and permissions as seeded

`prisma/seed.ts` is the only source of roles and permissions. Five roles, 33 permissions. Roles are
matched by **name**, never by id.

| Permission | EMPLOYEE | BRANCH_MANAGER | MULTI_BRANCH_MANAGER | COMPANY_OWNER |
| --- | :-: | :-: | :-: | :-: |
| `VIEW_ALL_PRODUCTS` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_BATCHES` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_INVENTORY_MOVEMENTS` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_ORDERS` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_PURCHASES` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_SALES` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_SALES_RETURNS` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_STOCK_REQUESTS` | ✓ | ✓ | ✓ | ✓ |
| `VIEW_SUPPLIERS` | ✓ | ✓ | ✓ | ✓ |
| `CREATE_PURCHASES` | ✓ | ✓ | ✓ | ✓ |
| `CREATE_SALES` | ✓ | ✓ | ✓ | ✓ |
| `CREATE_STOCK_IN_REQUEST` | ✓ | ✓ | ✓ | ✓ |
| `CREATE_STOCK_OUT_REQUEST` | ✓ | ✓ | ✓ | ✓ |
| `APPROVE_PURCHASES` | | ✓ | ✓ | ✓ |
| `APPROVE_STOCK_REQUESTS` | | ✓ | ✓ | ✓ |
| `REJECT_STOCK_REQUESTS` | | ✓ | ✓ | ✓ |
| `UPDATE_PURCHASES` | | ✓ | ✓ | ✓ |
| `CANCEL_SALES` | | ✓ | ✓ | ✓ |
| `CREATE_SALES_RETURNS` | | ✓ | ✓ | ✓ |
| `MANAGE_BRANCH_PRODUCTS` | | ✓ | ✓ | ✓ |
| `MANAGE_DELIVERY` | | ✓ | ✓ | ✓ |
| `MANAGE_ORDERS` | | ✓ | ✓ | ✓ |
| `VIEW_USERS` | | ✓ | ✓ | ✓ |
| `VIEW_USER_DETAILS` | | ✓ | ✓ | ✓ |
| `MANAGE_EMPLOYEES` | | ✓ | | ✓ |
| `MANAGE_BATCHES` | | | ✓ | ✓ |
| `MANAGE_SUPPLIERS` | | | ✓ | ✓ |
| `TRANSFER_STOCK` | | | ✓ | ✓ |
| `CANCEL_PURCHASES` | | | | ✓ |
| `MANAGE_BRANCHES` | | | | ✓ |
| `MANAGE_BRANCH_MANAGERS` | | | | ✓ |
| `MANAGE_PRODUCTS` | | | | ✓ |
| `PROCESS_DELIVERY_RETURNS` | | | | ✓ |

`CUSTOMER` holds no permissions. Six consequences matter for the dashboard and are easy to get
wrong:

1. **A branch employee cannot prepare an online order.** `MANAGE_ORDERS` starts at branch manager.
   The person physically at the counter can read the order queue (`VIEW_ORDERS`) but cannot move an
   order to `PREPARING`.
2. **A multi-branch manager cannot manage employees.** `MANAGE_EMPLOYEES` is on branch manager and
   owner only.
3. **Only the owner can process delivery returns.** `PROCESS_DELIVERY_RETURNS` is in the owner's
   set alone, so a failed delivery sits at `RETURNING` until the owner receives and inspects it.
4. **Only the owner can configure delivery coverage.** Delivery zones and branch-zone rates are
   gated on `MANAGE_BRANCHES`, not `MANAGE_DELIVERY`.
5. **Only the owner can touch the catalogue master data.** Products, categories, branches: all
   `MANAGE_*` owner-only. Branch managers get branch prices only (`MANAGE_BRANCH_PRODUCTS`).
6. **Branch scope is data, not token.** Services reload the user's `UserBranch` rows on every call
   and filter on them. `COMPANY_OWNER` bypasses the filter; every other role is confined to its
   active branches, and an explicit `branchId` outside that set is refused.

### 1.3 Not a role: delivery agents

A "driver" is not a role. A delivery agent is a user who (a) has an active `UserBranch` row in the
branch with `isOnDuty = true`, and (b) holds an active `JobTitle` named `DELIVERY_AGENT`. Every
driver action re-checks both, plus `delivery.trip.driverId === userId`. The seed creates and activates the core `BRANCH_MANAGER` and `DELIVERY_AGENT` titles idempotently. There is still no endpoint to list or manage job titles (`M7`), so the dashboard cannot offer a dynamic job-title picker; `jobTitleId` remains required on `POST /employees`.

---

## 2. Management API audit

Every route below exists at `580d835`. "Scope" is the runtime restriction applied in the service
(not only the permission): `own branches` means non-owners are filtered to their active branches.

### 2.1 Catalogue

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/products/all` | `VIEW_ALL_PRODUCTS` | Every product including inactive, for staff |
| GET | `/products/manage/:id` | `VIEW_ALL_PRODUCTS` | Single product, inactive included |
| POST | `/products` | `MANAGE_PRODUCTS` | Categories attached by `categoryIds` |
| PUT | `/products/:id` | `MANAGE_PRODUCTS` | Rejects an empty body |
| DELETE | `/products/:id` | `MANAGE_PRODUCTS` | Deactivates; never hard-deletes |
| PATCH | `/products/:id/activate` | `MANAGE_PRODUCTS` | |
| GET | `/categories/manage` | `VIEW_ALL_PRODUCTS` | Inactive included |
| POST | `/categories` | `MANAGE_PRODUCTS` | `key` is a lowercase slug and immutable afterwards |
| PUT | `/categories/:id` | `MANAGE_PRODUCTS` | `key` cannot change |
| DELETE | `/categories/:id` | `MANAGE_PRODUCTS` | |
| PATCH | `/categories/:id/activate` | `MANAGE_PRODUCTS` | |
| GET | `/branch-products/manage` | `MANAGE_BRANCH_PRODUCTS` | Own branches only; includes the branch and product |
| POST | `/branch-products` | `MANAGE_BRANCH_PRODUCTS` | Sets a branch price and availability |
| PUT | `/branch-products/:id` | `MANAGE_BRANCH_PRODUCTS` | Price ≥ 0, availability |
| DELETE | `/branch-products/:id` | `MANAGE_BRANCH_PRODUCTS` | Hard delete of the row — the one delete in the API that is not a deactivation |

Public reads (`GET /products`, `/products/filter`, `/products/:id`, `/categories`,
`/categories/:key`, `/branch-products`, `/branch-products/:id`) are active-only and unauthenticated.

Product fields available to the dashboard: `name`, `activeIngredient`, `strength`, `dosageForm`,
`manufacturer`, `barcode`, `imageUrl`, `requiresPrescription`, `isActive`, `categoryIds`. There is
**no cost price, no reorder level, no supplier link and no unit-of-sale field** on `Product`.

### 2.2 Branches

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/branches/inactive` | `MANAGE_BRANCHES` | Active list is public at `GET /branches` |
| POST | `/branches` | `MANAGE_BRANCHES` | Accepts `name`, `address`, `deliveryEnabled` **only** |
| PUT | `/branches/:id` | `MANAGE_BRANCHES` | Same three fields |
| DELETE | `/branches/:id` | `MANAGE_BRANCHES` | Deactivates |
| PATCH | `/branches/:id/activate` | `MANAGE_BRANCHES` | |

The `Branch` model also stores `latitude`, `longitude` and `scheduledCapacityPerWindow`, and
checkout and dispatch depend on them, but no DTO accepts them (`M9`). Opening hours live in
`BranchSchedule` (day of week, open/close minutes, closed flag, note), are seeded 09:00–23:00 for
every day, and are enforced at checkout — with no route to read or change them (`M8`).

### 2.3 Batches and stock

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/batches` | `VIEW_BATCHES` | Own branches only; returns batch + product. **No quantities, no filters, no pagination** |
| GET | `/batches/:id` | `VIEW_BATCHES` | Batch + product only |
| PUT | `/batches/:id` | `MANAGE_BATCHES` | `batchNumber`, `expiryDate`; refused once the batch has history |

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| POST | `/inventory/stock-in` | `CREATE_STOCK_IN_REQUEST` | Creates a `PENDING` request, not a movement |
| POST | `/inventory/stock-out` | `CREATE_STOCK_OUT_REQUEST` | `PENDING` request |
| GET | `/inventory/requests` | `VIEW_STOCK_REQUESTS` | Own branches; filters `branchId`, `status`, `type`; paginated |
| POST | `/inventory/requests/:id/approve` | `APPROVE_STOCK_REQUESTS` | Posts the movement and updates stock |
| POST | `/inventory/requests/:id/reject` | `REJECT_STOCK_REQUESTS` | Requires a reason |
| POST | `/inventory/transfer` | `TRANSFER_STOCK` | Source → destination branch, one batch, atomic |
| GET | `/inventory/movements` | `VIEW_INVENTORY_MOVEMENTS` | Filters `branchId`, `batchId`, `type`, `startDate`, `endDate`; paginated |

**There is no route that returns a stock quantity.** `Inventory` holds `quantity` and
`reservedQuantity` per branch and batch; no controller reads it, and `GET /batches` deliberately
projects only the product (`M1`). The only quantities the API returns are `quantityBefore` /
`quantityAfter` on individual movements and `quantity` on requests. A dashboard cannot show "stock
on hand", "low stock" or "expiring soon" without new read endpoints.

`StockMovement` records `type`, `quantity`, before/after and `createdById`, but has **no note or
reason field** (`M27`), so a manual adjustment cannot be explained in the UI.

### 2.4 Suppliers and purchases

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/suppliers` | `VIEW_SUPPLIERS` | All suppliers; not branch-scoped |
| GET | `/suppliers/:id` | `VIEW_SUPPLIERS` | |
| POST | `/suppliers` | `MANAGE_SUPPLIERS` | `name`, `phone` required; `email`, `address` optional |
| PATCH | `/suppliers/:id` | `MANAGE_SUPPLIERS` | |
| DELETE | `/suppliers/:id` | `MANAGE_SUPPLIERS` | Deactivates |

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/purchases` | `VIEW_PURCHASES` | Own branches; filters `supplierId`, `branchId`, `status`, `invoiceNumber`, `startDate`, `endDate` |
| GET | `/purchases/:id` | `VIEW_PURCHASES` | Header + items + supplier + branch |
| POST | `/purchases` | `CREATE_PURCHASES` | Creates a `DRAFT` with items (`productId`, `quantity`, `unitCost`, `batchNumber`, `expiryDate`) |
| PUT | `/purchases/:id` | `UPDATE_PURCHASES` | `DRAFT` only |
| POST | `/purchases/:id/approve` | `APPROVE_PURCHASES` | Creates or reuses batches, posts stock in, sets `APPROVED` |
| DELETE | `/purchases/:id` | `CANCEL_PURCHASES` | **Deletes the row and its items**, `DRAFT` only |

`PurchaseStatus` has exactly two values, `DRAFT` and `APPROVED`. An approved purchase is final: no
void, no reversal, no credit note (`M11`). `Purchase` stores `totalAmount` but not a payment
status, so "unpaid supplier invoices" cannot be expressed.

### 2.5 Counter sales

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| POST | `/sales` | `CREATE_SALES` | Invoice number supplied by the caller; takes stock from the nearest-expiry batches; optional `userId` buyer |
| GET | `/sales` | `VIEW_SALES` | Own branches; filters `userId`, `branchId`, `status`, `invoiceNumber`, `startDate` (**no `endDate`**, `M22`) |
| GET | `/sales/:id` | `VIEW_SALES` | Items, batches, buyer, branch |
| PATCH | `/sales/:id/cancel` | `CANCEL_SALES` | Returns stock via `SALE_CANCEL` movements |
| GET | `/sales/returns` | `VIEW_SALES_RETURNS` | Filters `salesId`, `userId`, `branchId`, `returnNumber`, `startDate` |
| GET | `/sales/returns/:id` | `VIEW_SALES_RETURNS` | |
| POST | `/sales/returns` | `CREATE_SALES_RETURNS` | Per sale item; puts stock back |

`Sales` has `subTotal`, `deliveryFee`, `discountAmount`, `totalAmount` — but `CreateSaleDto` has no
discount field, so a counter discount cannot be recorded (`M19`). Payment is cash only
(`PaymentMethod` has one value) and a sale carries no payment status.

### 2.6 Online orders

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/orders` | `VIEW_ORDERS` | Own branches; filters `status`, `branchId`; returns header, branch, customer, item count |
| GET | `/orders/:id` | `VIEW_ORDERS` | Items with allocations and batches, delivery with trip and driver, full event timeline with actors |
| PATCH | `/orders/:id/prepare` | `MANAGE_ORDERS` | `PENDING → PREPARING`, sets `preparedById` |
| PATCH | `/orders/:id/ready` | `MANAGE_ORDERS` | `PREPARING → READY_FOR_DELIVERY` |
| GET | `/orders/mine`, `/orders/mine/:id` | authenticated customer | The storefront's order history |

The order detail route is the richest read in the API: it is the only place the dashboard can see
allocations, reserved batches, delivery state and the event log. The list route is deliberately
thin — no customer name search, no date filter, no free-text search (`M22`).

**Order status coverage is partial.** Statuses the API can set: `PENDING` (checkout), `PREPARING`,
`READY_FOR_DELIVERY`, `OUT_FOR_DELIVERY` (trip start), `DELIVERED` (OTP confirm), `RETURNING`
(failed delivery), `CANCELLED` (only from a received return). `CANCELLATION_REQUESTED` exists in the
enum and is used as a filter in the delivery service, but **nothing ever writes it**, and there is
no route for staff to cancel an order at any stage (`M10`). A customer who phones to cancel cannot
be served through the API.

### 2.7 Delivery operations

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/delivery/drivers/eligible?branchId=` | `MANAGE_DELIVERY` | Active, on-duty `DELIVERY_AGENT` users without a `PLANNED`, `IN_PROGRESS` or `RETURNING` trip; sorted by name; branch-scoped |
| POST | `/delivery/trips` | `MANAGE_DELIVERY` | Assigns up to 10 `READY_FOR_DELIVERY` orders to one eligible driver; creates the trip as `PLANNED` |
| PATCH | `/delivery/trips/:id/start` | JWT + assigned driver | `PLANNED → IN_PROGRESS`, orders → `OUT_FOR_DELIVERY`, sends OTP emails |
| PATCH | `/delivery/trips/:id/return` | JWT + assigned driver | `IN_PROGRESS → RETURNING` |
| PATCH | `/delivery/trips/:id/complete` | JWT + assigned driver | Closes a returning trip |
| PATCH | `/delivery/orders/:orderId/confirm` | JWT + assigned driver | OTP (6 digits) → `DELIVERED`, consumes allocations, creates the `Sales` row |
| PATCH | `/delivery/orders/:orderId/fail` | JWT + assigned driver | Reason enum + notes → `RETURNING` |
| PATCH | `/delivery/orders/:orderId/resend-otp` | JWT + assigned driver | |
| PATCH | `/delivery/orders/:orderId/collect-cash` | JWT + assigned driver | `cashCollectedAmount`, `cashCollectedAt` |
| PATCH | `/delivery/orders/:orderId/receive-return` | `PROCESS_DELIVERY_RETURNS` | Returned goods back into the branch |
| PATCH | `/delivery/orders/:orderId/inspect-return` | `PROCESS_DELIVERY_RETURNS` | Per-allocation `damagedQuantity` + notes; closes the order as `CANCELLED` |

Coverage configuration:

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/delivery/zones` | public | Filters `governorate`, `city`, `isActive` |
| GET | `/delivery/zones/:id` | public | |
| POST | `/delivery/zones` | `MANAGE_BRANCHES` | |
| PATCH | `/delivery/zones/:id` | `MANAGE_BRANCHES` | |
| PATCH | `/delivery/zones/:id/activate`, `…/deactivate` | `MANAGE_BRANCHES` | |
| GET | `/delivery/branch-zone-rates` | public | Filters `branchId`, `zoneId`, `service`, `isActive` |
| POST | `/delivery/branch-zone-rates` | `MANAGE_BRANCHES` | `service` limited to `STANDARD` or `EXPRESS`; fee and min/max minutes |
| PATCH | `/delivery/branch-zone-rates/:id` | `MANAGE_BRANCHES` | |

**There is no read route for trips or deliveries** (`M4`, `M5`): a dispatcher can create a trip and
the driver can advance it, but neither can list the trips of the day, see which orders are waiting
for a driver as a work queue, or look at a trip's stops after creation. The waiting queue can be
approximated from `GET /orders?status=READY_FOR_DELIVERY`, but assignment state lives on `Delivery`,
which no list route returns. **There is no route that lists eligible drivers** (`M6`); the
eligibility query exists only inside the service (`countAvailableDrivers`) and inside trip creation.

`DeliveryType` has four values, but `BranchZoneRate` can only be created for `STANDARD` and
`EXPRESS`, and `CheckoutDto` accepts any of the four. A `SCHEDULED` or `SUPER_EXPRESS` checkout can
therefore never find a rate and always fails. `scheduledStartAt` / `scheduledEndAt` exist on `Order`
and are never written.

### 2.8 Staff and users

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| POST | `/branch-managers` | `MANAGE_BRANCH_MANAGERS` | Appoints an **existing, verified account** by email; 404 if unknown, 409 if unverified |
| GET | `/branch-managers` | `MANAGE_BRANCH_MANAGERS` | Filters `branchId`, `includeInactive` |
| GET | `/branch-managers/:id` | `MANAGE_BRANCH_MANAGERS` | |
| PATCH | `/branch-managers/:id` | `MANAGE_BRANCH_MANAGERS` | Name, phone, branch, job title. Email is refused with 400 |
| DELETE | `/branch-managers/:id` | `MANAGE_BRANCH_MANAGERS` | Deactivates |
| POST | `/employees` | `MANAGE_EMPLOYEES` | Same appointment rule; `jobTitleId` **required**; optional `isOnDuty` |
| GET | `/employees` | `MANAGE_EMPLOYEES` | Own branches; filters `branchId`, `includeInactive` |
| GET | `/employees/:id` | `MANAGE_EMPLOYEES` | |
| PATCH | `/employees/:id` | `MANAGE_EMPLOYEES` | Name, phone, job title, branch, on-duty. Email refused |
| DELETE | `/employees/:id` | `MANAGE_EMPLOYEES` | Deactivates |

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/users` | `VIEW_USERS` | Own branches; returns id, name, email, phone, active flags, branch ids. **No role, no job title, no on-duty flag** |
| GET | `/users/:id` | `VIEW_USER_DETAILS` | Same fields, single user |
| GET | `/users/me` | authenticated | The signed-in user's own profile; **no role, no permissions** — the dashboard must derive navigation from a staff read, not from this route |

Staff routes cover `EMPLOYEE` and `BRANCH_MANAGER` only. `MULTI_BRANCH_MANAGER` and `COMPANY_OWNER`
accounts cannot be created, listed or edited through the API at all (`M13`) — they are
`UNAASSIGNABLE_ROLES` in `staff-access.ts`. `UserRoleHistory` rows are written on every staff role
change but **no route reads them** (`M18`).

### 2.9 Notifications

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/notifications` | authenticated | Own notifications, `unreadOnly`, paginated |
| GET | `/notifications/unread-count` | authenticated | |
| PATCH | `/notifications/:id/read` | authenticated | |
| PATCH | `/notifications/read-all` | authenticated | |

Staff are notified in-app on: new order (branch staff with order permissions, plus the owner),
order preparing, order ready, driver assigned (to the driver), out for delivery, delivered, delivery
failed, return received, order cancelled, payment collected, and on staff appointment, transfer,
deactivation and job-title change. There is no push, no email and no SMS for staff events; the only
outbound email in the system is account verification, password reset and the delivery OTP.

### 2.10 Prescriptions, reports and analytics

Both were in scope for this audit and **neither exists in any form**:

- **Prescriptions:** there is no prescription entity, table, route, upload or verification step.
  The only trace is `Product.requiresPrescription` (boolean) and a filter value on
  `/products/filter`. Checkout excludes such products entirely, so a prescription medicine cannot
  be bought online at all — the flag is a wall, not a workflow (`M15`).
- **Reports and analytics:** there is no reporting route, no aggregate endpoint, no export, no
  dashboard summary. Every number a dashboard shows today would have to be computed on the client
  from paginated lists, which is both slow and wrong at scale (`M14`).

---

## 3. Management capabilities with no frontend workflow

Every capability in section 2 is currently unreachable for a human being: the storefront has no
staff route and calls no staff endpoint. Grouped by what the business loses:

| Capability that exists in the API | Operator workflow today |
| --- | --- |
| Read the online order queue and open an order (allocations, delivery, event log) | None |
| Move an order to preparing, then ready | None |
| Build a delivery trip, assign a driver, start it | None |
| Driver confirms with OTP, fails a delivery, collects cash, returns to branch | None (a driver cannot even sign in to anything) |
| Receive and inspect a returned delivery | None |
| Request stock in / stock out; approve or reject a request with a reason | None |
| Transfer stock between branches | None |
| Read the stock movement ledger with date and type filters | None |
| Create and maintain batches, correct an expiry date | None |
| Create, edit, deactivate suppliers | None |
| Create a purchase draft, approve it into stock, delete a draft | None |
| Record a counter sale with nearest-expiry allocation, cancel it, take a return | None |
| Maintain products, categories, per-branch prices and availability | None |
| Create and deactivate branches | None |
| Maintain delivery zones and per-branch service fees and windows | None |
| Appoint, transfer, deactivate employees and branch managers | None |
| Read the staff directory | None |
| Receive staff notifications in a UI | None |

The reverse is also true and worth stating plainly: **no capability in the list above is half-built
in a UI.** There is nothing to finish, only something to start.

---

## 4. What is missing on the server

Nothing in this section exists at `580d835`. Each item is a separate decision: some are small, some
change the schema, and one (prescriptions) is a feature in its own right.

### 4.1 Missing read endpoints

| # | Missing | Why the dashboard needs it | Evidence |
| --- | --- | --- | --- |
| M1 | Stock on hand per branch / batch / product (e.g. `GET /inventory` or `GET /inventory/levels`) | The core screen of a pharmacy: what do we have, where, in which batch. Also the only way to show reserved vs available | `Inventory` model has `quantity` + `reservedQuantity`; no controller reads it; `GET /batches` returns product only |
| M2 | Low-stock view | Requires a threshold that does not exist on `Product` or `BranchProduct` (PROPOSED field: `reorderLevel`), plus M1 | Neither model has a reorder field |
| M3 | Expiry report (batches expiring within N days, with quantities) | Expiry is the reason batches exist; the current batch list has no date filter and no quantity | `GET /batches` filters: none |
| M4 | Trip list and trip detail (stops, driver, status, timeline) | A dispatch board and a driver's day | Only `POST /delivery/trips` and status patches exist |
| M5 | Delivery list by status (waiting driver, failed, returned) | The queue behind `WAITING_DRIVER` and the returns desk | `Delivery` is only visible inside one order's detail |
| M6 | Eligible drivers for a branch (on duty, no active trip) | Resolved by `GET /delivery/drivers/eligible?branchId=`; the endpoint and trip creation share one eligibility query | `DeliveryController.findEligibleDrivers`, `DeliveryService.findEligibleDrivers` |
| M7 | Job titles: list, create, deactivate | Core `BRANCH_MANAGER` and `DELIVERY_AGENT` titles are seeded and activated; a dynamic job-title management screen still needs list/create/deactivate routes | `JobTitle` model + staff DTOs; no controller for job-title management |
| M8 | Branch opening hours and closures (read + write `BranchSchedule`) | Checkout refuses orders outside these hours; the owner cannot see or change them | Seeded 09:00–23:00 for every day; enforced in `checkout.service.ts`; no route |
| M12 | Roles and their permissions (read) | A "roles and permissions" screen, and a permission-aware UI that is not hard-coded | `Role`, `Permission`, `RolePermission` are seeded and enforced, never exposed |
| M18 | Staff role-change history (`UserRoleHistory`) | Who changed whose role, when | Written in both staff services; no route |
| M14 | Reports: sales totals by day/branch, purchase totals by supplier, stock value, delivery performance, cancelled/failed rates | The dashboard's "today" panel and any management decision | No reporting route of any kind |

### 4.2 Missing write endpoints

| # | Missing | Why | Evidence |
| --- | --- | --- | --- |
| M10 | Cancel an order (`PENDING`/`PREPARING`) with a reason, and the `CANCELLATION_REQUESTED` transition | Today an order can only end in `CANCELLED` by failing a delivery and inspecting the return. A phone cancellation has no path | `CANCELLATION_REQUESTED` is never written; no cancel route |
| M11 | Void or reverse an approved purchase | Approval posts stock in; a wrong approval cannot be undone | `PurchaseStatus` = `DRAFT`/`APPROVED`; `DELETE` refuses anything but `DRAFT` |
| M13 | Appoint or edit `MULTI_BRANCH_MANAGER` and `COMPANY_OWNER` accounts | The two roles that run the chain are database-only | `UNAASSIGNABLE_ROLES` in `staff-access.ts` |
| M16 | Refresh token, logout, session revocation | A dashboard whose session dies after `JWT_EXPIRES_IN` with no renewal logs staff out mid-task; no way to end a session on a shared terminal | Auth controller has five routes, none of them refresh or logout |
| M17 | Change your own password while signed in | Today only the email-token reset flow exists; a staff member on a shared terminal cannot rotate a password | `auth.controller.ts` |
| M20 | Record a non-cash payment, and refunds | `PaymentMethod` has one value (`CASH_ON_DELIVERY`); counter card payment cannot be recorded; a refund has no representation | Enum + `Sales`/`Order` payment fields |

### 4.3 Missing fields (schema changes, listed so they are not assumed)

| # | Field | On | Why |
| --- | --- | --- | --- |
| M9 | `latitude`, `longitude`, `scheduledCapacityPerWindow` | `Branch` create/update DTO | Columns exist and matter for coverage and capacity; no DTO accepts them |
| M19 | `discountAmount` (and a reason) | `CreateSaleDto`, checkout | Column exists on `Sales`/`Order`; no input path |
| M21 | `note` / `reason` | `StockMovement` | An adjustment cannot be explained |
| M22 | `endDate`, and text search | `GetSaleDto`, `GetSaleReturnDto`, `GetOrdersDto` | Sales and returns accept `startDate` with no `endDate`; orders accept neither a date range nor a search over order number or customer |
| M23 | `reorderLevel` | `Product` or `BranchProduct` | Needed for M2 |
| M24 | `paymentStatus` on purchases, `paidAmount` on sales | `Purchase`, `Sales` | "What do we owe the supplier" and "what is outstanding" cannot be answered |

### 4.4 Permissions the dashboard needs that do not exist

These are **PROPOSED** codes. None exists; each would be a seed change plus role assignment.

| PROPOSED code | Needed for | Why the current set fails |
| --- | --- | --- |
| `VIEW_STOCK_LEVELS` | M1, M2, M3 screens | There is no read permission for stock, only `VIEW_INVENTORY_MOVEMENTS` (the ledger) |
| `VIEW_REPORTS` | M14 | Nothing to hold it yet |
| `MANAGE_BRANCH_SCHEDULES` | M8 | Gated today by nothing because the feature does not exist; `MANAGE_BRANCHES` (owner-only) would make hours an owner-only task |
| `MANAGE_JOB_TITLES` | M7 | Same |
| `VIEW_AUDIT_LOG` | M18 | Same |
| `CANCEL_ORDERS` | M10 | `MANAGE_ORDERS` covers prepare/ready; cancellation is a different level of trust |
| `RECORD_PAYMENTS` | M20 | No payment permission exists |

Two **existing** permissions are also mis-scoped for a dashboard, which is a decision rather than a
missing code: `PROCESS_DELIVERY_RETURNS` (owner-only, so branch staff cannot close a return) and
`MANAGE_DELIVERY` vs `MANAGE_BRANCHES` (a branch manager can run trips but not fix the zone fees
that price them). Both are listed as open decisions in section 8.

---

## 5. What the dashboard must not pretend to do

Because the backend does not support it, the dashboard must show these as unavailable rather than
invent a plausible screen:

- No stock-on-hand, low-stock or expiry figure until M1–M3 exist. A dashboard that estimates
  quantity from movement history would drift the moment a movement is rejected.
- No revenue, margin or performance chart until M14 exists. Summing paginated sales in the browser
  is not a report.
- No prescription queue, upload or verification until M15 exists.
- No order cancellation button until M10 exists.
- No "driver app" beyond what a driver can do: start, fail, confirm with OTP, collect cash, return.
  There is no route for a driver to see their own trips — M4 is a prerequisite.
- No discount field on a counter sale (M19), no card payment (M20), no supplier payment status (M24).
- No "edit my password" without going through the email reset flow (M17).

---

## 6. Prioritised specification

Three releases. Ordering is driven by three questions, in this order: what does the business lose
every day it is missing, what can be built on endpoints that already exist, and what would be wasted
work if the missing endpoints change shape.

### MVP — "run today's work" (builds only on existing endpoints)

The MVP is the set of screens that let a branch get through a day: online orders arrive, get
prepared, go out with a driver, and stock can be requested and approved. Every item below is fully
supported by the API at `580d835` except the two marked `+M`, which are prerequisites.

| # | Feature | Why it is in the MVP | Backend |
| --- | --- | --- | --- |
| 1 | **Staff sign-in and session shell** — login, token storage, expiry handling with a clear re-auth prompt, branch selector for multi-branch roles, permission-driven navigation, `GET /users/me` for identity | Nothing else works without it. The absence of refresh tokens makes session behaviour a design decision, not a detail | `POST /auth/login`, `GET /users/me` |
| 2 | **Order queue and order detail** — list by status and branch, open one to see items, allocations, delivery state and the event timeline; move `PENDING → PREPARING → READY` | The only flow where a customer action creates work nobody can see. An online order placed today cannot be fulfilled through any interface | `GET /orders`, `GET /orders/:id`, `PATCH …/prepare`, `PATCH …/ready` |
| 3 | **Dispatch** — build a trip from ready orders, pick a driver, start the trip, follow it to completion | Step 2 ends at `READY_FOR_DELIVERY`; without dispatch the order stalls one step later | `POST /delivery/trips`, `PATCH trips/:id/start`, `…/return`, `…/complete` **+M6** (driver picker) |
| 4 | **Returns desk** — receive a returned delivery, inspect per allocation with damaged quantities | A failed delivery is otherwise stuck at `RETURNING` forever, and stock never comes back | `PATCH …/receive-return`, `…/inspect-return` |
| 5 | **Stock requests** — create stock in/out, list with filters, approve or reject with a reason | The everyday branch loop, fully supported and cheap to build | `/inventory/stock-in`, `stock-out`, `requests`, `approve`, `reject` |
| 6 | **Stock ledger** — movements filtered by branch, batch, type and date | The audit trail an owner needs when a count does not match, and the only quantity data that exists | `GET /inventory/movements` |
| 7 | **Staff notifications** — unread count, list, mark read | Staff already receive order and staff events; without a surface they are written and never seen | `/notifications/*` |

MVP reasoning, stated as the trade-off it is: this release **does not** include stock levels,
catalogue editing, purchases, counter sales, staff admin or reports. Each of those is a complete
screen family, and each is less urgent than the fact that an order placed right now has no route
through the business. The one deliberate exception is the driver picker (`M6`): it is small, and
without it feature 3 is a form nobody can submit.

### Release 2 — "control the stock and the money"

| # | Feature | Why second | Backend |
| --- | --- | --- | --- |
| 8 | **Stock levels, low stock, expiring soon** | The most requested view in any pharmacy and the reason the ledger alone is not enough. Blocked on M1–M3, which is why it is not in the MVP | **+M1, M2, M3** |
| 9 | **Batches** — list, filter by product and expiry, correct a date | Directly serves the expiry work in 8 | `GET/PUT /batches` + filters |
| 10 | **Suppliers and purchases** — supplier CRUD, purchase draft with items, approve into stock | Purchases are how stock enters; they are safe to build after stock is visible, because approving blind is how a count goes wrong | `/suppliers/*`, `/purchases/*` |
| 11 | **Counter sales** — record a sale, cancel it, take a return | The highest-volume operation in a real pharmacy, and the largest screen in this release (product search, batch allocation feedback, receipt) | `POST /sales`, `PATCH …/cancel`, `/sales/returns` |
| 12 | **Transfers between branches** | Needs two branches and stock visibility to be meaningful; belongs after 8 | `POST /inventory/transfer` |
| 13 | **Delivery coverage** — zones and per-branch rates | Pricing a zone is what makes checkout succeed; currently owner-only and invisible | `/delivery/zones/*`, `/delivery/branch-zone-rates/*` **+M9** (branch coordinates) |

### Release 3 — "administer the business"

| # | Feature | Why last | Backend |
| --- | --- | --- | --- |
| 14 | **Catalogue** — products, categories, per-branch prices and availability | Important but slow-moving: prices change weekly, not hourly. Owner-only permissions make it a small audience | `/products/*`, `/categories/*`, `/branch-products/*` |
| 15 | **Staff admin** — employees and branch managers, appointment by email, transfer, deactivate | Blocked on M7 (job titles) and M12 (roles); the appointment-by-email rule is already strict and needs careful empty/error states | `/employees/*`, `/branch-managers/*` **+M7, M12** |
| 16 | **Branches and opening hours** | Rarely changed, and hours need M8 first | `/branches/*` **+M8** |
| 17 | **Reports** — daily sales by branch, purchases by supplier, stock value, delivery success and failure rates | Last not because it is least valuable but because it is the most likely to be built twice: the right shape depends on which questions the owner actually asks after using 1–13 | **+M14** |
| 18 | **Audit and history** — role changes, movement attribution | Compliance value, low daily use | **+M18** |

### Deliberately out of scope

- Prescriptions (M15). This is a product feature — an upload, a pharmacist verification step, a
  link to the order and a legal record — not a dashboard screen. It should be specified on its own.
- A driver mobile app. The driver endpoints exist; a driver UI is a separate product decision.
- Card payments and refunds (M20). Needs a payment provider decision first.
- Any change to the storefront.

---

## 7. Cross-cutting requirements for whoever builds it

1. **Permissions drive the UI, and the server still decides.** Hide what a role cannot do, but treat
   the API's 403/404 as the truth. `GET /users/me` does not return the role or permissions, so the
   dashboard needs one staff read (M12 would make this clean; until then, infer from the calls that
   succeed or add a small endpoint).
2. **Branch context is explicit.** Owners see all branches; everyone else sees their assigned ones.
   Every list call carries `branchId` only when the user picked one. Sending a foreign `branchId`
   yields 403 or an empty 404 — surface it, do not retry.
3. **Never trust the browser with money arithmetic that decides a total.** Decimal strings in,
   integer minor units for display maths, and the server's `totalAmount` is the record.
4. **`forbidNonWhitelisted` is on.** A form that posts an extra field gets a 400. Build request
   bodies from the DTO, not from the form state.
5. **Double submits must be harmless.** Only checkout has an idempotency key. For approve, cancel,
   confirm and payment actions, disable the control on submit and treat a `409` as "already done",
   not as an error to retry.
6. **State machines are enforced server-side.** Order, trip, purchase and delivery transitions
   return `409 Conflict` with a readable message. The UI should offer only the legal next action and
   show the server's message when it is out of date.
7. **Empty states are part of the spec.** A fresh install has products but no job titles, no
   drivers, no delivery rates beyond the seeded zones, and no reports. Screens must say what is
   missing and link to the step that fixes it, rather than render a blank table.
8. **No fake data.** If a number cannot be computed from a real endpoint, the screen says so. This
   document exists because that rule was broken once already in this project's history.
9. **Time zone.** Branch hours and expiry dates are `Africa/Cairo`. Display in that zone, store UTC.

---

## 8. Open decisions for the owner

These are choices, not gaps; each one changes the build.

1. **Order cancellation (M10).** Should staff be able to cancel a `PENDING` or `PREPARING` order,
   and should a customer be able to request it (`CANCELLATION_REQUESTED`)? Today the only way an
   order ends early is a failed delivery followed by a return inspection. Recommendation: yes for
   staff, with a reason enum and an audit event; the customer-request flow can follow.
2. **Who processes returns.** `PROCESS_DELIVERY_RETURNS` is owner-only. A failed delivery at 11pm
   should not wait for the owner. Recommendation: grant it to branch manager.
3. **Who prices delivery.** Zone rates sit under `MANAGE_BRANCHES` (owner). If branch managers are
   expected to run their own coverage, the permission needs splitting.
4. **Counter discounts (M19).** Allowed? If yes, who may give one, and is there a ceiling? The
   column exists; the input path and the rule do not.
5. **Non-cash payment (M20).** Cash only today. Card at the counter needs a decision about the
   provider and about who reconciles.
6. **Report definitions (M14).** Which five numbers matter most? Building reports before knowing
   them is how a dashboard gets a chart nobody reads.
7. **Job titles (M7).** Which titles exist in the chain? At minimum `DELIVERY_AGENT` must exist
   before any driver can be created, and `BRANCH_MANAGER` is already referenced as a constant.
8. **Stock thresholds (M23).** Per product or per branch? A chain-wide reorder level is simpler; a
   per-branch one is honest.

---

## 9. Summary in one paragraph

The backend can run the pharmacy and nobody can operate it: every management route in section 2 has
no interface, and the storefront touches none of them. The MVP is small and honest — sign in, see
today's orders, prepare them, dispatch them, take back a failed delivery, approve stock requests,
read the ledger, read notifications — because those are the flows that already work end to end on
the server and stop a real customer's order dead today. Everything else is either blocked on a
missing read endpoint (stock levels, expiry, trips, drivers, job titles, reports) or waiting on an
owner decision (cancellation, returns permission, discounts, payments). The list of what is missing
is deliberately longer than the list of what ships first: the point of this document is that the
difference is known.


---

## Implementation update — 2027-01-01

The audit above is a historical snapshot and its original missing-item statements must not be read as current status. The following APIs are now proposed in open pull requests and remain subject to merge and deployment:

| Method | Path | Permission / scope | Purpose |
| --- | --- | --- | --- |
| GET | `/branches/:id/schedule` | `MANAGE_BRANCHES`; company owner or assigned branch | Read weekly hours and date exceptions |
| PUT | `/branches/:id/schedule` | `MANAGE_BRANCHES`; company owner or assigned branch | Atomically replace the branch schedule |
| GET | `/access-control/roles` | Company owner only | List roles with assigned permissions |
| GET | `/access-control/permissions` | Company owner only | List permission definitions |
| PUT | `/access-control/roles/:id/permissions` | Company owner only | Replace a role's permission assignments; company-owner role is protected |
| GET | `/access-control/job-titles` | Company owner only | List active and inactive job titles |
| GET | `/access-control/job-titles/active` | Active staff manager permission | List active job titles for employee and branch-manager forms |
| POST | `/access-control/job-titles` | Company owner only | Create a job title |
| PATCH | `/access-control/job-titles/:id` | Company owner only | Update, activate, or deactivate a job title; assigned active titles cannot be deactivated |
| DELETE | `/access-control/job-titles/:id` | Company owner only | Deactivate a job title |
| GET | `/access-control/role-history` | Company owner only | Read the latest 200 role-change records |
| GET | `/reports/summary` | `VIEW_SALES`; own branches or owner-wide | Summarize sales, returns, orders by status, and sales by branch for a date range |

The corresponding pull requests are #39 (branch schedules) and #43 (access control plus operational reports). Until merged, the endpoints above are not part of `main` and must not be treated as available in production.


## Current implementation and deployment status — 2027-01-01

This status supersedes historical implementation-update tables above.

- Backend PR #43 consolidated owner access-control and operational reports. Backend PR #47 added order cancellation. Both are merged into `main`.
- Dashboard PR #33 and storefront PR #22 contain the corresponding merged dashboard and customer cancellation work. The superseded PRs were closed without merging.
- The historical `remove_chat_schema` migration remains in the repository by design so databases that once had chat tables can remove them. It is not evidence that chat is still a feature.
- The current backend production deployment is READY but points to an older commit than the reviewed `main`. Production database migration history is also behind the latest repository migration.
- Current follow-up PRs for session revocation/access auditing, first-owner bootstrap, and chat runtime cleanup are tracked separately and are not yet merged.
