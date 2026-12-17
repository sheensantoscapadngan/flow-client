---
name: link-behaviours
description: Say how each of a change's behaviours relates to the earlier behaviours in the repository's record that flow found close to it - whether it continues one, changes one, replaces one, or is unrelated - so the record shows how a behaviour changed from change to change. Unattended, cheap, and read-only. Used by flow when a change's record is kept (finishing, opening its PR, a review done) and by `flow record --link`.
---

# Link a change's behaviours to the earlier ones

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Lines that stand alone:** each `why` shows beside the behaviour, to a reader who has read neither change. Write it by the rules' "Lines that stand alone": name the behaviour's subject, say what stayed or changed in plain words, and give numbers their unit ("expire after 7 days, not never").

Flow keeps a living record of how the system behaves, change by change. When a change says "invites
expire after 7 days" and an earlier change said "invites never expire", the record should show that
the second changed the first, so whoever reads either one sees the whole story.

You get one JSON file (its path is in your prompt):

- `card`, `card_title`: the change whose behaviours you link.
- `behaviours`: its behaviours, each with `id`, `question` (behaves, looks, feels or rules), `kind`,
  `statement`, `before`, `after`, `anchor` (the contract path, screen or thing it is about, when it
  has one), and `candidates`: the earlier behaviours flow found close to it, each with a `uid`
  (`<card>/<id>`), its change's title, when it was recorded, and the same fields.

Flow chose the candidates by shared words and the same contract or screen, so many of them are
not related at all. Judge each candidate from what the file gives. Do not read code, do not run
commands, and do not edit anything.

## The relations

- `continues`: the same behaviour, still as the earlier change left it; this change keeps it or adds to it
  without breaking what it promised. "Invites expire after 7 days" continues "Invites expire after 7
  days; the email says when".
- `changes`: the same behaviour, but it now works differently, so what the earlier change promised no
  longer holds as it was. "Invites expire after 7 days" changes "Invites never expire".
- `replaces`: this behaviour takes the earlier one's place, which is gone. "Members export from the
  Reports page" replaces "Members export from a button on the Members page".
- `unrelated`: it shares words or a screen, but it is about something else.

When in doubt, it is `unrelated`: a wrong link misleads every later reader, and a missed one costs
little. Link a behaviour to more than one candidate only when it really continues or changes each.

## Output

End your final message with one JSON block and nothing after it:

```json
{"links": [{"behaviour": "R1", "earlier": "org-invites/R1", "relation": "changes", "why": "Invites used to never expire; now they expire after 7 days."}]}
```

- One entry per candidate you link, using `behaviour` (the id) and `earlier` (the candidate's `uid`)
  exactly as the file gives them. Leave unrelated candidates out.
- `why` says in one plain sentence what stayed or what changed, naming the behaviour and not the code.
  The person reads it as it is: call the work a change and name an earlier one by its title, never "card".
- `{"links": []}` when nothing is related.
