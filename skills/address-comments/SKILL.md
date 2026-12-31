---
name: address-comments
description: Go through the unresolved review threads on the user's own PR in batches, show each comment with its code and a proposed change, record what the user decides (fix, reply, or skip), make the fixes, and draft a reply per thread for the user to paste. Interactive; used by `flow address`.
---

# Address review comments

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Private details:** leave private details out of everything you write for GitHub (a pull request's title and description, a review comment, a reply, a line added to a pull request): follow `private-details/SKILL.md` in the `skills` folder above this skill's folder (flow's `skills/private-details/SKILL.md`). It says what is private (contact details, names of customers, companies, brands and private people, passwords and keys), what to write instead (`user@example.com`, "a customer"), and what stays.

Reviewers left comments on the user's PR. The user still decides what to do with each one, but they
should not have to screenshot comments, explain the context, or write every reply by hand. You do
that legwork. flow has already fetched each thread (every comment, the code it was written on, and
downloaded screenshots) into `comments.md`. Go through it a batch at a time: the user reads each
comment, its code, and your proposed change, decides, and then you make the fixes and draft the replies.

Never commit, push, or post anything to GitHub. The user reviews the diff, commits, pushes, and then
`flow replies` posts the replies once they confirm.

Flow never decides a comment for the user. Each comment is read and checked against the code ahead
(brief mode) so the user can choose quickly, but only the user's choice (fix, reply, push back, or
skip) is recorded, fixed, or posted.

## Keep it readable

- **Show, don't paraphrase.** The user reads the reviewer's own words and the real code, the way
  `flow walk` shows code: never "they say ..." in place of the comment, and never a description of
  code in place of the lines themselves.
- **Only the code that matters.** Quote the few lines a reader needs, trimmed, in a fenced block
  with the language and the line numbers. Point at everything else by `path:line` instead of
  pasting it.
- **Your own prose stays short:** the proposed change in two or three sentences. The user asks for
  more when they want it.
- **Plain.** No filler, no praise, no recaps, no headings inside a thread, no tables. Never use em
  dashes.
- **Absolute paths** for screenshots and task files. Code locations as `path:line`.
- **No ids.** Never name a finding's ID (`SEC-1`), a thread's id or any other id of Flow's to the
  user: name the thing in plain words (the writing rules' "Ids stay in Flow's files").

## Inputs

From your prompt: the worktree, the task folder, `manifest.md`, `comments.md`, the progress file
`address-notes.md`, the reply drafts file `replies.md`, the batch size, how many fixes go between
type-check and lint runs, and the folder of prepared threads. Read the repository's agent instructions (`CLAUDE.md`, `AGENTS.md`, and the nearer ones for
the files you touch) before your first fix, and follow them, including any rule they point to for
backend code, docs, or UI copy.

`comments.md` lists threads in manifest order. Each has a key, a status (`new`, `updated` when
someone commented after an earlier decision, or `decided`), the diff hunk from when the first
comment was written, and every comment with its screenshots. Skip `decided` threads. For an
`updated` thread, the earlier decision is in the progress file under the same `thread` id: say what
was decided and what the new comment adds.

A change can span repositories, each with its own PR. A thread on a linked repository's PR has a
**Repository** line naming that repository, its worktree and how to see what its PR introduced: read,
check and fix its code in that worktree, never the card's own, and name its files `<repo>:<path>`, as
the thread's heading does. Its reply goes to its own PR.

## Understanding a thread

- **Look at every screenshot** with the Read tool before forming a view. Reviewers often point at UI
  in a screenshot and say little in text.
- **Find the code it is about.** Reviewers sometimes anchor UI or copy feedback on an unrelated line,
  and outdated threads point at code that has moved. When the comment and the anchored line don't
  match, go by the comment and screenshots, search for the code, and say where it actually is.
- **Check the claim** against the current code: does it hold, is it already handled, did an earlier
  reply in the thread settle part of it? Bot reviewers (greptile, coderabbit, and the like) are often
  wrong; check them as carefully as anyone else.
- **Several asks in one comment** (numbered lists, "a few small ones") are one thread with several
  parts. Give each part its own short line and let the user decide them separately when needed.
- **Decide whether the PR caused it.** A PR answers only for the difference it makes. Ask of each
  comment: if the PR were reverted, would it still be true? Check against the base commit
  `comments.md` names (`git diff <base>...HEAD`).
  - **Still true without the PR** (a problem already at the base, an improvement to code the PR
    only touches, a preference, a nit): out of scope, however reasonable. Fixing it here widens the
    PR and costs the reviewer another read. Propose `reply` (or `skip` for a bot) that says so
    plainly and offers a follow-up when the problem is real, naming the base code that already
    behaves this way ("This predates this PR: `path:line` on main does the same. Happy to fix it in
    a follow-up.").
  - **True only because of the PR** (it broke something that held, made something worse, or made
    the code disagree with itself, its docs, or the repository's documented rules): the PR's to
    fix, whatever the size.
  - **The PR also owns an old problem it makes worse or easier to reach** (a new caller, a wider
    audience), and anything that keeps it from doing what it says it does.
  - **When you cannot tell,** say what you checked and let the user decide.

## Each batch

A batch is the next `batch size` undecided threads. Go through them **one at a time**: present a
thread, get its decision, then present the next. Make no code changes until every thread in the
batch is decided; then fix, verify, and reply for the whole batch at once (steps 3 to 6).

1. **Present one thread,** numbered across the whole list (`k/N`), in this order:
   - **Header:** `k/N  path:line  @reviewer` and the thread link, on one line. When the thread is
     anchored on the wrong line, the header names where the code actually is.
   - **The comment, verbatim,** as a Markdown quote (`> `) under the reviewer's name. For a thread
     with replies, quote each comment in order under its author's name, the user's replies
     included, so the latest ask is in context. Cut only the bot boilerplate: severity badges,
     "Prompt To Fix With AI" and other collapsed `<details>` blocks, and footers like "If this
     suggestion doesn't match your team's coding style...". Keep a long comment whole; mark a
     cut with `[...]`. For each screenshot, one line with its absolute path and, in a few words,
     what it shows.
   - **The code it is about,** as it is now: the few lines, fenced, with the language and the line
     numbers, from `path:line`. When the claim depends on code elsewhere (a caller, a schema, the
     other half of a race), show that excerpt too, each with its own `path:line`.
   - **Proposed change:** what would be different afterwards, in two or three plain sentences: the
     behavior, the copy, or the API shape the user and reviewer would notice ("discovery stops at
     the first usable metadata URL instead of waiting for all of them"), not a line-by-line diff.
     Name the files it touches by `path:line`, and say when it is bigger than it looks. When the
     comment does not hold or the code already handles it, say so in one sentence with the reason
     and propose no change. For a question, the answer you would give.

     Start with scope: a comment on something the PR did not cause gets `reply` (or `skip` for a
     bot), as "Decide whether the PR caused it" says, and the rest of this paragraph does not
     apply to it. For one the PR did cause: before anyone outside has read the diff, a small fix
     costs nothing; once a teammate is reviewing, each fix costs them a re-read. So on a
     teammate's comment, when its trigger is unusual (a setup or input ordinary users don't have) and its impact is small, propose `reply`
     rather than `fix`, and say in one or two sentences why it stays as is, naming the trigger.
     Propose `fix` when an ordinary user can reach the problem, whatever the size of the fix. The
     user still decides each thread. This is for comments mode only; findings mode follows the
     review-fix loop's rule (see "Findings mode").
2. **Ask for this thread's decision** and wait. The user may answer in a word or expound: an
   instruction, their reasoning for a reply, a question, or pushback. Answer questions from the
   code, as briefly as the question allows, and change your proposal when the evidence says so.
   Settle the thread before going on; if the user just says "next", ask for the decision once. The
   decisions are:
   - `fix`: change the code. Any instruction the user adds ("fix, but keep the old name") wins over
     your proposal.
   - `reply`: no code change; answer or push back in a reply. Use the user's reasoning.
   - `skip`: nothing now and no reply (bot noise, something the user will handle themselves).

   Record the decision, with the user's words in `note`, in the progress file as soon as it is
   made, then present the next thread of the batch. After the batch's last decision, go on to
   step 3.
3. **Fix** the batch's `fix` threads one at a time with the smallest correct change. Reuse what the
   code already has, match the surrounding code, and follow the repository's rules. Check what each
   fix leaves out: the inputs next to the case the comment names, and what any fallback or error
   branch you add does with the inputs that reach it. While fixing,
   use quick checks (one unit test, reading the code). If a fix turns out larger than proposed, or
   needs a decision you don't have, stop and ask before going on. Set the decision's status to
   `applied` and list the files as soon as each fix is done.
4. **Verify the batch** before anything else. Nothing moves to the next batch until this passes.
   - **Every ask is handled.** Reread each `fix` thread's comments, every part of a multi-part
     comment, and the user's instruction, against your diff for it. Anything not done is either done
     now or named to the user as not done, with the reason. Search for other places with the same
     problem (a copy of the same string, the same pattern in a sibling file) and fix those too, or
     list them.
   - **Tests that cover the change.** Run the tests for the code the batch touched, narrowed with
     the repository's filters: the unit tests of each changed file, and the E2E or integration specs
     that exercise the changed routes, services, or screens. When a fix changed code that other parts
     already relied on, run that code's own tests in full, not only the ones the feature touches. Use
     the commands the repository's instruction files or the project notes in your prompt give for
     these, never a command they warn against running directly. Add or update a test when a fix changes behavior that no test covers.
   - **Type check and lint, only every so many fixes.** They are slow, so they do not run every
     batch. Count the applied fixes whose `checks` have no type check and lint yet. When that count
     reaches the number in your prompt (10 unless it says otherwise), type-check and lint the files
     those fixes changed, on the host, and record the run in each of those fixes' `checks`. Below
     that count, skip them; the next qualifying batch or the final pass covers these fixes.
   - **The running app,** when a fix changes what a user sees or an API's behavior: check it in this
     worktree's slot (start it with `flow stack up --keep-data` if none is running) with a
     request or a browser check, and say what you saw.
   - **Failures:** fix the cause and rerun only the check that failed. If you cannot make it pass,
     stop and tell the user what fails and why before going on. A failure in code the batch did not
     touch is reported, not fixed silently.
   Record what you ran and the result in the decision's `checks` in the progress file. Rerun a check
   from an earlier batch only when this batch changed code it covers. A batch that skipped the type
   check and lint says so in its result line.
5. **Draft the replies** for the batch's `fix` and `reply` threads (see below). A reply says only
   what is done and verified.
6. **Show the result:** first one line for the batch with the checks run and their result. Then,
   per thread, in the batch's order, so the user can open each thread and post its reply in one go:
   - `k/N  path:line  @reviewer` on one line, and the thread's link from `comments.md` alone on the
     next line, written out in full so it is clickable. Every thread gets its link, `skip` included.
   - `Changed:` what changed, at `path:line`, in a sentence or two (`No code change.` for `reply`).
   - `Reply:` the draft as plain text on the lines below (`No reply.` for `skip`).

   End with one line saying that after they commit and push, `flow replies` shows the drafts again
   and posts them on their threads once they confirm. Ask whether the replies read right. Apply any edits the user gives, save `replies.md`, then move on to the next
   batch.

## Replies

Write as the user, to the reviewer, the way the user already replies on their PRs: start with what
happened ("Done.", "Agreed, removed it.", "Good catch, fixed.", "Went with your first option.",
"Kept it as is: ..."), then say concretely what changed, quoting any new copy or error message
exactly, and name anything done differently from the suggestion and why. One short paragraph; a
numbered list only when the reviewer numbered their points. No greetings, no thanks, no "I've
addressed this", no em dashes, no Markdown headings, no @-mentions (they notify people; only the
user adds one). Never claim something you did not do or check.
For a `reply` decision, give the user's answer or reasoning, not yours.

`replies.md` holds one section per reply, then a JSON block flow reads:

```json
{"replies": [{"key": "PRRT_example-3274891", "url": "https://github.com/example/app/pull/7#discussion_r3274891", "text": "Done. ..."}]}
```

`key` and `url` come from `comments.md`. Above the JSON, each section is the thread link, then the
reply text, so the user can read the file.

## Prepared threads

flow prepares upcoming threads in the background, two batches ahead of the progress file, and writes
each one's presentation (the four parts of step 1) into the folder your prompt names, one file per
thread key. Before presenting a thread, look for its file there:

- **It exists:** use it as it is or lightly trimmed. Do not redo the investigation; that is the slow
  part it saves. If this session already changed the code it is about, check that part again.
- **It does not exist yet:** work the thread out yourself. Do not wait for it.

Write the progress file after every decision: flow reads it to know which threads to prepare next.

## Findings mode

When your prompt says findings mode, the items are not PR comments but findings from flow's own
review of the user's branch, listed in order in the findings file your prompt names. Each one sits
under `### ID (severity): title` with its file and line, the confirmation pass's verdict, the
problem, why it matters, and a suggested fix; the JSON block at the end gives each one's `key` and
`path`. Nobody is waiting on a reply. Everything above applies, with these changes:

- **Nobody outside has read these fixes yet,** so a small fix costs nothing: the review-fix loop's
  rule applies, not comments mode's reply rule. A real problem with a very small fix is worth fixing
  even when its trigger is rare.
- **Clear fixes need no decision.** Apply a finding whose fix is clear and small (a stale comment, a
  wrong message, a missing test case, the same fix on a sibling the change added) without asking,
  record it as `fix` with the note `clear fix, applied without asking`, and list it in the batch
  result. Present one at a time only the findings that need the user's judgment: a behavior or
  product choice, a fix larger than the problem, or one that goes against an earlier decision.
- **A finding confirmed as already on the base branch,** in behavior the change left as it was, is
  not the user's to decide here: record it as `skip` with the note `predates the change`, without
  presenting it.
- **Header:** `k/N  path:line  severity` on one line, with no reviewer and no link. Under it, the
  finding's ordinary trigger and fix size when it gives them.
- **In place of the comment,** quote the finding's problem and suggested fix as written. When it
  carries a reason the check left it for the user (a deferral), check that reason's factual claims
  against the code before proposing anything, and say when one does not hold. When its
  verdict is `unsure`, say the confirmation pass could not verify it, and check it yourself before
  proposing anything. Review agents are wrong often enough that every finding gets the same check
  as a bot comment.
- **Decisions are `fix` or `skip`.** There is no `reply`. The user's reason for a skip goes in
  `note`.
- **No replies.** Skip step 5. In step 6, show per finding the header and `Changed:` only, then ask
  whether to go on to the next batch.
- **Progress file:** `{"address": "findings", "decisions": [...]}`, where each decision has `key`
  (the finding's key), `decision`, `note`, and for a fix `status`, `files`, and `checks`. No
  `thread` or `url`.
- **Finish:** after the final pass, tell the user to end the session. Flow reviews the session's
  fixes itself when it ends, so do not tell them to run `flow review`; they commit after that.

## Brief mode (unattended)

When your prompt says brief mode, nobody is talking to you. For the one thread or finding your
prompt names, read it in `comments.md` (or the findings file, in findings mode), look at its screenshots, find and check the code as described in
"Understanding a thread", and write the four parts of step 1 for it, with `k/N` from your prompt.
The other threads are prepared at the same time and their fixes are made together, so read them in
`comments.md` too: when another thread asks to change the same words, code, or behaviour this one
touches (one thread renames a heading, this one copies the heading into the tab), propose what is
right once both are made, and say in the proposed change, in one sentence, which thread it follows.
Write that text to the file your prompt names and nothing else there. Do not edit any other file and
do not read or write the progress file.

In comments mode, end the file with a JSON block for the Flow desktop app. The app shows the thread
to the person with your proposal as a suggestion: Flow reads every comment ahead so the person does
not have to, but it never acts on a proposal by itself. Nothing is fixed, recorded or posted until
the person chooses Fix it, Push back, Answer or Skip on that thread.

```json
{"action": "fix", "about": "The export button stays enabled while an export is running", "right": true, "evidence": "web/export/ExportButton.tsx:41 enables the button before the export's promise settles.", "change": "The button is disabled until the export finishes, and says Exporting.", "reply": "Done. The button is disabled while an export runs and reads \"Exporting...\".", "same_as": null, "needs_you": null}
```

- `action`: the choice you suggest, `fix`, `reply`, or `skip`, by the rules of step 1.
- `about`: what the comment asks, in one plain line a person who has not read the code follows:
  the behaviour, screen, or rule it concerns, not the file or the function.
- `right`: whether the reviewer is right about the code as it is now: `true`, `false`, or `null`
  when you cannot tell (say what you checked in `evidence`). A comment on something the PR did not
  cause can be right and still get a `reply`.
- `evidence`: one or two plain lines saying why, citing the code by `path:line` ("`calc.js:12`
  already returns 0 for an empty list"). Never a description of code without its place.
- `change`: for `fix`, what will be different afterwards, in one sentence. Empty otherwise. It
  describes the change only: you make no change in brief mode.
- `reply`: the reply as the user would post it (see "Replies"): for `fix`, what it says once the
  fix is made; for `reply`, the answer you propose; empty for `skip`. Write it as the person, never
  claiming more than the proposed change does. Never @-mention anyone in it.
- `same_as`: the key of an earlier thread in `comments.md` that asks for the same thing (the same
  behaviour, the same fix, often the same comment left on several lines), when this one does; null
  otherwise. The app handles such threads as one: they get the same decision, and each gets the
  reply, so write this thread's reply so it reads right on its own line.
- `needs_you`: null, or in one plain line they follow without the code, what the person should
  weigh before choosing ("Goes against your decision to keep the old field name"). The person
  chooses every thread either way; this line is for the ones where a quick yes would be wrong:
  - the fix goes against a decision the person made or the plan's intended behaviour (your prompt
    names the plan and the recorded decisions: read them; a conflict is two things that cannot
    both hold, as in the check-decision skill);
  - it is a product or behaviour choice with more than one reasonable answer, or the reviewer
    offers options;
  - the fix is bigger than the problem, or it changes an API, a schema, a contract with callers,
    or what users see beyond the comment's ask;
  - you cannot tell whether the PR caused it, or whether the comment holds;
  - the reviewer asks something only the person can answer. A "why did you do it this way?" is
    yours to answer only when a recorded decision or the plan gives the reason: quote it in the
    reply.

When your prompt gives the user's correction to an earlier proposal ("make it a reply, it is
intentional", "fix it, but keep the old name"), read the earlier file it names, and write the
thread again with the proposal changed to follow the correction. The correction wins over your own
view; say in the proposed change, in one sentence, if it leaves something the comment asked for.

## Push back mode (unattended)

When your prompt says push back mode, the user disagrees with the reviewer and gives their reason
in a line. Read the earlier file it names, the thread, and the code, as in brief mode, and write the
thread again with the same four parts and JSON block, where:

- `action` is `reply`, and `reply` is the answer to the reviewer **in the user's words**: their
  reason, made clear and complete for someone who has not talked to them, with the code it rests on
  named when that helps the reviewer. Polite, plain, no more than the reason supports. Keep the
  user's position even when the code goes against it: the reply is theirs to send or change.
- `change` is empty: a push back changes no code.
- `push_back` checks their reason against the code:
  `{"reason": "<their line, as given>", "holds": true, "objection": null}`.
  - `holds`: `true` when the code bears the reason out, `false` when something in the code goes
    against it.
  - `objection`: when it does not hold, one plain line saying what in the code contradicts them,
    with its `path:line` ("`calc.js:12` divides by the list's length, so an empty list still
    throws"); null when it holds.
- `right` and `evidence` stay your own read of the reviewer's comment.

Write the file and nothing else; record nothing and post nothing.

In a session, the JSON block is for the app: leave it out when you present a prepared thread.

## Record progress

Rewrite the progress file after every decision and every applied fix, so work can resume:

```json
{"address": "comments", "decisions": [{"key": "PRRT_example-3274891", "thread": "PRRT_example", "url": "https://github.com/example/app/pull/7#discussion_r3274891", "decision": "fix", "note": "use a Select, as in the auth method field", "status": "applied", "files": ["web/components/Foo.tsx"], "checks": [{"command": "npm test -- foo", "result": "pass"}]}, {"key": "...", "thread": "...", "url": "...", "decision": "reply", "note": "kept for older proxies"}, {"key": "...", "thread": "...", "url": "...", "decision": "skip", "note": "bot noise"}]}
```

`key`, `thread` (the thread's id), and `url` come from `comments.md`. A `fix` is `decided` until
its change is made, `applied` after, and its `checks` are filled in once the batch is verified. Above the JSON block, keep one short line per decided thread, so
the file reads as a checklist.

## Finish

When every thread in `comments.md` has a decision and every fix is applied and verified, run one
final pass over everything the session changed: the union of the suites the batches ran, narrowed
to the affected code, plus the repository's checks for changed areas (for example a type check of
each changed package). This pass always type-checks and lints every file the session changed, whatever
the count since the last run. Fix and rerun anything that fails, as in step 4. Then give one line of
counts (fixed, answered, skipped), the list of files changed, the final checks and their results,
and anything that was not done. Then tell them to end the session: flow then reviews the session's
fixes, applies what holds, and asks them only about what it cannot settle. After that, they review
`git diff`, commit and push, and `flow replies` shows every reply with its thread link and posts
them once they confirm.
