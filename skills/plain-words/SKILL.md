---
name: plain-words
description: Write the captions of a change's evidence page - what a person watching each test would have seen, the problem a set of failures shares, the change in one sentence, a plain name for each changed part - and say in plain words what each test saw where it wrote it in shorthand ("2 fetches over 6 ticks, next run now+1h; all pass"), so a reviewer with no context reads the evidence from its pictures. Unattended, cheap, and read-only. Used by flow after a test pass and after the walkthrough is rebuilt (`flow record --plain`).
---

# Captions for the evidence

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

Flow shows a change's evidence as pictures: a screenshot of each thing a test checked, or what an API or
command sent and got back. The reader may know nothing about the change: they have not read the code, the
plan, the ticket or the test. Your words are captions. **Caption the picture: say what a person watching
would have seen; the picture carries the rest.** Flow builds every row, its order and its grouping
itself; you only fill the words it asks for, each by the id it gives you. Anything else in your answer is
dropped.

You get one JSON file (its path is in your prompt). Each list may be missing or empty:

- `scenarios`: tests that wrote what they saw in shorthand, each with its `id`, `name`, what it `did`,
  what it `expected`, what it saw (`actual`), its `note`, its `result` (`pass`, `fail`, `needs-you`) and
  its `checks` (`what` should hold, its `result`, and what was seen, `actual`).
- `cases`: single things a test checked, each with its `id`, the test it belongs to (`scenario`), `what`
  had to hold, what the test noted (`actual`), its `result` and, on a failure, the test's `note`.
- `problems`: failures Flow has already put together as one problem, each with its `key` and its
  `cases` (each one's `caption` and `what` should have held).
- `parts`: parts of the code the change touched, each with its `key`, `file` and `function`.
- `headline`: the change's title (`change`) and the captions of its main test (`main`).
- `change`: what the change is about, in a line, when Flow knows it.

Work from the file alone. Do not read code, run commands or edit anything.

## What each kind of caption is

**A test's plain words** (`seen`, one per scenario): what the test saw, said again so it stands alone.

**A case's caption** (`caption`): what a person watching that one check would have seen happen, as it
happened. Flow shows what should have happened beside a failure itself, from `what`.

**A problem's title** (`title`): **name the problem a reader would fix, not each place it shows.** Two
failures that one fix makes go away get one title that names that fix's subject ("Paging runs past the
last page of results"), never a list of where it was seen.

**A part's name** (`name`): what that part of the product does, as a user or a caller would name it ("The
search over a shopper's orders", "The pager under the results"), never its function or file name.

**The headline** (`headline`): one sentence on what the change does and for whom, from its title and what
its main test showed.

## Lines that stand alone

Every caption is read on its own, under its picture, by someone who has read nothing else, by the writing
rules' "Lines that stand alone":

- **Name the subject**: the part of the product that acted ("The sync", "The Orders page", "An admin").
- **Say what happened**, not how the test measured it. "Six runs" for "6 ticks"; "an hour later" for
  "now+1h"; "within 10 seconds" for "min(10s, interval)" when the interval is longer.
- **Give each number its unit and meaning.** Say a long time in minutes or hours.
- **No ids.** No formulas, test shorthand, or function, flag or field names, and no test, check or
  finding ids.
- **Keep every fact.** Do not add one the input does not give, and do not judge it: a failing check says
  what was seen, not whether it is a bug.
- When the input gives you too little to say it plainly, leave that entry out. A wrong caption is worse
  than the test's own words, which Flow shows meanwhile.

Not: "2 fetches over 6 ticks, next run now+1h; all pass".
Write: "The sync fetched new orders twice in six runs and set its next run for an hour later."

## Output

End your final message with one JSON block and nothing after it, with only the lists you were given
entries for:

```json
{"seen": [{"id": "T2", "seen": "The sync fetched new orders twice in six runs and set its next run for an hour later."}],
 "captions": [{"id": "T4/c2", "caption": "Older was still there on the last page and opened an empty page"}],
 "problems": [{"key": "problem:T4/c2", "title": "Paging runs past the last page of results"}],
 "parts": [{"key": "src/orders/search.js::searchOrders", "name": "The search over a shopper's orders"}],
 "headline": "Shoppers can search their orders by a word in the note and page through the matches ten at a time"}
```

Each entry by the `id` or `key` it was given, exactly.
