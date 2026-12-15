---
name: review-conventions
description: Check a change against the codebase's documented rules and against precedent, both the nearest similar feature as a whole and the nearest similar implementation of each unit, including which new frontend components should be modeled on existing ones. Used by the flow workflow.
---

# Conventions review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `CON`.

"Follow conventions" only works with concrete sources. Use these, and cite the one each finding rests
on.

## Documented rules

1. Instruction files: the root `CLAUDE.md` and `AGENTS.md`, plus every `CLAUDE.md` and `AGENTS.md`
   in a directory on the path of a changed file (`server/AGENTS.md`, `web/CLAUDE.md`,
   `server/src/billing/AGENTS.md`, and so on).
2. The project notes in your prompt, when there are any. They count as documented rules and name the
   repository's other rule files and when each applies.
3. Every rule file the instruction files or project notes point to for the area the change touches:
   a code quality guide for backend changes (read all of it), a design system guide for UI and
   user-visible copy, a component lifecycle guide when a shared component is used or changed, an
   analytics guide when analytics events are added or changed, and a docs style guide for changes
   to documentation.

Rules the change adds or edits in these files are part of the change under review, not conventions
to check it against: a change always agrees with a rule it wrote itself. Check against the base
version (`git show <base>:<path>`), judge each new or edited rule on its merits like any other part
of the diff, and say so when a finding rests on one.

## Precedent: the nearest similar feature

A new pattern is often an existing one done differently. Before going file by file, decide what the
change is as a whole (a new integration with OAuth, a new resource with a create sheet, a new alert
type) and name the one or two existing features most like it. Prefer features in the same product
area, then features that solve the same problem elsewhere (the existing payment provider
integration for third-party credentials, the import wizard for a multi-step create sheet, low-stock
alerts for notifications). Write them in
a `## Precedent` section before `## Findings`, with the paths you compared.

Then compare the change with them on each of these, and write one line per dimension, even when it
matches:

- **API:** route layout, request and response shapes (does the response return fields the way the
  request takes them?), status codes, limits on the same kind of value, what public docs expose
- **Audit and analytics:** which actions emit events, how many per action, and what metadata
- **Permissions:** actions, subjects, who may do what (users only, or machine identities too)
- **Data:** where config lives, how secrets are encrypted, how state is recorded
- **UI structure:** layout of pages, sheets, and steps; the navigation and the order of choices
- **UI components:** for each new screen, control, and display element, the component the precedent
  uses for the same job (the design system's `Select` rather than a styled input, plain text rather than a badge,
  the sibling sheet's layout). List the new frontend components that should be modeled on, or
  replaced by, an existing one.
- **Copy:** how the precedent words the same thing (labels, helper text, empty and error states)
- **Behavior users rely on:** variable substitution (`{{ }}`), defaults, validation messages
- **Tests:** what kinds of tests the precedent has (unit, E2E, real-database), and whether the change
  has the same kinds

Each difference must either follow a documented rule, improve on the precedent for a stated reason
(in `deviations.md` or, for a PR, `pr-context.md`), or be a finding. "The precedent does X; this
does Y; users who know X will expect X" is the shape of a good finding.

## Precedent: the nearest similar unit

Go through the manifest file by file. For each new unit (service, route file, DAL, migration, hook,
page, component), find the closest existing one of the same kind and compare structure, naming,
error handling, validation, audit logging, and wiring (dependency wiring, route
registration, query key factories).

## Ledgers

Put these before `## Findings`, after `## Precedent`. The checks above only get done for every case
when you write them down.

`## Rule ledger`, for a backend change: one line per rule in the code quality guide the instruction
files or project notes name for the backend, saying whether it applies to this change and, if it
does, whether the change keeps it, with the place you checked:

- Separate endpoints when a body field switches the operation: applies (`api/routes/invoices.ts:247`,
  `previewOnly` turns a send into a dry-run report). **Broken: CON-1.**
- Pagination when calling third-party list APIs: does not apply (no list calls).

`## UI component ledger`, for a frontend change: one line per new control or display element (inputs,
selects, toggles, radios, badges, cards, tables, tooltips, code and URL displays, text with a
font or size override), with the component the precedent uses for the same job. Using the right
component is half the check. For every `className` passed to a shared component, open the
component and say whether one of its props (`variant`, `size`, `isPending`, `isFullWidth`) already
does what the class does. A class that reproduces a prop's styling (`fill-brand-accent` where
`variant="accent"` sets exactly that) is a finding even when the component is right. Compare the
whole call with the precedent's, props and classes together, not only the component name:

- `ShippingFields.tsx:47` carrier choice as a styled radio group. Import wizard sheets use the
  design system's `Select` for the same kind of choice. **Finding: CON-2.**
- `WebhooksCard.tsx:120` endpoint URL in `font-mono`. Sibling tables show URLs in the default font.
  **Finding: CON-3.**
- `StoreConnectButton.tsx:61` `<Spinner className="m-0 shrink-0 fill-brand-accent">` in a
  button. `Spinner` has `variant="accent"` for that fill; the precedent `PaymentSetupCard.tsx:275`
  passes `className="m-0 shrink-0" variant="accent"`. **Finding: CON-4.**
- `PaymentSetupCard.tsx:274` callback URL in `CodeBlock`. Matches the precedent. **OK.**

`## Name ledger`, for any change: one line per new name a later change has to live with: database
columns and tables, request, response and config fields, enum values, and environment variables,
including internal ones that no API returns. Search the codebase for an existing name that holds the
same idea, and when one exists, compare the name, the unit, and the value that means "none" or
"unlimited" (`null`, `-1`, `0`, an empty string):

- `subscription_plans.maxSeatCount`, `null` meaning unlimited.
  `team_plans.seatLimit` holds the same seat limit, with `-1`
  meaning unlimited. **Finding: CON-4.**
- `subscription_plans.endsAt`. Same name and type as `subscriptions.endsAt`.
  **OK.**
- `widgetExportRetentionDays` (illustrative). No existing name for the idea; searched `retention`,
  `ttl`. **New.**

## What to report

- Departures from a documented rule.
- Departures from the precedent, at either level, that matter and have no stated reason: a different
  error style, a missing or extra audit event, a hand-written query where siblings use a DAL helper,
  a hand-built control where the design system has one, a new pattern where an established one
  exists.
- Bypasses of shared modules the instruction files or project notes call out (a feature that sends
  its own notifications where the docs say every notification goes through one shared module), and
  a branch for one variant without the sibling branches the docs say must move with it.
- Naming that disagrees with itself across the change or with the precedent (`Oauth` in one layer,
  `OAuth` in another), a new name or "unlimited" value for an idea the codebase already names (from
  the name ledger), and files named against the documented convention (logic in a `.types.ts`
  file that the instruction files say belongs in a `.helpers.ts` file).
- Comments that narrate code, reference tickets or plans, record change history, or no longer match
  what the code does.

Do not report formatting, import order, or anything the linter enforces. Duplication of code is the
simplicity gate's job; report it here only when it is a departure from precedent.
