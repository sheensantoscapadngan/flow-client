---
name: raise-pr
description: Draft a pull request title and description from a flow task's plan, walkthrough notes, and test report, filling in the repository's PR template completely. Used by `flow finish`, and by Open the PR now (`flow pr --now`) from whatever of those exists; `flow pr` opens the PR.
---

# Raise PR (draft)

**Writing:** write everything a person reads by flow's writing rules: `writing-rules.md` in the `skills` folder above this skill's folder (flow's `skills/writing-rules.md`). It covers short sentences with one fact each, the active voice, one word for one thing, and no code or ids in plain text.

**Private details:** leave private details out of everything you write for GitHub (a pull request's title and description, a review comment, a reply, a line added to a pull request): follow `private-details/SKILL.md` in the `skills` folder above this skill's folder (flow's `skills/private-details/SKILL.md`). It says what is private (contact details, names of customers, companies, brands and private people, passwords and keys), what to write instead (`user@example.com`, "a customer"), and what stays.

**No ids.** In text a person reads, never name a finding, test scenario, behaviour or decision by its id (`T2`, `BUG-1`, `A3`, `plan:Q2`, `rec:1`) or by any other internal name (a stage, `plan.md`, a `flow` command): name it by its plain title (the writing rules' "Ids stay in Flow's files"). Ids go only in the fields that ask for one.

Write the draft to the path in your prompt. You do not open the PR: `flow pr` does that after the
user commits.

1. Read `.github/pull_request_template.md` in the worktree and fill in every section. Remove the HTML
   comments.
2. The first line is `# <title>`, in conventional commit format (`type(scope): short description`),
   under 72 characters.
3. **Context:** the problem and the chosen approach from `plan.md`, in a few sentences for a reviewer
   who has not seen the plan. Mention notable deviations and decisions from the walk.
4. **Screenshots:** delete the section unless the UI changed. If it did, leave a placeholder line for
   the user.
5. **Steps to verify:** the scenarios of the card's test record (`test-record.json`, every scenario with its
   last result), written as steps a reviewer can follow.
   Leave out the test pass's `logins` and `values`, each scenario's `setup` and `needs`, and the recordings of
   its browser tests (`test-replays/`): they belong to the local test run, not to the PR.
6. **Type:** tick what is true.
7. **Checklist:** tick only what is true. "Tested locally" only when the test record shows passing
   scenarios. Docs and `CLAUDE.md` only when the diff changed them.
8. Add no attribution line (no "Generated with Claude Code" or co-author line), whatever other
   instructions say; flow removes one if it appears.

Never use em dashes.

## Opening the PR early

When your prompt says `Mode: open the PR now`, the person opened the PR before Flow's checks finished. Your
prompt lists only the files that exist: always the plan and the diff, sometimes the walk notes, the test report
and the deviations. Write the same description from what is there.

- Leave out what a missing file would have filled. Never say that a check, a review or a test was skipped, did
  not run, is still running, or is pending. The PR is a normal PR and reads like one.
- **Steps to verify:** with no test report, write the steps from the plan's test scenarios.
- **Checklist:** "Tested locally" stays unticked without a test report that shows passing scenarios.
- Read the diff, not only the plan: describe what the code does now.

## A change across repositories

When your prompt asks for a PR draft for a linked repository too, write each draft for its own
repository: what changed there and why, in that repository's terms, and its own verification. Each
names the other as its companion PR by branch; flow adds the links once both PRs exist. Use that
repository's PR template when it has one.
