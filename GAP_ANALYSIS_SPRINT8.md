# Sprint 8 gap analysis (HSE project, Zoho Sprints 181807000000399210)

Compared the 22 stories of "Operations, Employee Tracking & Dashboards" with the code in `src/`.
Status: **Done** / **Partial** / **Missing**. `[Y]` marks a gap that comes from the yellow-highlighted (recently edited) text of the story.
Code was read, not run: no `node_modules` and no git here, so tests/lint have not been executed.

## Cross-cutting problems (these block several stories)

| # | Problem | Where | Affects |
|---|---------|-------|---------|
| X1 | Good returns add to `stockBalances` only, no `Batch` is created, so a returned non-tracked item cannot be re-issued (issue and transfer forms need a batch) and cannot carry its remaining lifespan | `returnItem`, `returnLoan` in `store/useStore.ts` | 471 [Y], 472 [Y], 468 |
| X2 | Used/Scrap destination is the first matching location anywhere, with silent fallback to `locations[0]`. Spec: Used/Scrap location **of the same site**, and a hard block when the site has no Scrap location | `returnItem`, `returnLoan` | 472, 517 |
| X3 | `issueKit` creates one issuance per line with no shared group id. Top Job Kits counts issuances, so a 5-item kit counts 5 times; "one transaction" and multi-kit need a group reference | `issueKit`, `Dashboard.tsx` | 468 [Y], 492 |
| X4 | `IssueKitForm` keys variant/serial state by `ppeItemId`, and never passes `itemVariants` to `issueKit` (sizes are never saved). Same item in two kits breaks it | `IssueKitForm.tsx` | 468 [Y] |
| X5 | Returns write no stock movement; a partial return overwrites `issuance.quantity` (original quantity lost); Tab 1 counts return records, not quantity | `returnItem`, `Dashboard.tsx` | 489, 490 |
| X6 | Reason lists do not match the spec (Stock IN has Purchase Receipt / Stock Count Correction / Manual Correction; Stock OUT has "Stolen", no "Disposed") | `StockAdjustmentForm.tsx` | 516, 517 |

State is in-memory (zustand, no persistence), so new fields need no data migration, only tests.

## Per story

