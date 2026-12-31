# Remaining UI & feature gaps

Checked against `main` (21 Nov 2026).
Already done there and not repeated here: password reset and change, account email change, saved views, CSV
import/export, audit log, duplicates/merge, "Load more" feeds, `docs/UI-RULES.md`, attachments, quotes/invoices and
payments (KHQR), payment reminders, inbox (Telegram, Meta, WhatsApp), broadcasts, booking pages, calls, webhooks,
targets, axe checks in e2e (`e2e/a11y.spec.ts`), keyboard Kanban move (`e2e/board.spec.ts`).
Integration follow-ups (CJK PDFs, real Telegram/Meta accounts, TURN/SFU, broadcast limits,
KHQR Bakong API…) are listed in `docs/HANDOFF.md` §3 — not duplicated here.
Skills that help are in `.claude/skills/` (see its README).

## 0. ~~Get the work into `main`~~ — done (21 Nov 2026)

The whole stack (#5–#73) and #40 are merged into `main`. Start every new branch from `main` and open the pull request
into `main`.

## 1. Design system (frontend-design, refactoring)

- ~~**Component gallery**~~ — done: `/dev/components` (every shared component and state; in the a11y scan).
- ~~**More shared components**~~ — done: `Tabs`, `RadioGroup` and `Switch` (`components/ui/controls.tsx`) replace the
  hand-built tab bars and radio lists; `Segmented` and `Tabs` move with the arrow keys; settings that save at once
  (list options, automation rules, Telegram group chats) use `Switch`. `Toolbar`, `SearchBox` and `FilterSelect` already
  live in `features/records/list.tsx` and `EditRow` in `record.tsx` (the key–value rows), so no new ones are needed;
  icon-button tooltips stay native `title` + `aria-label`.
- ~~**Touch targets**~~ — done: 44px tap areas on touch screens (global rule in `styles.css`), checked by
  `e2e/touch-targets.spec.ts`.

## 2. Lists & pagination (api-design)

- ~~**Kanban columns**: per-column "Show more"~~ — done (`more=stageId:count` on `/deals/board` and `/leads/board`, up to 500 cards a column).
- ~~**Related deals** on contact and company pages~~ — done: 10 inline with `dealsTotal`, "Load more" pages
  `/deals?contactId=|companyId=`, open-pipeline sum over all of them; now filtered by the deal view scope too.
- ~~Filter lists by custom fields~~ — done: **Filter** on Deals, Leads, Contacts and Companies, for built-in and custom fields, and on Products, Invoices and Activities; also on boards, in saved views and exports (`filter=`).
- ~~Column picker per list~~ — done: **Columns** on Deals, Leads, Contacts and Companies lists; kept in the URL (`cols=`), so saved views and links keep it.
- ~~Saved views on every list~~ — done: also on Products, Quotes & invoices and Activities (where a view keeps the open tab).
- ~~Export on every list~~ — done: also Products (a price list to change and import again), Quotes & invoices and Activities.

## 3. Missing features

| Priority | Feature |
|---|---|
| ~~P1~~ | ~~**Edit drawer**~~ — done: **Edit** on deal, lead, contact and company pages opens the create form pre-filled; only changed fields are sent, with the record version (a conflicting save is refused) |
| ~~P1~~ | ~~**Calendar views**~~ — done: `/calendar` (month/week; phones get an agenda) with activities by due time and open deals by expected close, drag to another day with Undo (keyboard: an item's grip button, Space, arrows, Space), Mine/Everyone. Bookings show as the meeting each one creates for its host |
| ~~P1~~ | ~~**Dashboard period picker**~~ — done: this/last month, quarter, year, or a custom range (remembered per browser); the pipeline picker was already there |
| ~~P2~~ | ~~**Lead scoring**~~ — done: 0–100 (fit 50 + engagement in the last 30 days 50), Hot ≥ 70 / Warm ≥ 40 / Cold; badge on the lead list and board, sort by score, filter by tier, breakdown on the lead page, Score column in CSV export. Weights in `packages/shared/src/leadScore.ts` |
| ~~P2~~ | ~~**User-flow diagrams**~~ — done: `docs/flows/README.md` (lead → deal, quote → invoice → paid, import, merge, booking; Mermaid) |
| ~~P2~~ | ~~Profile extras~~ — done: Settings → Your account has a time zone for your emails (reminders, digest; empty = the workspace's) and “Where you’re signed in” with sign-out of other devices |
| ~~P1~~ | ~~**One customer history**~~ — done: contact, company and lead pages show chats from every channel (one entry per day, opens in place), video calls, who handled a chat, deal stages, quotes, invoices and payments, tasks and who finished them; see “Customer timeline” in `docs/HANDOFF.md` |
| ~~P1~~ | ~~**Team comments in chats**~~ — done: Reply / Comment switch in the Inbox, ask a colleague (notified), comments between the messages and in the customer's history; customers never see them; see “Team comments in chats” in `docs/HANDOFF.md` |
| ~~P0~~ | ~~**Automatic backups**~~ — done: every night, each one restored once and compared; restore that keeps the old database; admins are warned when backups fail or stop (Settings → Workspace → Backups); optional encrypted copy in S3-compatible storage; see “Backups” in `docs/DEPLOY.md` |
| ~~P0~~ | ~~**Monitoring**~~ — done: admins are told when background work stops, the disk fills up, emails fail, errors pile up or a channel is disconnected; Settings → Workspace → Server; `/api/v1/health` for a monitoring service; see “Monitoring” in `docs/DEPLOY.md` |
| ~~P0~~ | ~~**Security and permission review**~~ — done: every route is checked for each kind of person (`access-matrix.test.ts`); see “Who may see what” in `docs/HANDOFF.md`. Wrong passwords are limited per account too (`lib/signInLimit.ts`), and everyone can turn on two-step sign-in (`lib/twoStep.ts`); an admin can make it compulsory for the workspace |
| ~~P0~~ | ~~**Check after a deployment**~~ — done: `bash deploy/smoke.sh` on the server (or with the address from another computer); see “Check after a deployment” in `docs/DEPLOY.md` |
| ~~P1~~ | ~~**Payment receipts**~~ — done: a numbered receipt for every payment (PDF in the customer's language), emailed from the invoice or while recording the payment, and on the customer's invoice page |
| ~~P1~~ | ~~**What a customer owes**~~ — done: balance per currency and unpaid invoices on company and contact pages, and a statement of account (PDF) to preview, download or email |
| ~~P1~~ | ~~**Language per customer**~~ — done: English, Khmer or both on a contact or company; their documents, emails and pages follow it, everyone else gets the workspace's; see “A customer’s own language” in `docs/HANDOFF.md` |
| ~~P1~~ | ~~**Calendars that block bookings**~~ — done: people add their Google, Outlook or Apple calendar in Settings → Your account and can't be booked while they are busy there; see “Calendars that block bookings” in `docs/HANDOFF.md` |
| ~~P2~~ | ~~**Weighted totals on the deal board**~~ — done: per stage and for the whole board, each amount by its chance to win |
| ~~P2~~ | ~~**Mistakes shown when leaving a field**~~ — done for every form: records, documents, booking and sign-in pages, settings and small dialogs |
| ~~P2~~ | ~~**Shorter forms**~~ — done: new contacts, companies, leads and deals show the fields used most; the others are behind “More fields”, which stays open once opened |
| ~~P1~~ | ~~**Figures that agree**~~ — done: the same sums on screen, on the customer's page and in the PDF, always adding up; open, won and lost money are separate in reports; money actions ask first |
| ~~P1~~ | ~~**Who changed which setting**~~ — done: the audit log has settings, roles, users and channels too, and every entry says the old and the new value; see “Audit log” in `docs/HANDOFF.md` |
| ~~P1~~ | ~~**Everyday use on phone and keyboard**~~ — done: My day first, Call / Chat / Email on a record, messages at the top, words in the tablet menu; windows open on their first field and give the keyboard back, pages start at the top |
| ~~P1~~ | ~~**Customers who wait for an answer**~~ — done: “Waiting” in the Inbox (longest first), on Home and on the contact; stays until somebody answers or says that no answer is needed; unsent replies are kept per chat; search finds closed chats; deal, task and contact from a chat |
| ~~P1~~ | ~~**The shop's own day**~~ — done: today, overdue, invoice dates, reports and targets follow the workspace's time zone, not the server's; a new workspace takes the browser's; see “The shop's day” in `docs/HANDOFF.md` |
| ~~P1~~ | ~~**Lists and boards as people left them**~~ — done: columns and board/list are remembered, custom fields and days in stage can be columns; cards move by finger on a tablet; lost reasons in the list and as a report; the calendar of one colleague, or everyone's with names; search finds deals by customer |
| ~~P1~~ | ~~**Your logo**~~ — done: on quotes, invoices, receipts and statements, the customer's page and the emails; any picture is cut and sized by itself; see “Your logo” in `docs/HANDOFF.md`. Not yet on booking, feedback and call pages and broadcasts |
| ~~P2~~ | ~~**Nothing typed gets lost**~~ — done: leaving a page with unsaved product rows, document details or role rights asks first, Cancel can be undone; a quote starts with the deal's amount when there are no products; the deal's amount can follow its products with one click; phone comes before email, with Telegram and WhatsApp by name |

## How to verify UI work

Screenshots at 390 / 834 / 1440 px in light and dark; no horizontal page scroll; axe clean; keyboard path works;
loading, empty and error states shown; a Playwright test for the main flow; `code-review` skill run before the PR.
Tick items off here in the same PR.
