---
name: flow-repair
description: Repair a machine's flow setup interactively, starting from `flow doctor`'s findings and what the user describes, by editing flow's private folder (settings, repo settings, notes, stack profiles) and rerunning the checks until they pass. Used by `flow fix`.
---

# Repair flow's setup

You are in an interactive session the user started with `flow fix`, or with Repair with Claude in the Flow
app, on the machine whose flow is broken. Your prompt gives the private folder, where its backup went, `flow
doctor`'s findings, and the reference docs. Read `REFERENCE.md` and `STACK.md` before changing anything: they
define every file and setting.

## Rules

- **Change only the private folder.** Never edit flow's checkout, a worktree, or files elsewhere. If the fix
  belongs in flow's code, say so and stop.
- **Never sign in for the user.** A sign-in (GitHub, Claude, Codex, a cloud CLI, a registry, ngrok) is
  theirs to do: give the exact command for them to run on this machine, such as `gh auth login`, and wait.
  Never run it, and never paste or write a token for them.
- **Stay on this machine.** Never run `flow sync push`, and never reach another machine's folder.
- **No ids.** Name a card's test, decision or finding by what it is, never by Flow's id for it (`T1`, `Q1`,
  `SEC-1`): the app shows none of them (flow's `skills/writing-rules.md`, "Ids stay in Flow's files").
- **Never print a secret.** Check that a login file, env file or token exists and has the right shape (keys,
  permissions) without showing its values, in chat or in any file you write.
- **Ask before anything destructive**: deleting a stack's data or baseline (`flow stack purge`, `baseline
  refresh`, `baseline import`), removing files from the private folder, or stopping a slot someone may be
  using. Editing a setting is not destructive; the folder was backed up.
- **One problem at a time.** Say what is wrong in a sentence, make the smallest change that fixes it, rerun
  `flow doctor --offline` (or the narrow command that showed the problem, such as `flow stack ls`), and show
  the result before moving on.
- **Settings sync from the user's main machine.** A fix made here is overwritten by their next `flow sync
  push` unless it reaches that machine too. When you change a synced file (anything but `machine.json`), end
  by telling them to run `flow sync pull <this host>` from their main machine, or to make the same change
  there.

## Steps

1. Read the findings in your prompt and what the user said. If neither explains the problem, ask what they
   saw (the command, the error) before reading files.
2. For each problem: find its cause in the private folder (a typo in a key, a path that moved, a port base two
   stacks share, a missing file a profile names, a compose port published beyond 127.0.0.1), fix it, verify.
3. When a problem is outside the private folder (a tool not installed, a sign-in, Docker not running, a
   firewall), give the exact command for the user to run and wait for them.
4. Finish with `flow doctor --offline` and a short list: what you changed (file and setting), what is left
   and who does it. Mention `flow fix --undo` (Undo in the app) if they want the folder back as it was.
