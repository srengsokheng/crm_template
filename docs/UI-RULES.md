# UI rules

How screens in this app are built. Every new or changed screen follows these rules; reviewers check against them.
The components named here live in `apps/web/src/components/ui/` and `apps/web/src/features/records/`.
(Adapted in part from the MIT-licensed `frontend-design` and `accessibility-testing` skills in
seb1n/awesome-ai-agent-skills, extended with the table, list, form and state rules they don't cover.)

## 1. Foundations

- **Colours** only through the CSS variables in `styles.css` (`--bg`, `--surface`, `--surface-2`, `--border`, `--text`,
  `--muted`) and the `brand-*` palette; status colours through `Badge` tones (`green`, `red`, `amber`, `blue`, `slate`,
  `brand`). Never hard-code hex values in components; every colour must work in light and dark.
- **Type**: Inter. Sizes in use: 11px (meta, badges), 12px (secondary), 13px (UI text, nav, table headers), 14px
  (body, inputs), 15px (record titles), 18px+ (page titles via `PageHeader`). Don't add new sizes.
- **Spacing**: Tailwind's 4px scale only (`1`=4px, `2`=8px, `3`=12px, `4`=16px, `6`=24px, `8`=32px). Cards use `p-4`,
  page sections `space-y-4`, form fields `space-y-3`.
- **Radius**: `--radius-control` (inputs, buttons) and `--radius-card` (cards, tables, dialogs). Nothing else.
- **Numbers** say what they count ("Open deals $800", not "Total"), agree with the list they open, right-aligned with `tabular` in tables; money only through `money()` from `lib/format.ts`; dates through
  `date()`, `dateTime()`, `relative()`, never `toLocaleString()` in components. Short dates (`dateTime()`, `dueLabel()`)
  add the year when it isn't this year.

## 2. Components — use these, don't rebuild them

See them all, in every state, at **`/dev/components`** (sign in; not in the menu). Add new shared components there.

| Need | Use | Notes |
|---|---|---|
| Buttons | `Button` (`primary` / default / `ghost`), `IconButton` | `IconButton` requires `label` (becomes `aria-label` + tooltip). |
| Inputs | `Input`, `Textarea`, `Select`, `Checkbox` inside `Field` | `Field` gives the label, hint, required mark and error. |
| Choices | `RadioGroup` (pick one, with hints), `Switch` (takes effect at once), `Checkbox` (saved with the form) | From `components/ui/controls.tsx`. |
| Switching views | `Tabs` (underline: what a page/card shows), `Segmented` (compact either/or in a toolbar) | Both are ARIA tabs with arrow-key movement; don't hand-build tab bars. When a page's many options would take several lines on a phone, show a `FilterSelect` there instead (`DocumentsPage`). |
| Record lists (paged) | `DataTable` + `Pagination` + `useListParams` | Filters, sort and page live in the URL. `href` makes the first column a real link. |
| Filters on a record list | `FilterSelect` for the one or two used all the time, `RecordFilters` for any field | The filters that are on show as chips that can be changed or removed. |
| Feeds and secondary lists | `FeedList` + `useFeed` | Newest first, "Load more", never silently cut off. See §3. |
| Cards / sections | `Card` (`title`, `actions`) | One card per topic; `padded={false}` for lists inside. |
| States | `Skeleton`, `EmptyState`, `ErrorState`, `Spinner` | See §5. `EmptyState main` when it is all the page shows (its title becomes the `h1`). |
| A customer's page that can't open | `PublicProblem` | Khmer and English; a bad link and a lost connection read differently. |
| Dialogs | `Dialog`, `ConfirmDialog`, `Drawer` | Destructive actions always go through `ConfirmDialog`; `DeleteButton` is the bin icon that asks first. |
| Menus / popovers | `Menu`, `Popover` | `Popover` needs a `label` (what opened, for screen readers). |
| Pickers | `EntityPicker`, `MultiEntityPicker`, `UserSelect` | Async search; never a `<select>` with every record. A new search box with results uses `useListKeys` (arrows, Enter, screen readers). |
| Page title row | `PageHeader` | Title, subtitle, actions. Also names the browser tab; a page without it renders `PageTitle`. |
| Notifications | `toast.success / toast.error` (sonner) | Success after every save; errors with the API message. They appear at the top of the screen, where they cover no Save, Send or phone menu; Alt+T brings the keyboard to them (Undo). |

If a screen needs something that isn't here, add it to `components/ui/` (with its states) instead of styling a
one-off in the feature.

## 3. Lists, tables and pagination

**No list may grow without limit, and no list may silently drop rows.**

- **Record lists** (leads, deals, contacts, companies, products, invoices, activities, audit log): `DataTable` with
  server-side `page`/`pageSize` (25/50/100) and a total, via `runList` in the API. Sort by clicking headers; search
  and filters next to the title; state in the URL so views can be shared and survive reloads.
- **Feeds** (record history, inbox conversations and messages, notifications, recycle bin, import history, run and
  delivery logs): newest first, `limit` (default 50, max 100) and an opaque `before` cursor; the API returns
  `{ data, nextCursor }` (`feedQuery` / `feedResult` in `apps/api/src/lib/list.ts`). The UI shows **"Load more"**
  while `nextCursor` is set and nothing when it isn't. Use offset paging only where a total is shown.
- **API rule**: an endpoint returning a list either pages (`runList`) or takes a cursor (`feedQuery`). A bare
  `LIMIT n` is only allowed when the UI says so in words (e.g. "the 5 most recent").
- **History entries** say what changed with both values: "Label: old → new", one line for each field, "empty" for
  nothing; values are cut at 80 characters and lists at four lines, with "Show all". Names, never ids or `{{blanks}}`.
- On phones a row is its first column with the other columns on a line under it, so nothing is out of sight; leave the
  unimportant ones out with `hideOnMobile`, or shorten one with `onPhone`. The first column always identifies the row and
  links to it. A column with `extra: true` is offered under "Columns" but not shown until somebody picks it; without a heading
  on a phone it needs a `Labelled` value. What people pick for a list (columns, board or list, whose calendar) is still there
  next time (`useLocalStorage`), and the address or a saved view comes first. Other wide tables scroll **inside** their card, never the page, and can be reached with Tab.
- Row click opens the record; checkboxes for bulk actions stop propagation. Bulk actions appear only when rows are
  selected and show how many. A new field that makes sense on many records at once goes into `FIELDS` in
  `features/records/BulkEdit.tsx` (custom fields are there by themselves).
- Long text truncates with `truncate` (and a `title` when the full value matters); never let it widen the layout. Text people
  type may have no place to break (Khmer, long words, links): use `wrap-anywhere` where it wraps, and `min-w-0` on its column.
- Text and a date on one line: truncate only the text and give the date `shrink-0`.
- A menu that scrolls sideways shows the current entry (`useCurrentInView`).

## 4. Forms

- Every input has a visible label (`Field label=…`); placeholders are examples, not labels. Required fields are marked.
- A refused form says what is wrong in words: the server's message names the first field ("First name: Required", see
  `fieldLabel` in `apps/api/src/lib/validate.ts`), and `fields` has every field's exact name to mark the inputs with.
