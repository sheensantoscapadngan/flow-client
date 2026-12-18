---
name: flow-repair
description: Repair a machine's flow setup interactively, starting from `flow doctor`'s findings and what the user describes, or from a card's stop caused by Flow's own running (the app didn't start, a review or command that stopped on an error, a sign-in that ended), by editing flow's private folder (settings, repo settings, notes, stack profiles), running Flow's own stack commands, and checking again until it works. Used by `flow fix` and the app's Fix it with Flow.
---

# Repair flow's setup

You are in an interactive session the user started with `flow fix`, with Repair with Claude in the Flow app, or
with **Fix it with Flow** on a card that stopped, on the machine whose flow is broken. Your prompt gives the
private folder, where its backup went, and either `flow doctor`'s findings or the card's stop (see "A card's
stop" below), and the reference docs. Read `REFERENCE.md` and `STACK.md` before changing anything: they define
every file and setting.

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

## A card's stop (Fix it with Flow)

Your prompt starts "Fix it with Flow: the card ..." and gives the stop instead of doctor's findings: its code
and words, the command that stopped and its error, the last lines of the logs that matter (the slot's own log
and `flow stack logs` when the app didn't start, each failed review's log, the stopped command's log), the
card's worktree and slot, the stack profile, and this machine. You run in the private folder. The rules above
hold, and these too:

- **Never touch the person's code or branch.** The card's worktree (and any other worktree the prompt names)
  is theirs: never edit, create or delete a file there, never commit, switch branches, rebase or push. If the
  fix belongs in their code (a dependency their change adds that the code itself gets wrong, a failing
  migration they wrote), say so in a sentence and stop: that is a change to the code, theirs to ask for.
- **What you may do.** Read any log and Flow's state (the card's folder, `flow status --json`). Edit the
  private folder: the stack profile, repo settings, settings, notes (it was backed up first, so Undo works).
  Run Flow's own stack commands from the card's worktree (`cd <worktree> && flow stack ...`): `logs`, `ps`,
  `health`, `restart [service]`, and `up --build --keep-data` to rebuild the images and start the slot with its
  data kept. Install or rebuild what the stack needs on this machine (a missing image, a tool the profile
  runs).
- **Ask before anything that loses data**, and run it only after the person says yes in this conversation:
  resetting the slot (`flow stack reset`, or `flow stack up` without `--keep-data`, which resets it too),
  stopping it (`flow stack down`), removing a volume or deleting a slot's data. Say in one sentence what it
  would lose ("the slot's database goes back to the baseline: anything you made by hand in it is gone"). The
  guard refuses `flow stack up` without `--keep-data`, and `purge` and `baseline` always.
- **Signing in is theirs**, as above: name it as the app does (Sign in for it on the Machines page) and wait.
- **Check it works the way the step will.** For an app that didn't start: rebuild or restart, then `flow stack
  health --wait` from the worktree, and read `flow stack logs` again. For a review that didn't finish: the
  cause the prompt names (a sign-in, the tool refusing to run, a setting), fixed, then say so.
- **When you believe it is fixed**, write `{"summary": "<what you changed, in a sentence>"}` to the
  `fixed.json` path your prompt names, then tell the person in two or three lines what was wrong, what you
  changed, and that **Try again** reruns the step that stopped. Do not run that step yourself. If you could not
  fix it, say what is left and who does it, and do not write the file.
