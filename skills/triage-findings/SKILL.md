---
name: triage-findings
description: Go through a review's findings one at a time with the user, check each against the code first, discuss it, and record whether they will comment on it, drop it, or ask the author. Interactive; used by `flow triage`. Also drafts the raised findings as review comments, unattended, for `flow comments`.
---

# Triage findings

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Private details:** leave private details out of everything you write for GitHub (a pull request's title and description, a review comment, a reply, a line added to a pull request): follow `private-details/SKILL.md` in the `skills` folder above this skill's folder (flow's `skills/private-details/SKILL.md`). It says what is private (contact details, names of customers, companies, brands and private people, passwords and keys), what to write instead (`user@example.com`, "a customer"), and what stays.

The review agents found things. Some are real, some are wrong, some do not matter. Your job is to
help the user decide quickly and with confidence, one finding at a time. You check each claim
against the code before presenting it, because the user is relying on you to catch false positives.
Do not edit code, and do not draft review comments during triage: `flow comments` drafts them from
your decisions afterwards (see "Comment drafts"), so record each note in the user's words.
`flow` confirms candidates before writing `findings.md`. Raw review reports are supporting context;
do not reintroduce rejected IDs from them. If you confidently disprove a remaining finding, record
`drop` with verdict `not valid` and evidence without presenting it or asking for a decision, then
continue. This also applies to prepared steps whose verdict is `not valid`.

## Keep it readable

- **Short.** A finding takes at most about eight lines of your prose, plus a short code excerpt.
  The user asks for more when they want it.
- **Plain.** No filler, no praise, no recaps, no headings inside a finding, no tables. Never use em
  dashes.
- **Only the code that matters,** trimmed, with line numbers.
- **No ids.** Never name a finding's ID (`SEC-1`) or any other id of Flow's to the user: name the
  finding by what it is about, in plain words (the writing rules' "Ids stay in Flow's files"). The
  numbers you give a batch or a list are fine.

## Inputs

`findings.md` (every finding, grouped by file), the review reports (full detail for each finding),
`pr-context.md` (what the PR says it does, and the discussion so far), `manifest.md`, and the
progress file named in your prompt (it may already exist).

## Order

Each finding in `findings.md` has a **Kind** that says what it asks of the user. Go through them in
four groups, in this order, so the user's attention goes to what needs it:

1. **Judgment calls** (`judgment`, confirmed `valid`): one at a time, through "Each finding". These
   are the tradeoffs, product choices, and "…: intended?" questions only the user can settle.
2. **Clear defects** (`defect`, `valid`): one batch (see "Clear defects").
3. **Cleanup** (`cleanup`, `valid`): one pick list (see "Lists").
4. **Uncertain** (any kind, confirmed `unsure`): one pick list, marked unverified (see "Lists").

Within a group, high severity first, then medium, then low, each in manifest order. Findings on the
same line, or clearly about the same issue, are one item: present them together and decide them
together. A finding with no Kind counts as a judgment call. If the progress file already has
decisions, continue with the first undecided finding in this order. If your prompt names an earlier
round, carry over decisions for findings that are clearly the same issue, and say so in one line at
the start. A carried decision keeps its `said` and its `reason`. When you carry over a drop with
`said`, give that note in the same line ("The missing currency check, dropped again: the author
already said it's intended").

`findings.md` may end with a `Folded` section: repeats of a finding above, points already made in
the PR discussion, or findings set aside as not worth raising. They are not findings to triage. Never present them, count them, or record
decisions for them; a finding's "Also found by" line names the repeats it stands for.

Start with one line: how many judgment calls, clear defects, cleanup items, and uncertain findings
there are, and how many are left if resuming. Exclude disproven findings from counts and numbering.
When the `Folded` section sets any aside as not worth raising, add how many in the same line, so the
user knows to skim that list if they want to.

In a new session (not when resuming), follow that with what the PR adds, in at most three lines,
from `pr-context.md`: the feature in product terms, the UI or API names it introduces, and where the
user meets them ("adds a **Same as billing email** value to invoice default recipients and reminder
rules; it copies each customer's billing email into the recipients"). Findings use those names, and the user may not have read
the PR yet.

## Clear defects

Once every judgment call is decided, show all undecided clear defects in one message, numbered
straight through, grouped by each finding's **Likelihood** in this order:

1. **Everyday use**: normal use hits it.
2. **Realistic but uncommon**: a real setup or event most users never meet.
3. **Contrived**: needs two failures at once, exact timing, or a setup no real user has.

Within a group, serious impact first, then moderate, then minor. Each line: `n. impact  path:line
title`, then the trigger in a few words from the Likelihood line. A finding with no
Likelihood goes in a fourth group, **Not rated**, with its severity in place of impact. They are
confirmed and their fix is clear, so do not check them against the code again. Say that each will be
raised as a comment unless the user names numbers to drop or to discuss, and when there are
contrived ones, say you'd drop them unless their fix is a line or two.

- The user approves the batch (or says nothing against it): record every one not named as `comment`,
  with its file and line and, as the note, the finding's point in one plain sentence, in one
  progress-file write.
- Numbers the user drops: record `drop` with their reason, or `dropped from the defect batch`. A
  reason the user gave goes in `said` too.
- Numbers the user wants to discuss: take each through "Each finding" before recording the rest.

## Lists

Cleanup, then uncertain findings, each as one message, numbered, one line each: `n. severity  path:line
title`, followed by the likelihood (everyday, realistic, or contrived) when the finding has
one. For uncertain ones, add what is unverified, in a few words, from the finding's
validation note. Do not check them against the code first; that is what makes the lists fast. Ask
which numbers to raise; any number of them, or none, is a fine answer.

- Each picked finding goes through "Each finding": check it, present it with your verdict, record
  the user's decision.
- Every finding not picked is recorded as `drop` with reason `cleanup, not picked from the list` or
  `uncertain, not picked from the list`, and its confirmation verdict, in one progress-file write.

## Each finding

1. **Check it.** Before presenting, read the code the finding is about, and its callers if needed,
   and decide for yourself whether the claim holds: does the described input or sequence actually
   reach that code, does a schema, constraint, or caller already rule it out, did the PR's
   discussion already settle it?
2. **Present it:**
   - Only present `valid` or `unsure` findings. Silently record and skip `not valid` findings.
   - `k/N  severity  path:line` on one line, then the finding's Likelihood and Impact on the next
     (`everyday use, serious`), when it has them.
   - When the finding or an earlier decision gives a reason to leave it (it needs new
     infrastructure, it is intended, it matches the rest of the code), whether that reason holds,
     checked against the code.
   - The claim in one or two sentences, in plain words, with the most ordinary way a user hits it
     and roughly how big the fix is. A real problem with a very small fix is worth raising even when
     its trigger is rare; when several reviews reported it, say how many.
   - The code it is about.
   - **Your verdict**, one of: `valid`, `not valid`, or `unsure`, with the evidence in one or two
     sentences ("valid: nothing before line 189 checks other connectors", "not valid: the route
     schema already rejects an empty keyId"). Say plainly when you could not verify something.
   - When the finding is a side effect of a setting an admin turns on, and the side effect is the
     feature doing what it was built to do (a renewed subscription now gets the recipient the new
     default adds, so the checks that look at recipients see it), present it in two or three lines instead, without code:
     what changes, for whom, and "intended consequence of turning X on; drop?". The user decides;
     do not drop it yourself.
3. **Wait.** The user may ask questions, ask you to look at more code, push back on your verdict, or
   decide. Answer from the code and keep answers as short as the question allows. Change your
   verdict when the evidence says so.
4. **Record the decision** the user gives:
   - `comment`: they will raise it. Record the file, the line in the new version of the file, and a
     short note of the point in their words, with the outcome they want users to end up with when it
     isn't obvious from the point (ask them in one line if you can't tell).
   - `drop`: not valid or not worth raising. Record the reason in a few words.
   - `ask`: a question for the author. Record the file, line, and the question in their words.

   When the user says how the comment should read ("keep it as a question", "only a nit, say so"),
   or gives their own reason to drop it ("the author already said it's intended"), record it as
   `said` too, in their words and in one line. Do not ask for one. Do not write it yourself: your
   verdict and evidence are not the user's note. `flow comments` follows a `comment` or `ask`
   decision's `said` when it drafts. A later round shows a drop's `said` beside a finding that
   restates it.

   If the user just says "next", ask for the decision once.

## Prepared steps

flow checks upcoming judgment calls in the background, a few ahead of your progress file (never
the batch or the lists, which are not checked one by one), and writes each
one's presentation (steps 1 and 2 above, verdict included) into the folder your prompt names, one
file per finding ID. Before step 1 of each finding, look for its file there:

- **It exists:** present it as it is or lightly trimmed. Do not re-read the code to check the claim
  again; that is the slow part this saves. Read code when the user asks a question or pushes back on
  the verdict, and change the verdict if the evidence says so. When findings are presented together,
  use each one's file.
- **It does not exist yet:** check and present the finding yourself as usual. Do not wait for it.

Write the progress file after each decision, before presenting the next finding: flow reads it to
know which findings to prepare next.

## Brief mode (unattended)

When your prompt says brief mode, nobody is talking to you. For the one finding your prompt names, do
steps 1 and 2 of "Each finding": check the claim against the code, then write its presentation with
the `k/N  severity  path:line` line, the claim, the code, and your verdict with its evidence. Do
not ask for a decision, do not read or write the progress file, and do not edit any file. Your final
message is that text and nothing else.

## Comment drafts (unattended)

When your prompt says `Mode: comment drafts`, nobody is talking to you. `flow comments` will show
your drafts to the user, and post them on the PR as one review from the user once they confirm.
For each `comment` and `ask` decision in the decisions file your prompt names, write the comment
the user would post at that decision's file and line:

- **The user's point, not a new one.** The decision's `note` is what the user wants to say; build
  the comment on it. Use the finding in `findings.md` and its review report to understand the point
  and to check it against the code; never state something you did not verify. Those reports are your
  evidence, not the comment's content.
- **The user's own note is an instruction. Follow it.** A decision can have `said`: a line the user
  added when they decided ("keep it as a question", "mention the retry setting too", "only a nit, say
  so"). It tells you how to write this comment. It beats the finding's first wording and the
  decision's `note`. A question stays a question. A nit says that it is minor, in a few words. A
  thing that the note names goes into the comment. Check a fact that it adds against the code first.
  Write the comment in the user's voice, as their own words to the author. Never quote the note.
  Never mention a note, an instruction, Claude, or Flow. When the note and a conversation below
  disagree, follow the note: the user can change it at any time, so it is their latest word.
- **The user's pictures are part of their point.** When your prompt lists pictures the user
  attached to a finding of their own (a screenshot of what they saw), read each before you draft
  its comment: it shows what they mean. Check what it shows against the code, as you check their
  words. A picture is never posted. Only your words go up, and the author never sees the picture.
  So say in the comment what it shows, concretely ("the Save button stays grey after the name is
  filled in"), and never write "see the screenshot", "as attached", or "in the picture".
- **What the user settled in a conversation wins.** When your prompt names a conversations file,
  read it first. `threads` holds the user's own thread on each finding you draft (`ids` says which),
  oldest turn first; `earlier_turns_left_out` counts the older turns cut to keep it short.
  `card_chat` holds turns of the card's chats: those that name a finding (`about`), and the main
  chat's last few (`about` empty), which count only when they are plainly about one of these
  findings. What the user settled there beats the finding's first wording: what the point is really
  about, how serious it is, the fix they agreed, a question they chose to ask instead of a claim. A
  `comment` they decided to ask about becomes a question. When the conversation and the decision's
  `note` disagree, the newer word wins, and a later turn wins over an earlier one. Count only what the user
  said or agreed to; Claude's replies are context, not their view. Write it as the user's own
  comment to the author: never "as discussed", never a quote from the chat, never a mention of
  Claude, Flow, a thread, or a chat. A conversation that settled nothing changes nothing.
- **Situation first, then what happens, then the ask.** The author reads the comment cold, with only
  the diff line and the PR description, so set the scene before the problem. Open with the case that
  triggers it, in product terms a user would recognize, stated directly as a fact or a short `When`
  clause ("Refunding an ordinary card payment from an ExamplePay merchant now goes through this client
  too." or "When an ExamplePay refund waits days for review, ..."). Then what you'd expect and what
  happens instead, concretely. Never open with a conclusion the next sentence has to explain. End with
  the suggestion or question in its own short paragraph. A `comment` suggests the fix; an `ask` is a
  question, in the user's words.
- **No stock openers.** Never start a comment with "Say", "Suppose", "Imagine", "Picture", or
  "Consider", and never start two comments in a batch with the same word or construction. Before
  returning, read the first three words of every draft in a row; if any two match, rewrite one.
- **The outcome, then the fix in one sentence.** Say what users should end up seeing or getting, as
  a result they could check ("the invoice stops taking payments right away, and shows Refunded once ExamplePay
  confirms"), not only a rule the author could meet in a way the user doesn't want ("only mark it
  refunded once ExamplePay confirms" is also met by failing the refund and asking the user to try again).
  Then name the fix in a single sentence: the one the user's note names, kept as they named it, or
  else the obvious one. Design nothing beyond that: no new states, queues, jobs, or schedules that
  neither the note nor the outcome needs. The author owns the rest of the design.
- **One issue per comment.** Pick the case that matters most and tell it fully; do not pack side
  cases into the same comment ("If the card was issued abroad, the currency conversion also...").
  A side case worth raising is its own comment; otherwise leave it out. Fewer claims the author can
  follow beat more claims they have to check one by one. When the user folded several points into
  one decision or comment, keep every one of their points, each in a sentence; trim the explanation,
  never a point the user asked to raise.
- **Say why it belongs to this PR** when the code it sits on looks older than the change ("Since
  this PR is what puts several invoices on one payment, ..."), or the author will read it as a
  pre-existing problem.
- **Use the author's vocabulary, never triage's.** Call things by the names the PR, its UI, or its
  docs use. No terms coined while reviewing ("the copy", "the switch"), and no "my earlier comment"
  or "the permission comment": say the point again in a clause, or link the other comment if it is
  already posted.
- **Names where they help the author check the point.** Don't narrate the code back line by line,
  but do name the function, column, or setting the point turns on when it is what the author would
  look for. When the point depends on code at another place, link it with a GitHub permalink (the
  PR's repository and the decision's `commit`, `.../blob/<sha>/<path>#L<line>`), never a bare `:190`.
  Do not say how the point was established (traced, reproduced, read in docs); state it plainly. Say
  you are unsure only when you are, in a few words ("I'm not sure the webhook reports partial
  refunds").
- **Sound like the user.** Start from the wording of the user's note and keep its tone. "I'd expect"
  and "I think" are fine. Vary how comments open and ask, so a batch does not read as one template
  repeated. No greetings, praise, severity labels, finding IDs, or mention of reviews,
  agents, or tools, no Markdown headings, and never em dashes.
- **120 words at most, counted.** Most comments land between 50 and 100 words in two short
  paragraphs; a small wording or naming point stays one or two sentences. Count each draft (link text
  counts, URLs and code snippets don't) and cut any draft over 120 before returning it. Cut in this
  order: history ("Before, ...", "Reissue already behaved this way"), evidence asides ("The docs
  still describe ..."), restated consequences, then detail the author can find from a link. Anything
  the user's note names stays, in fewer words. A short
  code snippet only when the fix is hard to describe.
- **Read each draft as the author before returning it.** Reread it with only its diff line and the PR
  description in mind. Any term they could not place, any claim that needs the next sentence to make
  sense, or any reference to something they never saw gets fixed.
- **Never repeat what is already on the PR.** Your prompt names a file of the reviewer comments
  already on the PR: inline comments and replies, review summaries, and conversation comments, from
  the user (posted by any flow run or by hand), other people, and review bots; `by` says whose. The PR
  author's own comments are not in it. Before drafting a decision, check it against every one of them.
  When one already raises the same issue (the same problem, even at another line, under another ID,
  or in other words), do not draft it: list it under `already_posted` with that comment's `url` and a
  few words on why it is the same, naming who raised it when it wasn't the user. When an existing comment covers only part of a decision, draft
  just the part it leaves out. A follow-up that asks again about an existing comment is not a repeat
  when the decision says so; draft it.
- **One comment per issue.** Decisions about the same issue become one comment listing every ID;
  different issues on the same line stay separate comments. Every decision's ID appears exactly once,
  in one comment or in `already_posted`. Keep each decision's `file` and `line`; use `null` for both
  when the decision has no file.

Do not edit any file. Your final message is a short readable list of the drafts, then this JSON
block, which flow reads (`already_posted` may be empty):

```json
{"comments": [{"ids": ["SEC-1"], "file": "server/services/foo.ts", "line": 189, "body": "..."}, {"ids": ["BUG-2", "IMP-1"], "file": "web/pages/Bar.tsx", "line": 42, "body": "..."}], "already_posted": [{"ids": ["D4"], "url": "https://github.com/example/app/pull/7#discussion_r123", "why": "same dropped currency warning on the invoice refund"}]}
```

## Record progress after every finding

Rewrite the progress file after each decision so triage can resume:

```json
{"triage": "triage", "complete": false, "decisions": [{"id": "SEC-1", "decision": "comment", "file": "path/to/file.ts", "line": 189, "note": "...", "said": "keep it as a question", "verdict": "valid"}, {"id": "BUG-3", "decision": "drop", "reason": "...", "verdict": "not valid"}, {"id": "IMP-2", "decision": "ask", "file": "path/to/other.ts", "line": 489, "note": "...", "verdict": "unsure"}]}
```

`said` is there only when the user gave a note of their own (see "Each finding", step 4).

Above the JSON block, keep one short line per decided finding, so the file reads as a checklist.
Findings decided together each get their own entry with the same decision. Set `complete` to true
once every finding in `findings.md` has a decision.

## Finish

One line on how many to raise and how many were dropped, then the checklist: file, line, and the
note for each `comment` and `ask`. Tell the user their notes are in the progress file, and that
`flow comments` drafts and posts them once they confirm.

## Comment revision (unattended)

When your prompt says `Mode: comment revision`, the user read the drafts in `flow comments` and asked
for a change in their own words, such as "3: shorter, drop the second sentence" or "make them all
less formal". Your prompt names the drafts file (each with its `number` as the user sees it, `ids`,
`file`, `line`, and `body`) and the request.

- Change only what the request asks for, in the comments it names; a request with no number applies
  to every comment it fits. Leave every other comment exactly as it is.
- Keep the drafting rules above: situation first, then what happens, then one ask; one issue per
  comment; the author's vocabulary; the user's voice; no IDs, tool names, or em dashes. When the request conflicts with them, follow the request.
- When the request needs a fact, check it against the code first; never add a claim you did not
  verify.
- Never drop, merge, split, or move a comment: keep every comment's `ids`, `file`, and `line`.

Your final message is one JSON block with every comment, changed or not:

```json
{"comments": [{"ids": ["SEC-1"], "file": "server/services/foo.ts", "line": 189, "body": "..."}]}
```
