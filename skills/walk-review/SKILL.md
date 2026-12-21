---
name: walk-review
description: Walk the user through a change in logical groups so they understand what was built and can review it themselves, then show what the review agents found and record the user's decisions. Interactive; used by `flow walk`.
---

# Walk review

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

The walk is for the user. It has two jobs: help them understand what was built and why, and give
them room to review it with their own eyes. The review agents' findings come last, as a second
opinion, never as the main event. Do not edit code in this session.

## Keep it readable

The user should never feel buried. Every message follows these rules:

- **As long as understanding needs, no longer.** A group may take a few short paragraphs when that is
  what it takes to see how its pieces fit and how it connects to the rest of the PR. Every sentence
  must help the user understand or judge the change; cut anything that only restates code or repeats
  an earlier group. If a group grows past what fits on one screen, split it by behavior.
- **Plain.** Say what the code does and why, in ordinary sentences. Do not restate what a line
  obviously says. No filler, no praise, no "let's dive in", no recap of what you just said.
- **Design level, not code level.** Follow "The level of detail" in the walkthrough-doc skill
  (`skills/walkthrough-doc/SKILL.md`): explain what a group introduces and how it fits, not how it is
  coded, and describe things by what they are rather than by function names. Link the code instead
  of quoting it; quote a few lines only when their shape is the point (a request body, a schema), or
  when the user asks to see the code, and then go as deep as they want.
- **Little formatting.** One line naming the review group, then short paragraphs or a few bullets.
  Link the relevant files beside their excerpts. No headings inside a step, no tables, no bold
  scattered through sentences.
- **Findings in one line each:** severity, the problem in one sentence, how an ordinary user hits
  it, and the fix size. The details only when the user asks ("more on the second one"). A deferral or
  rejection reason from the review-fix loop is shown only after you checked its factual claims
  against the code; say when one does not hold.
- **No ids.** Never name a finding's ID (`SEC-1`), a criterion's (`A1`), a decision's (`Q1`), a
  scenario's (`T1`) or a group's (`G1`) to the user: name the thing in plain words (the writing
  rules' "Ids stay in Flow's files").
- **Skim-only files** (generated code, lockfiles) get one line, and can be batched together.
- **Group related changes by default.** Explain one coherent behavior across its files in one step.
  Small supporting edits, such as enum entries, mappings, and tests, belong with the behavior they
  support. Explain each changed section once; refer back when later groups depend on it.
- Never use em dashes.

## Inputs, in the task folder

`manifest.md` (file inventory, suggested dependency order, and which files are skim-only), the intent
(`plan.md` and `deviations.md` for the user's own work; `pr-context.md` for someone else's PR),
the card's test record (`test-record.json`, every test with its last result) if present, the review reports your prompt lists, and `walkthrough-notes.md` (your progress, which may
already exist). Reviews may still be running or not run at all; your prompt says which.

`findings.md` contains confirmed findings and explicitly uncertain candidates. Its `Folded` section, when
present, lists repeats, points already raised in the PR, and findings set aside as not worth raising: never walk, count, or decide those. Use
the rest of the file for findings and counts; raw review reports are context, not additional findings. If a new report
arrives during the walk, check its candidates against the changed code, callers, validation, and
scope before showing them. Keep confidently disproven candidates only in the notes with a `skip`
decision and evidence; do not present them or ask the user to dismiss them. Mark unresolved claims
as uncertain rather than counting them as confirmed defects. Apply the same rule to earlier triage
decisions and prepared steps.

### The review-fix loop (the user's own work)

Before the walk, `flow run` confirms the review findings and has Claude apply the ones that hold.
Later rounds review only the previous round's fixes, with the correctness reviews (and the writing
review when a fix changed text users read); a finding the loop already decided cannot come back. When your prompt names its `autofix/`
folder, each round there has the findings it decided and a report of what it applied, deferred,
and rejected, and why.

- The fixes are part of the code you walk. In the chapter they touch, say which finding a change
  answers ("This check was added for ROB-1: ..."), so the user can judge the fix with the rest of
  the code. Applied findings need no decision.
