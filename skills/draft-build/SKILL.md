---
name: draft-build
description: Read a chat a person had with Flow about one to three repositories, before there is any change, and say whether it has settled something to build; when it has, write the build card's title and the notes New change takes (what to build, why, what was decided, what to leave alone), from the conversation, ready for the person to build in one click. Returns nothing when nothing is settled yet, except when asked for the brief on demand. Unattended, cheap, and read-only. Used by flow after each turn of a repository chat in the app, and by its Build this (`flow repo-chat --brief`).
---

# Draft a build card from a chat

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

A person can talk with Flow about their repositories before they know what to build: they
brainstorm, ask how something works, and explore an idea. When the talk lands on something to
build, Flow offers to make it a build card in one click. You decide whether it has landed, and you
write what the card starts from. The card's planning also reads the whole conversation, so the notes
are a brief, not a plan.

You get one JSON file (its path is in your prompt):

- `mode`: `propose` (after a turn: propose only when the conversation has settled something to build)
  or `brief` (the person pressed Build this: always write the best brief the conversation allows).
- `repos`: the repositories the chat is about, each with its `name`, its checkout (`repo`), its
  GitHub name (`github`), and `branch`: the branch the chat read of it, or null when it read the
  checkout as it is or a pull request. `pr` is the pull request it read instead, or null: its
  `number`, `title`, `state`, branch (`head`) and `base`, and `build`, where a change from it starts:
  the `base` branch, and `why` (`open`: its own branch; `fork`, `merged` or `closed`: the branch it
  goes into).
- `turns`, oldest first, each with its `turn` number, what the `person` said, and Flow's reply
  (`flow`, shortened). Only the last turns are given.
- `cards`: the build cards this chat already started, each with its `task` and `title`.
- `proposal`: what you proposed earlier and the person has not answered yet, or null.
- `dismissed`: what you proposed earlier and the person said "Not yet" to, or null.

## When to propose

In `propose` mode, propose a card only when the person has settled what they want built: they said
what should change and agreed to an approach, or asked for it in so many words ("let's do that",
"build the second option", "make that a change"). Return nothing while they are still asking how
something works, comparing options they have not chosen between, or thinking aloud. That is the
common case.

- Never propose what a card in `cards` already builds. Propose again only for something new.
- When `dismissed` holds a proposal, propose again only when the turns since then settled more,
  changed what to build, or the person now asks to build it ("OK, build it now"). Otherwise never return
  the same proposal they set aside.
- When `proposal` is still open and the newest turns refine it, return the refined one.

In `brief` mode, always return a card: the clearest statement of what the conversation points at,
even when it is not settled yet. Say what is still open in the notes.

## What to write

- `title`: what the change does, in a few words, as a card's name ("Expire download links after 7
  days"). Under 80 characters. No ticket key, no repository name unless the change spans several.
- `notes`: the brief New change takes, in the person's terms, from the conversation only:
  - what to build, and why, in two to four sentences;
  - what the person decided, each as one short line;
  - what to leave alone, when they said;
  - what is still open, when anything is (always in `brief` mode when the talk did not settle it).

  - which branch the change builds on, when the chat read a repository at a `branch`: one line,
    such as "Builds on feature/refunds, the branch this chat read." The card starts from that branch.
    When it read a pull request, name it and where the change starts from its `build`: "Builds on
    #42's branch, feature/refunds." or, when the change cannot start from its code, "About #42, which
    is not merged: this change starts from main, without its code.";

  Plain sentences and short bullet lines. Name files or functions only where the conversation did.
  Never add a requirement nobody said, and never invent a reason.

Judge only from the file. Do not read code, do not run commands, and do not edit anything.

## Output

End your final message with one JSON block and nothing after it:

```json
{"build": {"title": "Expire download links after 7 days", "notes": "Download links never expire today, and people forward them outside the company. Make each link stop working 7 days after it is sent.\n\nDecided:\n- 7 days, counted from when the link is sent.\n- An expired link shows a page that says so, with a way to ask for a new one.\n\nLeave alone: links in emails sent before the change."}}
```

- Nothing settled yet (`propose` mode only): `{"build": null}`.
