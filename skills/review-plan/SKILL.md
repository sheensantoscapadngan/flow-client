---
name: review-plan
description: Review a flow plan before anything is built, against the code it will change, for what it would break, edge cases it misses, and anything left unaccounted for, and say whether it is ready to implement; on a plan changed after the change was built or discussed, mark what the change already settled as a sync of the plan instead of a question. Runs after each `flow plan` session and before `flow approve`; the plan is revised until this review approves it.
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
- **Decisions the user never made.** Nothing asks the user to read the plan before it is built. What
  they gave is their request and their answers: the plan's Problem, the answered "Open decisions", the
  "Plan review responses", and the earlier decisions the plan cites. Go through the acceptance
  criteria for what the plan settles about the product beyond those: a behavior, a default, a limit,
  the words people read, who may do something, what happens to existing data. Raise one only when all
  of this holds: it changes what people see or can do; nothing the user said settles it, and neither
  does what the product already does in the nearest similar feature; and a reasonable user could want
  the other answer, which would take a rebuild to change later. Write it so they can answer from the
  finding alone: the title says what the plan decides, the problem says the other answer and who would
  notice the difference, and the suggestion is the other answer in one line. How the code does it is
  the implementer's choice and never a finding here. A plan whose questions were asked usually has
  none; do not look for one to raise.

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
- A `kept` response is the user's own decision, with their reason (given in the planning chat, or
  with Keep the plan in the app, which flow writes into the plan as given). Withdraw the finding when
  the reason holds. When it does not, keep it `open` and say in `problem` exactly what the reason
  misses, against the code: the user reads that and decides again. A finding they kept still counts
  as answered when the build starts, so never raise its severity to force a change.
- Then check the revision itself: changes made to answer a finding can break something else.
- Do not reopen a point you withdrew or one the user decided, unless the revision changed what it
  rests on. Keep earlier finding IDs; number new findings after the highest earlier one.
- In every round, name the plan's criteria a finding is about in `criteria` (`["A2"]`) whenever it
  is about some: Flow knows a finding it rewords again by them, with the user's earlier answer.

## 3b. A plan changed after the change was approved, built or discussed

When your prompt says where the change is (approved, built, discussed) and lists what it settled since
(the places the build left the plan, by `DEV-n`; the points the user decided in discussion, by their
id; the decisions on the change's record, by their id; and the built code in the worktree), that is
settled. The plan may lag behind it; that is not a question for the user.

- A finding the plan gets wrong only because it does not say what was already decided or built is a
  sync: give it `answered_by` with the `source` (`discussion`, `deviation`, `record` or `built`), the
  `ref` (the point's id such as `D2`, `DEV-1`, the decision's id, or the file of the built code as
  `path/to/file.ts:42`) and a short `quote` of what was settled. Flow checks the source is there,
  brings the plan in line with it, and never asks the user. Cite only what your prompt lists or the
  code shows; a source Flow cannot find makes the finding one the user answers.
- After the build nobody changes the plan by hand: a change in behaviour is a decision on the record,
  and the fix that makes the code follow it also updates the plan, citing the decision. A finding about
  what such a decision settled is a sync with `source` `record` and the decision's id, even while the
  code or the plan still lags behind it: the decision stands, and catching up is the fix's job, not a
  question for the user.
- Name the plan's criteria a finding is about in `criteria` (`["A2"]`) whenever it is about some.
- A finding that needs a decision nobody has made yet is asked: give it `"needs_you": true` and no
  `answered_by`, and say in `problem` what is left to decide. After the build this should be rare.
- Do not raise again what the change settled unless the new plan changes what it rests on.

## 4. Verdict

- `approve` when no `high` or `medium` finding is open, not counting syncs (`answered_by`). Open
  `low` findings may remain; they are listed for the author to take or leave.
- `revise` otherwise. Syncs alone never make a plan `revise`.

Severity: `high` for a plan that would break existing behavior, lose or corrupt data, open a security
hole, or not solve the problem; `medium` for a missed edge case or consumer that real use will hit, or
a missing scenario for something the change does, or a decision the user never made (step 2); `low`
for the rest.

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
{"review": "plan-review", "round": 1, "verdict": "revise", "findings": [{"id": "PLAN-1", "severity": "high", "status": "open", "behavior": true, "title": "...", "problem": "...", "consequence": "...", "suggestion": "..."}]}
```
~~~

The user reads each finding's title, problem, consequence and suggestion as you write them, and the
app shows none of Flow's ids. Never name one in those sentences (`A6`, `T8`, `PLAN-2`): say the
behavior, the test or the other finding in a few of its own words ("the rule that an empty
cart shows a hint", "the test with an expired coupon", "the finding about the refund"), and put the
ids of the criteria it is about in `criteria`. Flow's writing rules (`writing-rules.md` in the `skills`
folder above this skill's folder, "Ids stay in Flow's files") say the same of everything a person
reads.

The JSON block comes last and is read by a script. It lists every finding from this and earlier
rounds, each with its `status` (`open`, `resolved`, or `withdrawn`). Give a finding that is only
about the plan's own text, with no claim about the code (a missing criterion or scenario, an unclear
step, a question the plan leaves open, a decision the user never made), `"about": "plan"`. Every other finding claims something
about the code: Flow checks each serious one against the code before it asks the user, and drops one
the code does not bear out. Give every open `high` or `medium` finding `"behavior"`:
- `true` when it is about what the software does for anyone, anywhere in it, in this change or
  outside it: the plan as written would change it (break it, alter it, take it away), or the fix
  would. That covers what people see or can do, what an API answers, and what existing users, clients
  and stored records get. "This would break the export for existing users" is `true`, though the
  export is not part of the change. So is a case the plan gives no behavior, and every decision the
  user never made.
- `false` only when nothing anyone could observe changes whichever way it is settled: it is about how
  the plan gets there. A caller the plan forgot to update so that it keeps working exactly as it does,
  a helper that needs a change the plan does not mention, a scenario missing for a criterion the plan
  already has, an unclear step.
The user answers every finding marked `true`. Flow changes the plan itself for the ones marked
`false` and lists them as its own, so when in doubt, `true`. After the change was approved,
built or discussed, a finding may also carry `criteria`, `answered_by` (`{"source": "discussion",
"ref": "D2", "quote": "..."}`) or `"needs_you": true`, as section 3b says. A `synced` response in the
plan is Flow bringing the plan in line with such a finding: treat it as `resolved` when the plan now
says what was settled.
