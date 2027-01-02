# Working on Flow

Where things are in this repository, and how to test them. The app's own page, [app/README.md](../app/README.md),
covers running, testing, packaging and releasing the desktop app; [the design](../app/docs/design.md) covers why it
works the way it does, [app/docs/reviews.md](../app/docs/reviews.md) what each review does, and
[app/docs/engine.md](../app/docs/engine.md) how the engine under it works. The app is the one
way people use Flow: the `flow` command is that engine, for the app and its agents, and nothing written for the people
who use Flow explains it.

This repository is public: every example, test and picture in it uses invented names. [CLAUDE.md](../CLAUDE.md) has
the rules, and `scripts/install-hooks.sh` installs the checks that run before a commit.

## Where things are

| Path | What |
|---|---|
| `app/` | the desktop app (Electron, React, TypeScript); see [app/README.md](../app/README.md) |
| `bin/flow` | the driver (Python 3.8 or newer, standard library only) |
| `link/` | `flow-link` (Rust) and the Touch ID helper (Swift), which the app ships to reach a machine from anywhere, and the helper that reads highlighted text on a Mac (Swift); `app/scripts/build-link.mjs` builds them, and [app/README.md](../app/README.md) ("Package it") lists the tools that needs |
| `lib/flowstack.py`, `lib/flowops.py` | `flow stack`; `doctor`, `update`, `sync`, and the fix backups |
| `skills/` | the stage skills (`plan-task`, `implement-plan`, `simplicity-gate`, the `review-*` lenses, `confirm-findings`, `triage-findings`, `walk-review`, `walkthrough-doc`, `discuss-change`, `review-merge`, `address-comments`, `ui-review`, `raise-pr`, `stack-init`, `flow-repair`) |
| `shared/review-common.md` | scope, finding rules, and output format shared by the reviews |
| `shared/*.html` | the follow-up and test report pages |
| `hooks/guard.py` | the guard Claude stages run with |
| `browser/` | the shared Chrome container |
| `config.defaults.json` | generic defaults; your own settings go in `~/.config/flow/` |
| `shared/REFERENCE.md`, `shared/STACK.md` | every setting and file, and how a repository's app is described, for the agents that set Flow up and repair it |
| `shared/examples/stack/` | an example stack profile, for the same agents |
| `scripts/check-publish.sh` | a pre-commit check for private words and secrets (`scripts/install-hooks.sh`) |
| `~/work/<branch>/` | per-task state: plan, reports, notes, logs, `state.json` |
| `~/work/review-<branch>/` | per-review state |
| `~/work/address-<branch>/` | addressing your PR's comments |

## Test the engine

```sh
python3 tests/run.py        # the stages, resume and staleness rules, reviews, UI, address, with stand-in agents
python3 tests/stack_test.py # flow stack, with a stand-in for Docker
python3 tests/ops_test.py   # doctor, update, sync, fix backups
python3 tests/unit_test.py  # browser modes, clipboard, no desktop notifications, the guard settings
```

None of them call real agents, GitHub, or Docker, and each runs with a throwaway home folder.

Flow's code must run on its oldest supported Python, 3.8: nothing newer than it (`str.removeprefix`/`removesuffix`,
`dict | dict`, `list[str]` and `X | None` evaluated at runtime, `match`, `functools.cache`, `zoneinfo`, ...). To
check, run the suites with a Python 3.8 (`uv python install 3.8` gives one) on a copy whose `#!/usr/bin/python3` lines
point at it, since flow and the stand-ins run by their first line.