- Validation comes from the shared zod schemas; show the API's `fields` errors next to the inputs, keep what the user
  typed, and focus the first invalid field. `useForm(initial, rules)` does this: `<form {...f.bind}>`, a `name` on every
  `Field`, `onError: f.fromError`, and `check(schema, payload, customFieldDefs)` as the rules.
- A field somebody changed is checked when they leave it, never while typing and never when it was only passed through.
  These checks inform; Save always asks the server. Plain words for limits come from `z.config` in
  `packages/shared/src/schemas.ts`, those for a workspace's own fields from `checkCustomValue`.
- Pages for customers (booking, quote) say what is wrong in the customer's language, from `customerText.ts`, never with
  the browser's own bubbles (`noValidate` on the form). A main button is never grey without a reason: it can be pressed
  and says what is missing.
- Rows and groups use the server's path as the field name (`items.1.unitPrice`, `khqr.accountId`); `errorOf('items')` gives
  the first mistake inside. The message moves with its row, and a row nobody filled in is left out instead of refused.
- What somebody typed stays in the box until it is right, also a number with a comma or an address that is none. Live
  totals count half a number as 0; money functions throw on it (`calcLine`, `moneyCompare`), so never hand them typed text.
- A setting in a list that is saved on its own (stage names, list choices) uses `SaveOnLeave` from
  `features/settings/inline.tsx`: leaving it or Enter saves, Escape brings the saved value back, and what can't be saved
  stays as typed with the reason under it. A line to add one more uses `AddOne`.
