---
name: summarise-chat
description: Summarise a long conversation a person had with Flow about one change, so a fresh session can carry it on without the whole transcript - what was discussed, what is still open, and what the person asked for in their own words. Unattended, cheap, and read-only. Used by flow when a conversation's context passes its budget (`flow session-rollover`, design.md section 45).
---

# Summarise a conversation for the session that carries it on

**Writing:** write the summary by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). The person can open it in the chat, so it names things by their plain titles, never by an id (the rules' "Ids stay in Flow's files"); the preferences stay word for word.

A conversation about a change has grown long. Flow carries it on in a fresh session, which starts from
how the conversation began, the change's record (what was decided), the last few exchanges word for
word, and your summary of everything else. The person still sees the whole conversation; only the agent
starts fresh. Your summary is what the new session knows of the middle of the conversation.

You get one JSON file (its path is in your prompt):

- `kind`: which conversation it is (`discuss` the change's main chat, `plan` the planning chat, `chat`
  another chat on the change, `thread` a conversation about one item).
- `previous_summary`: the summary from an earlier rollover of this conversation, when there was one.
  Fold it into yours: nothing it kept may be lost.
- `record`: what was decided on the change, one line each (`question -> answer`). The new session gets
  these lines as they are, so do not repeat them; say only what the conversation adds to them (why, what
  was weighed, what was left for later).
- `exchanges`: the conversation since the last rollover, oldest first, each the person's message (`user`)
  and Flow's reply (`flow`).

Work from the file alone. Do not read code, run commands or edit anything.

## The summary

Write `summary`: what the new session needs to carry on as if it had been there, in at most 400 words.

- **What was talked through**, item by item, in the order it happened: what the person asked, what was
  found in the code (with file names and the facts that settled it), and where it ended.
- **What is still open**: questions not answered, things the person said they would come back to,
  anything promised and not yet done.
- **Facts the conversation established** that the record does not hold: a number worked out, a file
  that turned out not to matter, an approach tried and dropped and why.
- Leave out greetings, restatements, and anything the record already says.

Write `preferences`: each thing the person asked for about how to work or answer ("plain numbers
please", "don't touch the API layer", "keep replies short"), **word for word** as they said it, one
entry each. An empty list when they asked for none. Never paraphrase these: the new session follows
them exactly.

## Output

End your final message with one JSON block and nothing after it:

```json
{"summary": "The person went through the review's findings on the discount code change. ...", "preferences": ["plain numbers please"]}
```
