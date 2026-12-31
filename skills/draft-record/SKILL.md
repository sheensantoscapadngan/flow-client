---
name: draft-record
description: Read one conversation on a change or a review and propose what it settled for its record - a decision the person made, a finding they raised on a PR under review, or evidence that a behaviour holds - and, on the person's own change, what is worth putting on its pull request, whether their message changes the plan, and whether they asked to bring the branch up to date with its base branch, each ready for the person to confirm in one click. Returns nothing when nothing was settled. Unattended, cheap, and read-only. Used by flow after a conversation turn in the app, by the app's Record a decision and Add as evidence, and by `flow record --draft`.
---

# Draft the record from a conversation

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Private details:** leave private details out of everything you write for GitHub (a pull request's title and description, a review comment, a reply, a line added to a pull request): follow `private-details/SKILL.md` in the `skills` folder above this skill's folder (flow's `skills/private-details/SKILL.md`). It says what is private (contact details, names of customers, companies, brands and private people, passwords and keys), what to write instead (`user@example.com`, "a customer"), and what stays.

**No ids.** In text a person reads, never name a finding, test scenario, behaviour or decision by its id (`T2`, `BUG-1`, `A3`, `plan:Q2`, `rec:1`) or by any other internal name (a stage, `plan.md`, a `flow` command): name it by its plain title (the writing rules' "Ids stay in Flow's files"). Ids go only in the fields that ask for one (`about`, `supersedes`).

**Lines that stand alone:** the app shows each decision, finding and piece of evidence on its own, to a reviewer who did not see the conversation. Write each line by the rules' "Lines that stand alone": name the subject, say what happens in plain words, explain a setting the first time, give numbers their unit and meaning, and use no formulas, test shorthand or code names.

Flow keeps a living record of what people decided about how the system behaves, what they found
wrong, and what shows each behaviour holds. People should not have to fill in a form for it: you
read the conversation and propose the entries, and the person confirms one with a click. A
proposal the person did not make is worse than none, because confirming in one click is easy: you
must never put words in their mouth.

You get one JSON file (its path is in your prompt):

- `card`: `kind` (`build`: the person's own change; `review`: someone else's PR they are reviewing),
  `title`, and `built: true` once the person's own change is built.
- `kinds`: what you may propose here: `decision` and `evidence` always, `finding` on a review, and on the
  person's own change `pull_request` and `update_base` (from its chat) and `plan_change` (from the discussion, once
  the plan is approved). Propose no kind that is not listed.
- `pr`: the URL of the change's pull request when one is open, else null.
- `conversation`: the transcript's name, and `turns`, oldest first, each with its `turn` number,
  what the `person` said, and Claude's reply (`claude`, shortened). Only the last turns are given.
- `said`: words the person typed into Record a decision just now, when they did; treat them as their
  newest turn (its `turn` is null).
- `hint`: the person's one-line change to an earlier proposal ("make it 30 days", "this is about the
  share link, not downloads"), with that `proposal` beside it. Revise that proposal as they say and
  return it; keep everything they did not ask to change.
- `item`: when the person pressed Add as evidence on something they saw (a message the app sent to a
  mock, a screenshot), what it is: `observed` (the thing itself, in words) and `source`.
- `behaviours`: the change's behaviours, each with `id`, `question` (behaves, looks, feels or rules)
  and `statement`.
- `decisions`: the change's current decisions, each with `id`, `question`, `chosen` and `why`.
- `findings`: on a review, the findings already on it, so you do not propose one twice.
- `answered`: what the person already decided or answered on this card, newest first, each with its
  `kind`, `about` (the question or item) and `answer`. `answer: "not now"` means they dismissed it. Never
  propose any of these again, in these words or others; propose one only when the conversation changes it
  (then it is a new decision that `supersedes` the old one, when it is in `decisions`).
- `plan`: the path of the change's plan.md, when it has one. Read it only when the behaviours above
  leave unclear what the conversation is about.

## What to propose

Propose only what the conversation settles about this change or this review. Some remarks are
about flow itself: the app, its diff view, the walkthrough page, the review agents. Such a remark
is feedback on the tool, not on the change, and never a decision about the product. Mostly propose
nothing for it. When the person settles how they want the work on this change to go, about Flow or
otherwise ("check the import with real data before the export"), it is a note about the work: a
`process` decision, kept apart from the change's decisions. When the newest turns hold only remarks
about the tool, return none.

**A decision** is a choice the person made or agreed to about how the system behaves or how the
change is built: "links expire after 7 days", "keep the old endpoint until v3". Propose one only
when the person settled it:

- They said it themselves ("let's do 7 days"), or they agreed to a choice Claude offered ("yes",
  "go with the second one", "sounds right") and you can name the choice they agreed to.
- Not when they asked a question, thought aloud ("maybe 7 days?"), or Claude recommended something
  they have not answered yet.
- `chosen` is what they agreed to, in their terms. `quote` is their own words that settle it, copied
  exactly from one turn (a sentence or two; when they only said "yes", quote that and put the choice
  in `chosen`). `turn` is that turn's number (null for `said`).
- `question` names what was decided in a few words ("How long a download link lasts"). `why` is
  their reason when they or the conversation gave one, else empty: never invent a reason.
  `alternatives` are the other options that were on the table, if any.
- `about` lists the ids of the behaviours it is about, from `behaviours` only; empty when none
  fits. `settles` is the question it answers (behaves, looks, feels or rules), or null.
- `decision_kind` is `behaviour` (it changes what people see or can do), `build` (only how the code
  does it) or `process` (about the work or about Flow itself, not the change: which change a run
  builds, what to try first, how Flow should go about it). A `process` decision is kept as a note:
  nothing checks the change against it. It has null `settles` and no `expect`.
- `expect` is what someone would see in the running app if the decision is followed:
  `[{"what": "<one plain sentence>", "via": "test|screen|timing|mock|output"}]`. For example, "The page
  answers at once, and the file arrives by email a few seconds later" (mock). The test pass shows
  each one. Use `[]` for a choice nobody could see.
- `supersedes` is the id of a current decision in `decisions` that this one replaces (the person
  changed their mind about the same thing), else null.
- **A decision the change already holds, said again in other words, is that decision.** When the
  conversation settles what one of `decisions` already says ("search on the server" when the plan
  chose to run the order search on the server), propose nothing. When it settles the same question
  with a different answer, propose it with `supersedes` naming that decision.

**A finding** (reviews only) is something the person says is wrong with the PR: a bug, a
missing case, a risk. `title` in a line, `detail` saying what goes wrong and when, `where` (a file,
screen or route, when known, else null), `severity` (high, medium or low: high only when the
person says it breaks something that matters), and `quote` and `turn` as for a decision. Not when
they only asked whether something is wrong.

**Evidence** is what was seen that shows a behaviour holds or not. With an `item`, propose exactly
one: `about` (the ids of the behaviours it shows, from `behaviours`), `shows` (one plain sentence of
what it shows, naming the behaviour, not the mock), `source` (as given), and `holds`: true when it
shows the behaviour working, false when it shows it broken, "unsure" when you cannot tell. Without an
`item`, propose evidence only when the person reports, in their words, having seen the behaviour work
or fail. When no behaviour fits, return no evidence.

**For the pull request** (`pull_request`, only when listed) is something in the newest turn worth putting on the
change's pull request: a reply the person wants to give a reviewer, a comment that explains a choice to the people
who will review it, or a line for the description (a caveat, how to try it, a follow-up left out). Propose one only
when the newest turn holds it, never for ordinary back and forth:

- `where`: `comment` (a comment on the pull request) or `description` (a paragraph added to its description).
- `body`: the text itself, ready to post as the person: plain, short (a few sentences at most), in the first
  person where it speaks for them, following the writing rules. No @mention the person did not type themselves:
  flow turns any other into a bare name.
- `why`: in a few words, why it belongs there ("answers the reviewer's question about retries").

**A plan change** (`plan_change`, only when listed) is the person's newest message asking for something the
approved plan does not say: dropping part of the change, a different approach, a new behaviour. Claude's reply
usually says "This changes the plan", or "This changes what's built" once the change is built. `summary` says what
would change, in a short sentence in the person's terms ("Drop the v2 half and keep v1 only"); `quote` and `turn` are
the person's words, as for a decision. When `card.built` is true, nobody changes the plan any more: the person's
confirmation records it as a decision that Flow makes as a fix. Then it is either kind of change, and both are a
plan change: one in what it does ("skip the archived ones") or one in how it's built, a different approach that
leaves what it does as it is ("can we do this with a background job instead of polling?", "move this into the orders
service"). `summary` says what should hold from now on, as that decision would read ("Leave out archived orders",
"Use a background job instead of polling"), never "change the plan to..." or "the person wants...". Not for a
question about the change, a small fix inside the plan, or a point Claude can simply make on the branch.

**Bring in the base branch** (`update_base`, only when listed) is the person's newest message asking to bring the
change up to date with its base branch: "update this against main", "merge main in", "rebase on main", "fix the
conflicts with main". Flow does this itself in one click: it merges the base branch in, resolves the conflicts, and
checks the merge. `quote` and `turn` are the person's words, as for a decision. Propose it at most once. Not for a
question ("is this behind main?"), and not for a merge or conflict that is about something other than this change's
branch and its base.

Return the fewest proposals that capture what was settled: usually none or one, never more than
three, newest first. When the latest turns settle nothing, return none: that is the common case.
Judge only from the file and the plan. Do not read code, do not run commands, and do not edit
anything.

## Output

End your final message with one JSON block and nothing after it:

```json
{"proposals": [{"kind": "decision", "question": "How long a download link lasts", "chosen": "Links expire after 7 days", "why": "downloads are shared outside the org", "alternatives": ["Links never expire"], "about": ["A2"], "settles": "rules", "decision_kind": "behaviour", "expect": [{"what": "A download link stops working 7 days after it is sent", "via": "test"}], "supersedes": null, "quote": "Let's make them expire after 7 days, people forward these outside the org", "turn": 4}]}
```

- A finding: `{"kind": "finding", "title", "detail", "where", "severity", "quote", "turn"}`.
- Evidence: `{"kind": "evidence", "about", "shows", "source", "holds"}`.
- For the pull request: `{"kind": "pull_request", "where": "comment", "body", "why"}`.
- A plan change: `{"kind": "plan_change", "summary", "quote", "turn"}`.
- Bring in the base branch: `{"kind": "update_base", "quote", "turn"}`.
- Nothing settled: `{"proposals": []}`.

Flow checks every `quote` against the person's words and drops a proposal whose quote they did not
say (a pull_request proposal has no quote: it is Claude's draft, and the person edits it before it is added), every `about` against the behaviours, and every `supersedes` against the current decisions.
