# HLD – Monthly Aadad Workflow & Employee Payment Collection

Scope: backend (`generatorsPosAPI`) + frontend (`generatorsPos`).
Status: **plan only** – no code changed. DB scripts already applied (see §2).

**Legend – who does what**
- 🧑 **[YOU]** = manual action on the database.
- 🤖 **[ME]** = done by the assistant in the codebase (including all Prisma work: `schema.prisma` sync, client generation, typed code).

---

## 1. Current state (what exists today)

| Area | Where | Notes |
|---|---|---|
| Aadad service/controller/routes | `src/services/aadadService.ts`, `src/controllers/aadadController.ts`, `src/routes/aadad.ts` (permission page id **10**) | Reads/writes `clients.old_addad / new_addad` directly. `moveNewToOld` = `UPDATE clients SET old_addad=new_addad`. |
| Move-new-to-old button | FE `DataEntry/UpdateAaddadData/UpdateAaddadData.tsx` → `POST /api/aadad/move-new-to-old` | **To be replaced.** |
| Employee aadad entry (mock) | FE `Actions/UpdateAaddad/FirstUpdateAaddad.tsx` (`/actions/update-aadad`) | UI already built (zone select + cards + Go Next); **Save is mocked** → becomes the employee entry screen. |
| Payment received (mock) | FE `Actions/PaymentReceived/PaymentReceived.tsx` (`/actions/payment-received`) | Already has currency, client-id input, list, confirm modal; **Save is mocked** → becomes the employee collection screen. |
| Admin receive (existing) | `receiveReceiptsService.ts` (`checkClient`, `saveReceived`) | Sets `pd_paid=1, pd_paid_ts, pd_paid_userid, pd_paid_currency` directly. Stays as the "direct" flow. |
| Payments generation | `monthlyPaymentsService.generate` | `INSERT … SELECT` into `payments_details` (affected by new NOT NULL column, see §2.2). |
| Schedules | `schedulesService.ts` | No notion of `sch_current` yet. |
| Menu / page ids | FE `AuthContext.PAGE_ID_TO_ROUTE` (1–27), `Menubar.tsx`, `Sidebar.tsx`; BE `authorize(pageId, level)` | New screens need new rows in `pages` + FE route map. |

---

## 2. Database

### 2.1 Already done (as provided)
`payments_details`: `pd_collected_emp_user_id`, `pd_emp_collected`, `pd_collected_emp_ts`.
New table `client_schedule_aadad` (`csa_client_id`, `csa_sch_id`, `csa_old`, `csa_new`, `csa_entry_ts`, `csa_approved`, `csa_approved_ts`, PK = client+schedule).
`tblschedule.sch_current`.

### 2.2 Follow-up DB changes (decided)

🧑 **[YOU]** run this SQL once (it also includes the currency column fix):

```sql
-- 1. employee-collected flag defaults to 0
ALTER TABLE `bejjany_pos_test`.`payments_details`
  MODIFY COLUMN `pd_emp_collected` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0 not yet collected by employee 1 collected';

-- 2. collection time stays NULL until the employee collects
ALTER TABLE `bejjany_pos_test`.`payments_details`
  MODIFY COLUMN `pd_collected_emp_ts` timestamp(0) NULL DEFAULT NULL COMMENT 'collection time';

-- 3. approved defaults to 0 + who entered the aadad
ALTER TABLE `bejjany_pos_test`.`client_schedule_aadad`
  MODIFY COLUMN `csa_approved` tinyint(1) NOT NULL DEFAULT 0 COMMENT '0 not approved 1 approved',
  ADD COLUMN `csa_user_id` int(11) NULL COMMENT 'FK user id, employee who entered the aadad' AFTER `csa_entry_ts`;

-- 4. index for the admin "receive from employee" list
ALTER TABLE `bejjany_pos_test`.`payments_details`
  ADD INDEX `idx_pd_emp_collection` (`pd_sch_id`, `pd_emp_collected`, `pd_paid`, `pd_collected_emp_user_id`);

-- 5. currency holds 1 = USD / 2 = LBP; tinyint(1) would be read by Prisma as Boolean
ALTER TABLE `bejjany_pos_test`.`payments_details`
  MODIFY COLUMN `pd_paid_currency` tinyint(4) NULL;
```