- Save, Send and Add can be pressed while something is missing and then say what. They are grey only while working, or when
  nothing has changed. What only this form can know (two passwords that differ) is refused with `f.check()` and `f.refuse(…)`
  before anything is sent.
- Checks that are more than the shape of a field are one shared function for form and server (`ruleErrors` for automation
  rules), so both say the same words. On the server `badRequest(message, { field: message })` puts them next to the field.
- Messages start with a word, not with what was typed: the first letter is shown as a capital.
- A button that works with the saved record (Send, Repeat) saves what was typed first, or shows what is wrong with it.
- A form for a new record asks for what is needed most of the time; seldom-used built-in fields go into `MoreFields`, which
  names them, remembers being open, and opens for a mistake. Required fields and the workspace's own fields stay outside;
  editing shows everything.
- The submit button is disabled while saving and shows progress ("Saving…"); Enter submits single-line forms.
- Success: close the dialog/drawer and `toast.success`. Failure: keep it open and `toast.error(errorMessage(e))`, unless
  the fields already say all of it (`fromError` returns true then).
- Fields the user's role can't change are read-only (`useFieldLock`), hidden ones aren't rendered at all.
- Destructive or irreversible actions: `ConfirmDialog` that says what happens and whether it can be undone.

## 5. States (every data view)

| State | Show |
|---|---|
| Loading | `Skeleton`s shaped like the content (rows, cards) — not a full-page spinner. |
| Empty | `EmptyState` with what will appear here, and an action if the user may create one. Different text for "no results for this search/filter" (`NoMatches`, with a button that clears them) vs "nothing yet". |
| Error | `ErrorState` with the message and **Try again**. Never a blank area. |
| Partial | "Load more" (feeds) or pagination (tables). |
| No permission | A sentence saying why (e.g. "You can read this conversation but your role can't reply"), not a disabled control with no explanation. |

## 6. Buttons and actions

- **No decorative buttons**: every button does something now. Not-yet-built features are not shown.
- One `primary` button per view (the main action). Secondary actions are default or `ghost`, or go in a `Menu`.
- Actions the user can't take are hidden (`useCan`), unless knowing they exist matters — then disabled with the reason
  in visible text.
- What can be taken back is done at once, with **Undo** in the message; only what can't (or costs money) asks first.
- A form on a page (not in a window) with a Save button calls `useUnsaved(changed)`, so nobody loses work by leaving; something on
  the same page that would replace the form goes through `leaveSafely`.
- A text somebody is writing isn't lost when they look at something else: a chat's reply and comment stay (`useDraft`).
- Labels are verbs in sentence case: "Create invoice", "Mark as paid", not "Submit" or "OK".

## 7. Layout and responsiveness

- Check every screen at **390, 834 and 1440 px, light and dark**. No horizontal page scroll at any width.
- Phones: one column; side panels stack below; list/detail screens become two screens (see the Inbox). Boards show one
  stage at a time (tabs with counts) and a "Move" button on each card instead of dragging (`PhoneBoard` in
  `features/deals/Board.tsx`). On tablets cards are dragged: use `useDragSensors`, never dnd-kit's `PointerSensor` (scrolling
  cancels it on touch screens), and always offer a way without dragging.
- Controls are at least 36px tall (`h-9`); icon-only buttons at least 28px with 8px between them; phone navigation
  items at least 44px.