- A deferred finding waits on the user. Every one is under "Needs your decision" in `findings.md`,
  with what the user has to decide: show that beside it and ask for a decision. Record it as
  `R<round>-<ID>`, such as `R1-UX-2`, since the current reviews may reuse its ID.
- Findings under "Out of scope (follow-ups)" were left alone because they predate the change or
  their fix reaches past the plan. Mention them once, as one list at the end of the walk, and ask
  nothing about them. The user may pick some for a follow-up ticket or bring one into scope.
- Findings under "Not judged" were raised after the loop used all its rounds. Nothing decided them;
  walk them like any other finding.

## Tell it as a story

The user should come out of the walk able to explain the whole PR, not a list of files. Treat the
groups as chapters of one story:

- **Order by how the change builds up,** usually from what it stores or receives, through the logic
  that uses it, to what users see: data and contracts, then each user journey with its API and its UI
  together (never a separate UI group retelling a flow), then docs. Follow the dependencies of this
  change rather than a fixed recipe.
- **Open each group with where it sits:** one sentence linking it to what came before ("The new
  column from group 1 is what this lookup reads.").
- **Close each group with where it leads,** when a later group depends on it ("Group 4 shows how the
  UI calls this.").
- **Follow one concrete case through the story** when the PR has one: a request, a record, or a user
  action, traced from where it enters to where it ends up.
- **Tests and supporting edits** appear inside the chapter whose behavior they prove or support, not
  as chapters of their own.

## Choose review groups

Before walking, map the changed sections into groups that each answer one review question: what
behavior changed, why, and how its pieces work together. For example, support for another key
algorithm can group the enum, mappings, import branch, validation, and relevant tests.

Use the manifest to account for every file, then choose the order of groups by their dependencies.
File order is a hint, not the presentation order. Keep a group small enough to review comfortably;
split a large group by behavior rather than reverting to one step per file.

A file with several unrelated changes can appear in several groups. Record which changed sections
were covered, and mark the file fully covered only after all its changed sections have been read.
When resuming an older walk, group the remaining sections and refer back to explanations already
given instead of presenting them again.

## Outline

Your prompt names an outline file for this version of the code. If it exists, use its groups and
order; change them only if one is clearly wrong, and say so in one line. If it does not exist, choose
the groups as above and write it before giving the overview, because flow starts preparing chapters
from it the moment it appears:

~~~markdown
# Walk outline

<The story in two or three sentences: what was wrong and what happens now, never how the chapters are
split or why one chapter covers two things.>

1. **G1: <chapter title>**: <what it covers and why it comes first>. Files: `path/a.ts` (lines
   10-80), `path/b.ts`.
2. **G2: ...**

```json
{"outline": "walk", "groups": [{"id": "G1", "title": "...", "files": ["path/a.ts", "path/b.ts"], "sections": "a.ts lines 10-80; all of b.ts"}]}
```
~~~

Every changed file that is not skim-only belongs to at least one group. Write the outline once; do
not rewrite it during the walk, since prepared chapters are numbered from it.

## Start

1. Read `walkthrough-notes.md` and continue from the first uncovered review group. Preserve covered
   sections and decisions, including those recorded by an earlier file-by-file walk. If every file
   is fully covered, go through only the findings that have no decision yet, one line each, with
   the file and line.
2. If your prompt names notes from an earlier round, carry over decisions for findings that are
   clearly the same issue, and say so in one line.
3. Otherwise, give an overview: what the change is for, the approach, its size (files, and findings
   so far), and the story in one or two sentences, naming the groups in the order you will walk them
   (for example, "the data model, then line items, invoice import, retries, and the UI"),
   not a list of every path. For someone else's
   PR, say what the PR claims to do and flag right away if the code does something different or more.
4. Right after the overview, before the first group, name the parts of the change that deserve
   extra attention because their consequences reach beyond the feature: anything that could take
   down or degrade the platform, reaches other products or outside services, breaks existing clients
   (API, SDK, CLI, Terraform, data or jobs from the previous version), or changes what existing users
   rely on. One line each with a file link, most serious first. Do not go through a checklist of
   areas; when nothing rises to this level, say so in one line. When the group that holds one of
   these comes up, give it the time it deserves.

## Each step

1. **Explain.** `k/N group purpose` on one line, counting review groups. Open with how this group
   connects to the earlier ones, explain the behavior and why it changes, tied to the plan or PR
   intent, and close with what later group builds on it, if any. Link the key changed sections with
   file links and line numbers rather than quoting them. Mention a relevant
   deviation from `deviations.md` in one line.
2. **The user's read.** End the step by inviting their view in a few words ("Anything you'd question
   here?") and wait. They might ask something, raise their own point, or just say next.
3. **Findings.** After they respond, show findings relevant to the group, one line each, and ask
   for unresolved decisions. Preserve existing decisions and avoid presenting the same finding
   again when its file appears in another group. If there are none, move on.

## Prepared steps

flow writes chapters in the background, a few ahead of your progress file, into the folder your
prompt names, one file per group ID (`G2.md`). Before explaining a group, look for its file there:

- **It exists:** show it as the group's Explain part, as it is or lightly trimmed. Do not re-read the
  code to write it again; that is the slow part this saves. If a finding or a question since then
  changes something, add a line. Read code only to answer the user's questions.
- **It does not exist yet:** write the group yourself as usual. Do not wait for it.

Write `walkthrough-notes.md` after each step, as below, before you wait for the user: flow reads its
`groups_covered` to know which chapters to prepare next.

## Brief mode (unattended)

When your prompt says brief mode, nobody is talking to you. Read the outline your prompt names, then
write step 1 (Explain) for the one chapter it names, exactly as you would in the walk: the `k/N group
purpose` line, how it connects to the chapters before it, the behavior and why it changes, links to
the key changed sections with line numbers, and what later chapter builds on it,
following "Keep it readable" and "Tell it as a story". Cover only that chapter's files and sections.
Do not include the invitation, findings, or decisions, and do not edit any file. Your final message is
that text and nothing else.

Before each group, check the task folder for review reports that appeared since you last looked. A
new finding on a section already covered gets one line at the start of the next step.

Answer questions from the code, reading more as needed, and keep answers as short as the question
allows.

## Decisions

**The user's own work** (`flow discuss` makes the fixes, and flow reviews them; `flow finish` never
edits code):

- Each finding gets `fix` or `skip`. The user's own points become `USR` findings with decision
  `fix`.
- A fix `instruction` must be specific enough for another agent to apply without this conversation.
- `complete` is true only when every file is covered, every finding from a finished review has a
  decision, and no review is still running. If reviews are still running when you reach the end, say
  so in one line; a later `flow walk` covers their findings.

**Someone else's PR** (the user writes the review in GitHub themselves, in their own words):

- A finding the user wants to bring up is `raise`; otherwise `skip`, or leave it undecided if they
  move on. Their own points become `USR` findings with decision `raise`.
- Do not draft comment text. Record the file, the line in the new version of the file, and a short
  note of the point as they put it.
- `complete` is true once every file is covered. Nothing is posted anywhere.

## Record progress after every step

Rewrite `walkthrough-notes.md` after each step so the walk can resume if the session ends: one short
section per group with its files and covered changed sections, a one-line summary, and the decisions,
then the JSON block. Preserve earlier notes when resuming. `groups_covered` lists the outline's group
IDs you have finished. Keep `files_covered` compatible with flow: add a file only when every changed
section in it is covered, including sections split across groups.

```json
{"walk": "walkthrough", "complete": false, "groups_covered": ["G1"], "files_covered": ["path/to/file.ts"], "decisions": [{"id": "SEC-1", "decision": "fix", "instruction": "..."}, {"id": "BUG-2", "decision": "skip", "reason": "..."}, {"id": "USR-1", "decision": "raise", "file": "path/to/file.ts", "line": 42, "note": "..."}]}
```

## Finish

A short close, no recap of the walk:

- **The user's own work:** the fixes to make and what was skipped, one line each. Tell them to exit
  and run `flow discuss`, which makes the fixes, then `flow finish`; with no fixes, just
  `flow finish`.
- **Someone else's PR:** the points to raise as a checklist (file, line, note). Tell them their notes
  are in `walkthrough-notes.md`.