- **Currency**: no new column. The employee's chosen currency is stored in the existing `pd_paid_currency` at collection time (while `pd_paid = 0`), and the admin receives it as-is in the same currency. While `pd_paid=0` this column means "currency collected"; the only code reading it (`reportsService`) already restricts it to paid rows. Removing a collection resets it to `NULL`. **Encoding confirmed: `1 = USD`, `2 = LBP`.** SQL step 5 above is needed so Prisma types it as `Int` instead of `Boolean`.
- **Tracking**: only `csa_user_id` (employee who entered the aadad); `csa_entry_ts` is set by app code on each employee save. No approver user column.
- 🤖 **[ME] Prisma work** (after you ran the SQL above; nothing to undo on your side – `db pull` only reads the DB, it never changes it):
  1. `npx prisma db pull` to refresh `prisma/schema.prisma`, then review `git diff prisma/schema.prisma` so nothing unrelated changed (if it does, revert those hunks by hand; add the `client_schedule_aadad` composite id and relations if introspection omits them).
  2. `npx prisma generate` to rebuild the client.
  3. Adapt code to the new types: `pd_paid_currency` becomes `Int?` (update `reportsService` `paidCurrency` mapping, which currently does `Boolean(Number(...))`), and use the new `client_schedule_aadad` model / `sch_current` / `pd_*` fields.
  4. `npx tsc --noEmit` to verify. No `prisma migrate` / `db push`.
- **Current schedule rule**: `sch_current` is a flag per schedule; exactly **one** schedule must have it = 1. This happens when the admin **adds a new month**: `schedulesService.create` runs in one transaction that sets all other schedules to `sch_current = 0` and inserts the new one with `sch_current = 1` (an explicit `PUT /schedules/:id/current` remains for corrections). All aadad/payment endpoints look up the current schedule themselves, so the FE never sends a schedule id.

### 2.3 Parameter "x" (minimum expected consumption)
**Decided: option A** – `x` is an input on the review screen, remembered in `localStorage` and sent as a query param (`minDiff`) to the review endpoint. No DB change.

---

## 3. Part A – Aadad workflow

### 3.1 Flow overview

```
Admin: "Start Month" (replaces Move New→Old)
        │  current schedule (sch_current=1), active clients
        ▼
client_schedule_aadad:  csa_old = clients.new_addad, csa_new = NULL, csa_approved = 0
        │
Employees (zone mandatory, current schedule only, approved rows read-only)
        │  fill csa_new
        ▼
Admin Review report (highlights, inline edit, checkbox per row)
        │  "Validated"
        ▼
checked   → csa_approved=1 + clients.old_addad=csa_old, clients.new_addad=csa_new
unchecked → csa_approved stays 0 + clients.old_addad = clients.new_addad = csa_old
        │
Monthly Payments generate (unchanged; reads clients.old/new_addad)
```

### 3.2 Backend

| Method & path | Purpose | Permission |
|---|---|---|
| ~~`POST /aadad/move-new-to-old`~~ | **Remove** route, controller fn, service fn, FE call. | – |
| `POST /aadad/schedule/start` | Initialize current month (A1). | page 10, edit |
| `GET  /aadad/entries?zoneId=&status=` | Employee list (A2). | new page "Update Aadad", read |
| `PUT  /aadad/entries` | Employee bulk save (A2). | same, edit |
| `GET  /aadad/review?minDiff=` | Admin report (A3). | new page "Aadad Review", read |
| `POST /aadad/review/validate` | Admin save edits + validate (A3). | same, edit |
| `PUT  /schedules/:id/current` | Set current schedule (A0). | schedules page, edit |

Register the new static routes **before** `/:zoneId` in `routes/aadad.ts`.