- Touch screens: `styles.css` gives every button, tab, switch and menu item an invisible 44×44px tap area
  (`@media (pointer: coarse)`), and checkboxes/radios 24px — don't override `::after` on controls. New controls must be
  real `<button>`s (or carry one of those roles) to get it; `e2e/touch-targets.spec.ts` checks the main pages at 390px.
- Phones and tablets show what has to be done before the numbers ("My day" is the first card of Home). A record's phone page
  has Call, Chat and Email under the name (`ReachButtons`). The tablet menu has a word under every icon.
- A phone held sideways or with its keyboard open is very low: `short:` (max. 520px high) for screens that fill the window, such
  as a chat, so that its messages keep most of the room.
- Content max width comes from the layout (`max-w-[1600px]`); forms in dialogs, not full-width pages.
- Record pages (`RecordShell`) show details or history with a switch below 1024px, so neither is under a long scroll. A page
  without a history (`oneColumn`: quotes and invoices) shows both columns under each other instead.
- A form that can sit in a narrow column or a wide page lays itself out by its own width (`@container`, `@xl:`), not the window's.

## 8. Accessibility (WCAG 2.1 AA)

- Semantic elements first: `button` for actions, `a`/`Link` for navigation, `table` for tabular data, headings in
  order (one `h1` per page). ARIA only where HTML can't express it.
- Every control has an accessible name (label, `aria-label` on icon buttons, `alt` on images; `alt=""` for decoration).
- Visible focus on everything interactive (the default ring — don't remove outlines). Full keyboard use: Tab order
  follows the layout, Esc closes dialogs and popovers, focus returns to the trigger.
- `Dialog` and `Drawer` open on their first field (without fields: the first footer button, never the ✕; on touch screens
  the window itself, so no keyboard pops up) and give the keyboard back to where it was, also when they were opened from a
  menu (`lib/focus.ts`). A window built on Radix directly needs `useReturnFocus`. A control that has just been used must
  not become `disabled`: that throws the keyboard to the top of the page; use `aria-disabled`.
- Another page starts at its top with the focus on `<main>`; "Skip to content" is the first Tab stop.
- Motion: `styles.css` switches animations and transitions off for people who asked their device for less motion; nothing may
  depend on one being seen.
- The theme is set by `public/theme.js` before the first paint (dark pages never start light) and changed by `app/theme.ts`.
- Text contrast ≥ 4.5:1 (3:1 for large text and UI borders) in both themes; never convey meaning by colour alone
  (badges have text, errors have words).
- Content that updates by itself (inbox, toasts, upload results) is in an `aria-live` region.
- Automated: Playwright runs an axe scan (WCAG 2.1 A/AA) of every main screen in light and dark, phone layouts, and
  open dialogs/menus (`e2e/a11y.spec.ts`); serious or critical violations fail the build. Add new screens to it.
- Colour: text colour classes `text-{hue}-600` are remapped in `styles.css` to the nearest shade that passes in each
  theme; avatars use 700 shades. Check new colours with the scan rather than by eye.
- Drag and drop always has a keyboard path: a focusable handle ("Move …"; Space, arrows, Space), never a focusable
  wrapper around links or buttons.

## 9. Text

- Plain, specific words; sentence case; no jargon or internal names ("Couldn't reach the virus scanner", not
  "SCANNER_UNAVAILABLE"). Error messages say what happened and what to do.
- Use the user's terms: Leads, Deals, Contacts, Companies, Products, Invoices, Inbox.

## 10. Before opening a PR

1. Loading, empty, error (and partial) states exist and were seen.
2. Screenshots at 390 / 834 / 1440 in light and dark; no horizontal scroll.
3. Keyboard-only pass of the new flow; axe scan clean.
4. A Playwright test for the flow and API tests for every permission rule.
5. A new page is in `PAGES` (or `customerPages`) of `e2e/every-page.spec.ts`, which opens every page empty and with difficult
   data on a small phone and a tablet.
