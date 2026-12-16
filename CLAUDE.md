# Working in this repository

## This repository is public: nothing private goes in it

Flow is developed by using it on real work, so bug reports, screenshots, logs and examples often come from private
repositories, companies and machines. None of that may reach this repository, its commits, its releases or its
issues and pull requests.

- **Invent all example data.** Tests, fixtures, demo data, docs, code comments and skill examples use made-up names
  only: `acme`, `shop`, `example.com`, `tester@example.com`, `/orders/42`, `ABC-123`, `build-box`. Never copy a
  company, product, repository, branch, PR or issue number, ticket key, URL, path, function or file name, person's
  name or login, email, machine or host name, or a bot's comment text from a bug report, screenshot, log or machine,
  even when reproducing that exact bug. Rewrite the case with invented names that keep its shape.
- **No screenshots or recordings from reports.** Images attached to issues stay outside the repository (a scratch
  folder). The only images committed are the app's own screenshots of its demo data (`app/docs/ux`), rendered by the
  e2e tests, and only when a change means to update them.
- **Describe fixes generically** in commit messages, release notes, PR descriptions and issue replies: say what Flow
  now does ("a failing test can be decided on after a retest"), never whose work it happened on or what it was about.
- **Check before committing.** `scripts/install-hooks.sh` installs the pre-commit and commit-msg hooks that run
  `scripts/check-publish.sh`: a private deny list (kept outside the repository, at
  `~/.config/flow/publish-denylist`) and a secret scan. `npm run release` runs `check-publish.sh --all` before it
  publishes. Never bypass them (`--no-verify`); if one flags something, remove it, don't reword around it. The hooks
  only know the words on the list, so the rules above still apply to everything else. A test that needs a fake
  secret uses an obviously invented value and names it in `.gitleaks.toml`; nothing else goes on that allowlist.
- **Before pushing or releasing**, read the full diff and the commit messages once more for anything that names where
  a report came from.