**A0 – current schedule helper** (`schedulesService`): `getCurrent()` (throws `NO_CURRENT_SCHEDULE` / `MULTIPLE_CURRENT_SCHEDULES`), `setCurrent(id)`; expose `sch_current` in `ScheduleEntity` + a `GET /schedules/current`. Every endpoint below resolves the schedule server-side – **the client never sends a schedule id**, guaranteeing "current schedule only".

**A1 – Start month** (`aadadService.startMonth(userId)`), single transaction:
```sql
INSERT INTO client_schedule_aadad
  (csa_client_id, csa_sch_id, csa_old, csa_new, csa_approved)
SELECT c.client_id, :curSch, c.new_addad, NULL, 0
FROM clients c
WHERE c.client_aadad = 1             -- only metered clients (Q1)
  AND c.client_active = 1
ON DUPLICATE KEY UPDATE csa_client_id = csa_client_id;   -- idempotent, never overwrites entered data
```
Returns `{ inserted, alreadyExisting }`. Existing rows are never modified; clients added mid-month are picked up by running it again. `clients.*` is **not** modified here.

**A2 – Employee entry**
- `GET /aadad/entries`: rows where `csa_sch_id = :cur` joined with `clients` (name, order, zone). `zoneId` **required** unless `status=pending`. `status=pending` ⇒ `csa_approved = 0`, all zones (zone becomes an optional filter). Row: `clientId, clientName, zoneName, old, new, approved`.
- `PUT /aadad/entries`: body `[{clientId, newAadad}]` (old not editable by employees – Q4). Transaction; per row:
  - row must exist for the current schedule;
  - `UPDATE … WHERE csa_approved = 0` → approved rows are rejected **server-side**, not only disabled in the UI;
  - `newAadad` integer ≥ 0 (a value `< old` is allowed but flagged in the admin report);
  - set `csa_new, csa_entry_ts = NOW(), csa_user_id`.
  - Returns `{ updated, skippedApproved: [ids] }`.

**A3 – Admin review**
- `GET /aadad/review?minDiff=X`: all rows of the current schedule (+ name, zone, approved). Flags computed **server-side**:
  - `EMPTY_OLD`: `csa_old IS NULL`
  - `EMPTY_NEW`: `csa_new IS NULL` (not entered yet)
  - `EQUAL`: `csa_new = csa_old` (data wrong)
  - `LOW_CONSUMPTION`: `csa_new - csa_old < X` (suspiciously low kWh; X is the minimum expected consumption)
  - suggested extra `NEGATIVE`: `csa_new < csa_old`.
- `POST /aadad/review/validate` body `{ rows: [{clientId, old, new, checked}] }`, one transaction:
  1. Persist admin edits to `csa_old/csa_new`.
  2. Checked rows: require `csa_new IS NOT NULL` (otherwise reject the whole request listing offending ids); set `csa_approved=1, csa_approved_ts=NOW()`; `UPDATE clients c JOIN client_schedule_aadad csa … SET c.old_addad=csa.csa_old, c.new_addad=csa.csa_new, c.client_userid=:user`.
  3. Unchecked rows: `csa_approved=0`; `UPDATE clients … SET c.old_addad=csa.csa_old, c.new_addad=csa.csa_old`.
  4. Only submitted rows are touched; returns `{approved, reverted}` counts.
- Admin may re-edit approved rows (override); employees never can.

### 3.3 Frontend