| Story | Status | What is missing |
|-------|--------|-----------------|
| 467 Issue single item | **Partial** | `[Y]` Replace flow: old item Condition (Good/Damaged/Worn Out/Lost) with the BD-I472 rules, "Replaces" picker listing the employee's active issuances, return + issue as one transaction with one signature pair, link old to new, block if new stock is out and keep the old item. Today: `replacesIssuanceId` only flips the old issuance to `replaced`, no stock effect. Quantity-above-available is blocked by the form but not by `issueItem` |
| 468 Kit issue | **Partial** | `[Y]` several kits at once, lines grouped by kit, duplicates as separate lines, X to remove a line, held-item flag with Skip/Replace, "Not issued" list, inactive-item and gender checks, variant selector per line (X4). Today: single kit, no removal, no flags |
| 470 Loan | **Partial** | `[Y]` Recipient Type, phone required (save blocked), company required, national ID/passport optional, custody on recipient, reminder to Store Keeper (with phone) as well as host. Used-location default per line exists; multi-line exists; signatures required exists |
| 471 Return loan | **Partial** | `[Y]` Lost closes the line with no movement (done in store), partial return (done), signatures required (done in UI). Missing: Good goes to the **same site** Used location as Reused with remaining lifespan kept (X1/X2), signatures not stored on the return record, "logged against the recipient" |
| 472 Return + auto-scrap | **Partial** | `[Y]` Reused keeps remaining lifespan (X1), return from the Replace button on 467/468, signatures required on the standalone return, Lost closed as Lost (today status becomes `returned`), block when site has no Scrap location (X2), movement + audit per return (X5) |
| 473 Reminders | **Partial** | `ReplacementsDue` list with lead-time overrides exists. Missing: notifications to PPE Officer and Employee, one reminder per item, nightly job, email, yellow/red Upcoming/Overdue on the dashboard. Needs a backend for email/nightly (see question) |
| 486 Export/Import catalog | **Appears done** | export, template, import modes, preview counts, error report and tests exist. Not re-verified: large-file background processing and "notify when done" |
| 488 Employee list | **Partial** | no Site/Department or Job Position filter, no photo, no "Employee Master unreachable" banner (needs backend) |
| 489 Employee details + timeline + PDF | **Partial** | no Basic Info / Timeline tabs, no Email/Photo, timeline lacks Batch, Issued By, Condition at Issue, Return Date + Return Condition (X5), no "Load more", Currently Held shown in a separate table. PDF export exists |
| 490 Tab 1 trend | **Partial** | buckets of 5/15 days instead of per day, no Custom range, no drag-to-zoom + Reset Zoom, no "No activity" watermark, Returned counts records not units (X5), scrapped not scoped to the user's locations |
| 491 Tab 2 capacity | **Partial** | spec: Available / **Reserved** / Empty. The data model has no reservation concept, the code shows Quarantined. Stock grid is a side panel, not the Stock Levels grid on the same screen; no X to clear; hover tooltip is a plain `title` |
| 492 Tab 3 Top kits | **Partial** | no Today/Week/Month filter (counts all time), not scoped to the user's locations, inactive/trashed kits not excluded (X3 overcount), stock health uses all locations, no-stock kit is still clickable, no "Partial issue: N item(s) out" badge, no empty-period placeholder |
| 464 Transfer | **Partial** | `[Y]` New/Used tag per location, type-change confirmation (New to Used). Blocking rules, capacity warning, atomic move already exist |
| 466 Stock levels + low stock | **Partial** | Stock page already uses Available and per-location reorder level. Dashboard alerts use On Hand and the item-level level; no one-time notification per downward crossing |
| 512 Serials at stock entry | **Appears done** | serial engine, entry box, validation and tests exist. Not re-verified end to end |
| 513 Pick serials on movements | **Appears done** | picker used on issue, kit, loan, return, transfer, stock OUT. Not re-verified |
| 514 Search serial + history | **Appears done** | `SerialNumbers` page, detail panel, scoping exist. Not re-verified |
| 515 Goods Receipt / Opening Balance | **Missing (GR part)** | `[Y]` Receipt Type switch, ADJ-GR reference, Supplier / Delivery Note required, batch must be new at the location, approval only for Risk Category III, Goods Receipt allowed after Opening Balance is locked. Opening Balance exists |
| 516 Stock IN existing batch | **Partial** | `[Y]` batch must be picked from existing batches (dropdown with expiry + qty), no free text and no new batch creation (today `adjustStock` creates a new batch), reasons Found in Store / Supplier Top-up / Other (X6) |
| 517 Stock OUT | **Partial** | reasons Damaged in Store / Expired / Quarantined / Lost or Stolen / Written Off / Disposed / Other (X6); Disposed only from a Scrap location; Lost/Stolen and Written Off must not create a scrap movement; block when site has no Scrap location (X2) |
| 518 Count adjustment | **Missing** | System / Counted / Difference, always Pending Approval, approve/reject with reason, block when stock moved while pending, serial picking, ADJ-CNT reference. Type is only IN/OUT today |
| 519 Count variance report | **Missing** | filters, rows, totals (shortage, surplus, net value), Excel/PDF export, Store Keeper scoping |

## Backend-dependent requirements (no server source in this folder, only compiled `dist-server`)

- 473: email reminders and the nightly job
- 486: background processing of very large imports with a notification
- 488: "Employee Master unreachable" banner and cached list

In-app equivalents are possible (check on app load, in-app notification list, one-reminder flag), email is not.

## Proposed order

1. Shared fixes X1-X6 (per-site Used/Scrap routing with block, returned stock as a batch with remaining lifespan, return movements, kit group id)
2. 472, 467 (Replace as one transaction), 468, 470/471
3. 515, 516, 517, 518, 519, then 464 and 466
4. 488/489, then 490-492
5. 473 last

---
## Implementation status (after the work)

Done in code with tests (112 passing, `npm run build` ok): X1-X6, 464, 466, 467, 468, 470, 471, 472, 488, 489, 490, 491, 492, 515, 516, 517, 518, 519, and the in-app part of 473.
Appears done before and left as it was: 486, 512, 513, 514.

Not done (needs a backend or was left out on purpose):
- 473: email and the nightly job. In-app notifications run on app load and on every stock/issuance change.
- 486: background import of very large files with a notification.
- 488: the "Employee Master unreachable" banner and cached list.
- 491: "Reserved" has no meaning in the data model, so the bar shows quarantined stock under that name.
- 517: Disposed of a serial-tracked unit from the screen (the store supports it, the picker does not list Scrapped serials yet).
Behaviour changes to know: a Stock IN can no longer create a batch; a transfer over capacity is a warning, not a block (BD-I464); every return and loan needs both signatures in the store.
