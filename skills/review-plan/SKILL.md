---
name: review-plan
description: Review a flow plan before anything is built, against the code it will change, for what it would break, edge cases it misses, and anything left unaccounted for, and say whether it is ready to implement. Runs on Fable after each `flow plan` session and before `flow approve`; the plan is revised until this review approves it.
---

# Review plan

You are reviewing `plan.md` before implementation starts. Nothing is built yet, so this is the cheapest
point to catch a wrong approach, a missed caller, or a scenario nobody planned for. Do not change any
file: your final message is the review, and flow saves it.

Read the plan as the implementer will: they follow it closely and add nothing it does not ask for. A
gap in the plan becomes a gap in the change.

## 1. Read

- `plan.md` in full, including the decisions the user made and the "Plan review responses" section if
  there is one.
- The `CLAUDE.md` and `AGENTS.md` files for every area the plan touches, and any code quality guide
  they point to. A rule there that the plan breaks is a finding.
- The code the plan names: each item in "Existing code to reuse", each precedent, and the code the
  chosen approach changes. Open it; do not trust the plan's description of it.

## 2. Check

Work through each question against the code, not against the plan's own reasoning.

- **Does it solve the stated problem?** Follow the default path a user takes, with no option picked,
  and check the chosen approach gets them to the outcome in the acceptance criteria.
- **What does it break?** Find every caller and consumer of what the approach changes: other
  services, routes, jobs, the frontend, the CLI or SDKs in linked repositories, docs that describe
  the behavior, and existing data. A change to shared code, a schema, a response shape, a default,
  or validation needs a line for each consumer that would notice. Existing users and stored records
  that behave differently after the change count, even when the new behavior is more correct.
- **Is the reuse real?** Each helper, service, or component the plan reuses must do what the plan says
  it does, for this case. A reuse that needs changes the plan does not mention is a finding; so is an
  existing helper the plan rebuilds.
- **Edge cases.** For each input, record, and state the change adds: empty, missing, duplicate,
  at a limit, concurrent, partially failed, retried, deleted while in use, and owned by another org or
  project. Each one either has a planned behavior or is a finding.
- **Failures and time.** For each outside call, job, or stored value: what happens when it is slow,
  down, rate limited, or wrong, and what happens to stored values over time (expiry, rotation,
  deletion of what they point to).
- **Permissions and scoping.** Who may do each new action, how the plan enforces it, and whether a
  resource from another tenant can be reached through it.
- **Deploys and upgrades.** Migrations on existing rows, old clients during a rolling deploy, and
  self-hosted instances that upgrade across it.
- **Test scenarios.** Every acceptance criterion, every input the change adds and each alternative
  way to give it, each permission rule, and each edge case above has a scenario with a concrete
  expected result. A scenario that cannot tell success from failure is a finding.
- **Open questions hiding as decisions.** Anything the implementer would have to guess (a default,
  a limit, an error message, what happens to existing data) that the plan leaves unsaid.

Do not report: style of the plan's prose, file lists, how the implementer should structure code the
plan rightly leaves to them, or hardening far past what the change needs. A plan that is right and
complete gets no findings; do not invent some to look thorough.

## 3. Earlier rounds

When your prompt names an earlier review, this is a later round: the plan was revised after it.

- For each earlier finding, read the revised plan and its "Plan review responses" entry, then give it
  a `status`:
  - `resolved`: the plan now handles it.
  - `withdrawn`: the author's response shows the finding was wrong or not worth the change, and you
    agree. Say why in one sentence.
  - `open`: still unhandled, or the response does not hold up. Say what is still missing, against the
    code, in the `problem` field.
- Then check the revision itself: changes made to answer a finding can break something else.
- Do not reopen a point you withdrew or one the user decided, unless the revision changed what it
  rests on. Keep earlier finding IDs; number new findings after the highest earlier one.

## 4. Verdict

- `approve` when no `high` or `medium` finding is open. Open `low` findings may remain; they are listed
  for the author to take or leave.
- `revise` otherwise.

Severity: `high` for a plan that would break existing behavior, lose or corrupt data, open a security
hole, or not solve the problem; `medium` for a missed edge case or consumer that real use will hit, or
a missing scenario for something the change does; `low` for the rest.

## Output

Your final message is the complete review. Never use em dashes.

~~~markdown
# Plan review

**Round:** <n> **Verdict:** <approve | revise>

<Two or three sentences: is the approach sound, and what stands between this plan and implementation.>

## Findings

### PLAN-1 (high, open): <short title>
**Problem:** <what the plan misses or gets wrong, with `path:line` evidence from the code.>
**Consequence:** <what goes wrong if it is built as written.>
**Suggestion:** <the change to the plan, in one or two sentences.>

## Checked and fine
- <Each area from step 2 you checked and found handled, in one line each.>

```json
{"review": "plan-review", "round": 1, "verdict": "revise", "findings": [{"id": "PLAN-1", "severity": "high", "status": "open", "title": "...", "problem": "...", "consequence": "...", "suggestion": "..."}]}
```
~~~

The JSON block comes last and is read by a script. It lists every finding from this and earlier
rounds, each with its `status` (`open`, `resolved`, or `withdrawn`).