| Screen | File | Change |
|---|---|---|
| Update Aadad Data (admin) | `DataEntry/UpdateAaddadData/UpdateAaddadData.tsx` | Remove move-new-to-old button, confirm modal, `handleMoveConfirm`. Add **"Start Month"** button (confirm: "Create aadad entries for <Month/Year> for N active clients?") → `POST /aadad/schedule/start`; show counts. |
| **Employee entry** | `Actions/UpdateAaddad/FirstUpdateAaddad.tsx` (`/actions/update-aadad`) | Replace mock: drop ADD/UPDATE mode select. Zone **required**. Load `GET /aadad/entries`. Old readonly, new editable; approved rows disabled with lock badge. Real Save → `PUT /aadad/entries`; keep "Go Next". Add **"Show only not approved (all zones)"** toggle on the **same screen** (adds a zone label per row; zone not required while on). Same screen recommended (Q5). |
| **Admin review** (new) | `Reports/AadadReview/AadadReview.tsx` + css, route e.g. `/actions/aadad-review` | Table of all current-schedule rows; optional zone filter; "x" (minimum consumption) input. Row classes: `row-empty-old`, `row-empty-new`, `row-equal`, `row-low-consumption` (+ legend). Editable old/new inputs; per-row checkbox default **checked** (header select all/none); counters (total / flagged / unchecked). **"Validated"** button → confirm modal ("X approved, Y reverted") → `POST /review/validate`. Server-rejected ids are highlighted. |

Shared building blocks already used by the mock pages: `utils/fetchData`, `useToast`, `ButtonComponent`, `ConfirmModalComp`.

---

## 4. Part B – Payment collection

### 4.1 Flow overview

```
Admin generates + prints receipts (existing)
Employee collects cash → "Payment Received" page
   batch entry → Save → pd_emp_collected=1, collected user/ts/currency
Admin "Receive from Employee" page
   choose employee → list (collected=1, paid=0) → Validated
   → pd_paid=1, pd_paid_ts, pd_paid_userid, pd_paid_currency
```
> The spec's last line says "set … to `pd_paid=0`". Treated as a typo: it must be **`pd_paid = 1`** (Q6).

### 4.2 Backend (new `employeePayments` service/controller/routes mounted at `/employee-payments`)

| Method & path | Purpose |
|---|---|
| `GET  /employee-payments/check?clientId=` | Validate a client before adding to the batch (B1). |
| `POST /employee-payments/save` | Save batch `{ currency, clientIds[] }` (B2). |
| `GET  /employee-payments/mine` | Current user's collected-not-received list (B3). |
| `DELETE /employee-payments/:pdId` | Remove a collected payment (B3). |
| `GET  /employee-payments/employees` | Employees with collected & unpaid items (admin dropdown). |
| `GET  /employee-payments/by-employee/:userId` | Admin list + totals (B4). |
| `POST /employee-payments/receive` | Admin validates (B4). |

Common rule: **current schedule only** (`schedulesService.getCurrent()`).

**B1 – check**: like `receiveReceiptsService.checkClient`, filtered on current schedule and `pd_active=1 AND pd_print=1 AND pd_paid=0 AND pd_emp_collected=0`. Errors: `NO_PENDING_PAYMENT` (404), `ALREADY_COLLECTED` (409), `ALREADY_PAID` (409). Returns `{clientId, clientName, amount}` (Q7 on `pd_print`).

**B2 – save** (transaction):
```sql
UPDATE payments_details
SET pd_emp_collected = 1,
    pd_collected_emp_user_id = :userId,
    pd_collected_emp_ts = NOW(),
    pd_paid_currency = :currency
WHERE pd_client_id IN (:ids) AND pd_sch_id = :cur
  AND pd_active=1 AND pd_paid=0 AND pd_emp_collected=0;
```
If affected rows ≠ `ids.length` → roll back and return which ids failed (race between employees). User id always from `req.user`, never from the body; validate currency against allowed values.

**B3 – remove**:
`UPDATE … SET pd_emp_collected=0, pd_collected_emp_user_id=NULL, pd_collected_emp_ts=NULL, pd_paid_currency=NULL WHERE pd_id=:id AND pd_paid=0 AND pd_emp_collected=1 AND pd_collected_emp_user_id=:me` → 0 rows ⇒ `409 CANNOT_REMOVE` (already paid or not yours) (Q8).

