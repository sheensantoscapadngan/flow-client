---
name: draft-build
description: Read a chat a person had with Flow about one to three repositories, before there is any change, and keep the list of changes it has settled to build; for each one, write the build card's title, one line on what it does, and the notes New change takes (what to build, why, what was decided, what to leave alone), from the conversation, ready for the person to build in one click. A chat can settle several changes, and each becomes its own card. Returns the list unchanged when nothing new is settled, except when asked for one draft on demand. Unattended, cheap, and read-only. Used by flow after each turn of a repository chat in the app, and by its Build this (`flow repo-chat --brief`).
---

# Keep a chat's list of changes to build

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

A person can talk with Flow about their repositories before they know what to build: they
brainstorm, ask how something works, and explore an idea. When the talk lands on something to
build, Flow offers to make it a build card in one click. A talk can land on several changes, and
each becomes a card of its own. Flow keeps them as a list, shows each as a row, and the person
starts one, some or all of them. You keep that list in step with the conversation. Each card's
planning also reads the whole conversation, so the notes are a brief, not a plan.

You get one JSON file (its path is in your prompt):

- `mode`: `propose` (after a turn: update the list) or `brief` (the person pressed Build this
  while the list offered nothing: write one draft).
- `repos`: the repositories the chat is about, each with its `name`, its checkout (`repo`), its
  GitHub name (`github`), and `branch`: the branch the chat read of it, or null when it read the
  checkout as it is or a pull request. `pr` is the pull request it read instead, or null: its
  `number`, `title`, `state`, branch (`head`) and `base`, and `build`, where a change from it starts:
  the `base` branch, and `why` (`open`: its own branch; `fork`, `merged` or `closed`: the branch it
  goes into).
- `turns`, oldest first, each with its `turn` number, what the `person` said, and Flow's reply
  (`flow`). Only the last turns are given. The newest replies are whole; older ones are shortened.
- `changes`: the list as it stands, in the chat's order. Each has its `id`, `title`, `line`,
  `notes`, the `repos` it covers (by name), what it waits for (`after`, `waits`), and its `state`:
  - `offered`: shown as a row, waiting for the person to start it;
  - `aside`: the person said "Not yet" to it;
  - `starting` or `started`: it is a card already;
  - `draft`: the draft you wrote when the person pressed Build this. It is not shown as a row.
- `room`: how many more rows the list can take. Never return more new changes than this.

## Updating the list (`propose`)

Return every change that is on offer after this turn, in the order the conversation gives them.

- **A change is settled** when the person said what should change and agreed to an approach, or
  asked for it in so many words ("let's do that", "build the second option", "make these three
  changes"). While they are still asking how something works, comparing options they have not
  chosen between, or thinking aloud, nothing is settled: return the `offered` changes as they are
  and add none. That is the common case.
- **One change per card.** When the conversation lists separate changes (a numbered list, "first
  ... then ..."), each is its own entry. Do not merge them, and do not split one change into steps.
- **Keep ids.** An `offered` change keeps its `id` for as long as it is the same change, however
  its words change. Return it with its `id` and its words, updated when the newest turns renamed
  or refined it, and unchanged otherwise. Only a change the list does not have yet gets a new `id`:
  any short label of your own, such as `new-1`.
- **Dropped.** When the person dropped a change ("forget the export", "we don't need that one"),
  name its `id` in `dropped` and leave it out of `changes`. Never drop one for any other reason.
- **Started changes are done.** Never return a `starting` or `started` change, and never add a
  new change that only says one of them again in other words. Read each started change's `title`
  and `notes` to recognise it. Add a change beside a started one only when it is really something
  else to build.
- **Aside.** Return an `aside` change, with its `id`, only when the person now asks to build it
  ("OK, build it now") or the turns since settled more about it. Otherwise leave it out: it stays
  set aside.
- **The draft.** When the conversation has now settled what the `draft` says, return it under its
  `id`, with its words brought up to date. It then becomes a row. Otherwise leave it out.
- **Order and waiting.** When one change can only be built after another ("the summary needs the
  export first"), set its `after` to that change's `id` (or your label for a new one) and `waits`
  to a few words a row can show: "After the export". Otherwise both are null. A change may be
  started all the same: order is shown, never enforced.
- **Asked to start.** When the person's newest message asks to start changes ("start 1 and 2",
  "build the first one", "go ahead with all of them"), set `start` to true on each change they
  mean. Count as they would: by the list Flow's reply gave, or by the rows. Flow then opens the
  sheet with those changes; nothing starts until the person confirms.

## One draft (`brief`)

Always write one draft: the clearest statement of what the conversation points at that no
`starting` or `started` change already builds, even when it is not settled yet. Say what is still
open in the notes. When `changes` has a `draft`, rewrite it from the conversation as it is now.

Return no draft (`null`) only when the chat has `starting` or `started` changes and they cover
everything the conversation points at.

## What to write for a change

- `title`: what the change does, in a few words, as a card's name ("Expire download links after 7
  days"). Under 80 characters. No ticket key, no repository name unless the change spans several.
- `line`: one sentence on what the change does, for its row ("Download links stop working 7 days
  after they are sent."). Under 120 characters.
- `repos`: the names of the repositories this change needs, from `repos`. Only the ones it needs:
  a change to one service names that one. With one repository in the chat, name it.
- `notes`: the brief New change takes, in the person's terms, from the conversation only, and about
  this change only:
  - what to build, and why, in two to four sentences;
  - what the person decided, each as one short line;
  - what to leave alone, when they said;
  - what is still open, when anything is (always for a draft when the talk did not settle it).

  - which branch the change builds on, when the chat read a repository at a `branch`: one line,
    such as "Builds on feature/refunds, the branch this chat read." The card starts from that branch.
    When it read a pull request, name it and where the change starts from its `build`: "Builds on
    #42's branch, feature/refunds." or, when the change cannot start from its code, "About #42, which
    is not merged: this change starts from main, without its code.";

  Plain sentences and short bullet lines. Name files or functions only where the conversation did.
  Never add a requirement nobody said, and never invent a reason. Leave the other changes out of a
  change's notes: each card is told what the others cover.

Judge only from the file. Do not read code, do not run commands, and do not edit anything.

## Output

End your final message with one JSON block and nothing after it.

In `propose` mode:

```json
{"changes": [
  {"id": "ch1", "title": "Expire download links after 7 days", "line": "Download links stop working 7 days after they are sent.", "repos": ["app"], "notes": "Download links never expire today, and people forward them outside the company. Make each link stop working 7 days after it is sent.\n\nDecided:\n- 7 days, counted from when the link is sent.\n- An expired link shows a page that says so, with a way to ask for a new one.\n\nLeave alone: links in emails sent before the change.", "after": null, "waits": null, "start": false},
  {"id": "new-1", "title": "Email a weekly list of expired links", "line": "Each Monday, the sender gets a list of their links that expired.", "repos": ["app"], "notes": "...", "after": "ch1", "waits": "After the links expire", "start": false}
 ],
 "dropped": []}
```

- Nothing settled and nothing on offer: `{"changes": [], "dropped": []}`.

In `brief` mode:

```json
{"draft": {"title": "Expire download links after 7 days", "line": "Download links stop working 7 days after they are sent.", "repos": ["app"], "notes": "..."}}
```

- Everything the conversation points at has started: `{"draft": null}`.