**B4 – admin**
- `by-employee`: `payments_details pd JOIN amperage a ON a.amp_id = pd.pd_client_pay_amp_id` where `pd_collected_emp_user_id=:userId AND pd_emp_collected=1 AND pd_paid=0 AND pd_sch_id=:cur AND pd_active=1`. Rows `{pdId, clientId, clientName, amperage (a.amp_value), amount, currency, collectedAt}` + count + totals **grouped by currency** (never mix USD and LBP).
- `receive` body `{ userId, pdIds[] }` (the ids the admin saw, so late additions aren't silently included):
```sql
UPDATE payments_details
SET pd_paid=1, pd_paid_ts=NOW(), pd_paid_userid=:admin   -- pd_paid_currency kept as collected
WHERE pd_id IN (:ids) AND pd_emp_collected=1 AND pd_paid=0 AND pd_collected_emp_user_id=:userId;
```
  Affected ≠ requested ⇒ roll back, `409 STALE_LIST`, admin refreshes.
- Amount: `pd_amt` is LBP; existing receive flow shows USD as `CEIL(pd_amt / pd_dollar_rate)` (Q9).

### 4.3 Frontend

| Screen | File | Change |
|---|---|---|
| **Employee: Payment Received** | `Actions/PaymentReceived/PaymentReceived.tsx` | Remove schedule picker (current month only; read-only label from `GET /schedules/current`). Currency mandatory before the first entry (locked once rows exist). Client-id input `autoFocus`; **Enter** → `GET /check`; success → push to list (reject duplicates), clear input; **re-focus the input in `finally`** (also after errors). Table of accepted clients + **count** and **total** footer; local row remove before save. **Save** → confirm modal "You are about to save **N** payments, total **X** <currency>" → `POST /save`; highlight failed rows on partial failure. Second section "My collected (not yet received)" from `GET /mine` with a remove button (server enforces `pd_paid=0`). |
| **Admin: Receive from employee** (new) | `Actions/ReceiveFromEmployee/ReceiveFromEmployee.tsx` + css, route `/actions/receive-from-employee` | Employee dropdown, table (client name, amperage, amount, currency, collected time), count + totals per currency, **"Validated"** button → confirm modal → `POST /receive` → refresh. |

Existing `Application/ReceiveReceipts` (`receiveReceiptsService.checkClient`/`saveReceived`) gets one change (Q10): it ignores rows with `pd_emp_collected = 1` (adds `AND pd_emp_collected = 0`), so a payment already collected by an employee can only be received through the new admin page.

---

## 5. Permissions / navigation

1. 🧑 **[YOU]** Insert the new pages + rights (SQL in §5.1). Page ids are hard-coded in backend routes and in the FE `PAGE_ID_TO_ROUTE`, so the ids below must match.
2. FE: add to `PAGE_ID_TO_ROUTE` (`context/AuthContext.tsx`), `Menubar.tsx`, `Sidebar.tsx`, `App.tsx`.
3. BE: `authorize(<pageId>, 'read'|'edit')` per §3/§4. Assign rights in `users_rights` for employee/admin groups.
4. Remove FE references to the deleted move-new-to-old call.

### 5.1 Pages & sections – prod deploy tracking (🧑 [YOU])

All new pages/sections are tracked in **[prod_deploy_pages_sections.sql](./prod_deploy_pages_sections.sql)** (idempotent; run it on PROD at the end of the migration). Any page or section added during development must be appended to that file. Permissions (`users_rights`) are handled separately later and are not in the file.

**Sections added:** `6 ACTIONS` (the DB had no "Actions" section; the 4 new pages go under it). Included in `prod_deploy_pages_sections.sql`.

**Implementation notes (page ids):** BE routes now use page 25 (UPDATE AADAD DATA) for Start Month and the legacy aadad endpoints (they used 10 = SECTIONS before, which looked like a bug), 28 employee entry, 29 payment received, 30 aadad review, 31 receive from employee. The Review and Receive screens live in `src/Actions/`.

| Page id | Name | URL | Used by |
|---|---|---|---|
| 28 | Update Aadad | `/actions/update-aadad` | Employee aadad entry (BE `/aadad/entries`) |
| 29 | Payment Received | `/actions/payment-received` | Employee collection (BE `/employee-payments` check/save/mine/delete) |
| 30 | Aadad Review | `/actions/aadad-review` | Admin review + validate (BE `/aadad/review*`) |
| 31 | Receive From Employee | `/actions/receive-from-employee` | Admin receive (BE `/employee-payments` employees/by-employee/receive) |

Existing ids (1–27) are untouched. Start Month reuses the existing "Update Aadad Data" page (FE id 25).

> ⚠️ Existing inconsistency found: `routes/aadad.ts` authorizes with page id **10**, but FE maps id 10 to `/admin/sections` and id 25 to `/dataentry/update-aaddad-data`. 🤖 [ME] will check against your `pages` table and switch the aadad routes (and Start Month) to the right id (likely 25) during implementation.

Notes: rights are read into the login token, so users must log out and back in after permissions change. No `tblcontrols` rows are needed. No other DB configuration is required (threshold `x` lives in the FE `localStorage`).

---

## 6. Impact & compatibility

- `clients.old_addad/new_addad` remain the input of `monthlyPaymentsService.generate` → **generate payments after "Validated"** (consider a warning in Monthly Payments if unapproved rows exist for the current schedule).
- Legacy `GET /aadad/zone-data`, `POST /aadad/save`, `/:zoneId*` write straight to `clients` and bypass approval. Once confirmed unused, mark them `@deprecated` (JSDoc on controller/service functions + comment on the route) and remove later (Q11). `Reports/AaddadCollection` is unaffected.
- First-month cut-over: `clients.new_addad` must hold last month's final reading before the first **Start Month**.
- Auditing: all writes carry user id + timestamp.
- Concurrency: every state change is a conditional `UPDATE … WHERE <state>` with affected-rows check; multi-row ops are transactional.

---

## 7. Delivery plan (suggested order)

| # | Task | Depends on |
|---|---|---|
| 1 | 🧑 [YOU] run the SQL in §2.2 (steps 1–5). 🤖 [ME] Prisma sync: `db pull`, review diff, `generate`, fix types (§2.2) | – |
| 2 | `sch_current` support: `create` sets the new month as current (transaction), `getCurrent`, `GET /schedules/current`, FE shows it | 1 |
| 3 | A1 Start-month endpoint + FE button; remove move-new-to-old (BE+FE) | 2 |
| 4 | A2 Employee entry API + wire `FirstUpdateAaddad.tsx` (incl. pending toggle) | 3 |
| 5 | A3 Review API + new Review screen | 4 |
| 6 | B1–B3 collection API + wire `PaymentReceived.tsx` | 1, 2 |
| 7 | B4 admin receive API + new screen | 6 |
| 8 | Pages/permissions/menu entries; end-to-end test on test DB | all |

Test focus: idempotent Start Month; approved rows rejected server-side; validate with mixed checked/unchecked; two employees collecting the same client; remove blocked when `pd_paid=1`; totals per currency; Enter/focus behaviour.

---

## 8. Decisions

1. **Q1** Start Month copies only active clients with `client_aadad = 1`.
2. **Q2** Highlight low consumption: `new − old < x`.
3. **Q3** `x` is a screen input stored in `localStorage` (option A).
4. **Q4** Employees cannot edit *old*.
5. **Q5** "Not approved" view is a toggle on the same employee screen.
6. **Q6** Admin receive sets `pd_paid = 1`.
7. **Q7** Receipt must be printed (`pd_print = 1`) before an employee can collect.
8. **Q8** Only the collecting employee can remove their own unpaid collection.
9. **Q9** Currency: `1 = USD`, `2 = LBP`; collected in one currency, received by admin in that same currency (stored in `pd_paid_currency`); totals shown per currency; amount shown = same formula as the existing receive flow (confirmed).
10. **Q10** Existing Receive Receipts ignores rows already collected by an employee.
11. **Q11** Legacy aadad endpoints are marked `@deprecated` and removed later.
