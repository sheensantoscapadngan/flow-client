# flow's files and settings

For people and agents changing a machine's flow setup. `flow doctor` checks everything here;
`flow fix` repairs it with Claude. Stack profiles have their own page: [STACK.md](STACK.md).

## Where things live

| What | Where | Synced by `flow sync` |
|---|---|---|
| flow itself (CLI, skills, guard, browser container) | this checkout; `install.sh` links it | no; `flow update` |
| Private folder (settings, per-repo settings, notes, stacks) | `~/.config/flow/` (`FLOW_CONFIG_DIR`) | yes |
| Machine-only settings | `~/.config/flow/machine.json` | never |
| Backups taken before `flow fix` / `flow stack init` | `~/.config/flow/.fix-backups/` | never |
| Last-sync record per host | `~/.config/flow/.sync/` | never |
| Tracker keys (`flow connections`) | `~/.config/flow/connections/` (mode 600) | never |
| Task folders | `~/work/<branch>/` (`work_dir`) | no |
| Stack state, update record | `~/.local/state/flow/` | no |
| Caches (slot env and files, overlays, related-repo checkouts) | `~/.cache/flow/` | no |

The private folder never belongs in a repository. Keep it `chmod 700`; `flow doctor` warns otherwise.

Remote access, once it is set up in the app, keeps its files in `~/.local/state/flow/link/`, for the app and the
engine alike. The folder does not follow `stack_state_dir`. Its program writes these files; flow only reads them
(`app/docs/shapes-link.md`):

| File | What it is |
|---|---|
| `config.json` | This computer's part in remote access. Remote access is set up when it names a relay. |
| `hosts.json` | The machines ssh reaches through remote access, each with its device id and its pipe. |
| `link.sock` | The socket the app talks to the program on, while it runs. |
| `pipe/<host>` | One small program per machine, which ssh runs to reach it. |

```
~/.config/flow/
  config.json                 shared settings
  machine.json                this machine only
  repos/<name>/
    repo.json                 settings for one repository
    notes.md                  rules agents follow on top of the skills, for this repository
    stack/                    its stack profile (STACK.md)
```

## How settings combine

Each layer replaces the keys it sets: `config.defaults.json` (this checkout) → `config.json` →
`machine.json` → the repository's `repo.json`. A `repo.json` applies to a repository when its `"remote"`
(`owner/name`, any case) matches the repository's GitHub remote, or, without `"remote"`, when its folder name
matches the repository's name. In a change that spans linked repositories, each repository's files use that
repository's settings.

## Settings

Shared (`config.json`) or per repository (`repo.json`):

| Key | Meaning |
|---|---|
| `base_branches` | The base branch of a new change with none picked, and of a change whose own base branch is gone: the first that exists. Without it, the remote's default branch. A card keeps the branch it was made on, so changing this doesn't move it. |
| `exclude` | Local-only paths never reviewed or committed (a local patch to a config file). |
| `groups`, `match_order` | How changed files are grouped and ordered for reviews and walkthroughs. |
| `skim` | Generated files reviews only skim (lockfiles, snapshots). |
| `ui_patterns` | Changed files that mean the change has UI, for `flow ui` and the test pass. |
| `user_text_paths`, `user_text_lines` | Files and added lines with text users read, for the writing review. |
| `integration_triggers`, `integration_doc_triggers` | Added lines that call outside systems, or docs that tell readers to run outside tools; the integration review gets them as a hint (it runs on every change). |
| `doc_shell_fences`, `doc_command_skip` | Which docs code blocks are commands, and which commands are too common to check. |
| `related_repos` | `[{"repo", "when", "paths", "local", "about"}]`: another repository reviews should read when changed paths match `when`. |
| `codex_model`, `codex_effort` | The model and reasoning effort for stages that run on Codex, where their role sets none. |
| `codex_fix_effort` | The reasoning effort for reviews of fixes that run on Codex: a fixes check, and the reviews a review-fix round reruns on its fixes (default `high`; empty uses `codex_effort`). |
| `claude_models` | `{"<stage label or prefix>": {"model", "effort"}}`: the Claude model and effort for a stage, by exact label or the longest prefix that matches. By default the walkthrough (`doc-`, `followup-`) runs on Sonnet at xhigh effort, `confirm-findings` and `merge-check` on Opus, `plan-review` on Fable, and the record's `check-decision` (the conflict check, and `check-decision-links`, which links a card's behaviors to earlier cards') on Sonnet at low effort, as does the Review inbox's `glance-pr` (what a waiting PR changes, from its diff), and the writing check's passes (`writing-`); other stages use your default Claude model. A stage's writer and its revisions must share one entry, since a revision continues the writer's cached session. |
| `autopilot` | `true` (default): `flow approve` starts `flow run`, which runs to "ready to test" and stops only for what needs you, and a passing `flow finish` commits, pushes, and opens the PR. `false` stops after each command and leaves committing and `flow pr` to you. |
| `run_doc` | `false` (default): `flow run` skips the walkthrough on your own builds (`flow run --doc` or `flow doc` writes it). `true` writes it beside the test pass. |
| `walkthrough_settle_minutes` | `30` (default): `flow home` writes a build or review card's out-of-date walkthrough again by itself (`flow doc`) once the card's code has been quiet this long and nothing else runs for it. While it writes, it gives way to anything you start on the card and tries again a window later. On a review card whose PR's author pushed, it also runs `flow followup` (you posted comments) or `flow review` (you did not) once the push has been quiet this long, with no test pass; both only read GitHub. Nothing else runs by itself: tests run when you ask (Test again) or `flow finish`. |
| `plan_review` | `true` (default): Fable reviews each finished plan, and `flow approve` waits for its approval. `false` turns the step off. |
| `writing_check` | `true` (default): flow checks what it writes for people (walkthrough parts, plans, findings, PR drafts) against `skills/writing-rules.md` with `lib/flowwriting.py`, and gives the writer one revision pass with what it flags. What is still flagged after that pass is a note in the card's `writing.json`; it never stops the work. `false` turns the check off. |
| `explain_failures` | `true` (default): after a test pass, a failing test case no finding explains is written up as a finding (`flow findings --explain-tests`, one cheap pass on the `check-decision` model setting): what goes wrong and for whom, who it hits, where in the code, and the fix. On a review, a later finding that restates one you already decided or posted is marked as the same (`flow findings --same-as`), so you are not asked again. Both run in the background and are kept, so the same question is never asked twice. `false` turns both off: a failure then reads as the test saw it. |
| `merge_check_hook` | `true` (default): a build task installs `post-merge` and `post-commit` git hooks that run `flow merge-check` in the background after a merge from the base branch. `false` stops installing them (delete the hooks to remove them). |
| `max_gate_retries`, `review_fix_rounds`, `delta_reviews`, `fix_check_review_passes` | How many times the gate and the review-fix loop run, and which reviews rerun on fixes (the gate always does). |
| `rework_alarm_rounds` | After how many rounds running of findings in code the last fix round wrote the loop stops patching and asks you whether to rethink (default 2; 0 turns it off). |
| `walk_lookahead`, `address_batch_size`, `address_lint_every` | Pacing of the interactive sessions. |
| `formatters` | `[{"dir", "package", "files", "args"}]`: an npm formatter flow runs on changed files under `dir` (matching `files`) after implementing and after each fix round, at the version in that folder's `package-lock.json`. |
| `doc_verify`, `test_interactive` | Whether the walkthrough is checked by the main reviewer (Code review's tool), and whether the test pass runs as an interactive session in the terminal (default `false`: it runs unattended and leaves the steps only you can do for `flow test`). |
| `before_pass` | (also per repository, in its repo.json) Whether a build or a review first sees the existing behavior its change alters on the app as it was (the Before pass), in the card's slot before the change's app starts (default `true`). `flow before` runs it whenever you ask. |
| `stack` | In `repo.json` only: `{"use": "<other repo>"}` borrows another repository's stack. |

Machine-only (`machine.json`):

| Key | Meaning |
|---|---|
| `work_dir` | Where task folders go. |
| `clones_dir` | Where the desktop app's New card clones a GitHub repository that is not on this machine yet (`~/src`). |
| `worktree_roots` | Globs of worktree folders, for finding linked worktrees and related repositories. |
| `browser` | `chrome-extension` (Claude in Chrome on a Mac you sit at), `cdp-container` (`flow browser`, Linux), `cdp-local` (a Chrome you started with a debugging port). |
| `browser_ports` | `{"cdp", "novnc", "vnc"}` for the browser container (9222, 6080, 5900). |
| `browser_no_sandbox` | Run the container's Chrome without its sandbox, only when the host blocks it. |
| `cdp_endpoint`, `playwright_mcp` | The debugging endpoint, and the pinned Playwright MCP package that the test pass and the cdp modes use (keep `PLAYWRIGHT_MCP` in `scripts/setup-machine.sh` in step). |
| `home_port` | The loopback port `flow home` serves the page `flow connect` opens on (8090). |
| `flow_origin` | The repository `flow machine add` clones flow from when this copy does not say: a checkout with no origin remote, or a Flow app copy packaged without one. |
| `stack_state_dir`, `stack_cache_dir`, `cache_dir` | Override the state and cache folders. |
| `stack_port_offset` | Added to every stack's `web_port_base` and `db_port_base` on this machine (for example 100: slot 1 serves on 8301 instead of 8201). Use it when another machine runs the same stacks and an editor forwards that machine's slot ports to this one, which would otherwise take the same local ports. |
| `changes_at_a_time` | How many changes this machine works on at a time (3). A build, a review of a pull request or a round asked for beyond that waits its turn and starts by itself when one of the others is done or needs its person. Changed under **Machines** in the app. |
| `trim_build_cache` | `true` (default): Docker's build cache not used for a week is removed while there is more than 20 GB of it (`flow storage`). It is shared with builds outside flow; `false` leaves it alone on this machine. |
| `tunnel_host_name` | The host name `flow doctor --tunnel` uses in the SSH config it prints. |

## Notes

`repos/<name>/notes.md` holds rules for that repository that its own instruction files (AGENTS.md and the like)
do not cover. Every agent prompt points at it, and editing it reruns the reviews it affects, as editing a skill
does.

## Two commands on one card

Any flow command runs beside the others on the same card. One waits only while another holds what it needs (the
change's code for writing, the card's app, the same conversation), and says so once, with roughly how long and how to
cancel: "Waiting for the review's test pass to finish with the app (about 10 min). Press Ctrl+C to cancel." It starts
by itself when that ends. A decision, a mark or an answer is written at once, whatever runs; what it makes due
(drafting a review's comments once every finding is decided, a change's decided fixes) `flow home` starts by itself,
once, whether or not the app is open. `flow done`, `flow merge` and `flow delete` stop what runs on the card before they
clean up; only what is going up to GitHub finishes first.

## Commands that keep a machine healthy

- `flow doctor`: tools and sign-ins, the install, the private folder, stack profiles, the browser, ports
  reachable from other machines, the firewall, whether flow runs as root on Linux (a warning: it works, since flow
  gives its agents `IS_SANDBOX=1` there, but they can then change anything on the machine), updates. `--json` for
  tools, `--tunnel` for the SSH config.
- `flow support-bundle [--days N] [--out FILE] [--json] [--summary]`: saves Flow's own logs as a zip to send to
  Flow's developer (default `./flow-logs-<date>.zip`, the last 7 days). It holds `README.txt` (what is and isn't in
  it), `summary.json` (versions of the app, Flow, the system and tools; `flow doctor`'s checks; which settings are
  set; card counts), `cards.json` (each card's stages with status, times and counts), `runs.jsonl` (each command run
  with its start, length and exit code, stage changes, how long each chat turn's steps took before its agent started
  and how long the agent took to answer, and Flow's own error lines and tracebacks), `service.log`
  (`flow home`'s errors), `app.log` (the app's `main.log`, with `--app-logs DIR`) and `machines.json` (other
  machines and setup step results). It is built from known-safe fields only, never by copying a file, so no code,
  plan, finding, decision, chat, agent output, PR text, test report, title, branch, repository, path, host, account,
  environment variable, key or saved login goes in; every text is then scrubbed again (`lib/flowsupport.py`), and
  cards, repositories and machines are named card-1, repo-1, machine-1. `--summary` prints the short diagnostics
  (versions and checks) the app's Copy diagnostics copies; `--json` says what was saved.
- `flow update`: pulls this checkout, relinks skills, checks the result. `--rollback`, `--to <commit>`.
- `flow autoupdate on|off|status`: a timer (systemd on Linux, launchd on a Mac) that runs `flow update --auto` every
  few minutes (`--every`).
- `flow machine add <host>`: sets up another machine over SSH (tools, sign-ins, clone, autoupdate, private folder).
  `flow machine setup` installs the tools here (`scripts/setup-machine.sh`).
- `flow sync push|pull <host>`: copies the private folder between machines; `--data`, `--code`. With no host, `push`
  goes to every host synced before (`.sync/hosts.json`); flow notes when one is behind. `--keep-theirs` (with
  `--yes`) keeps files changed there and sends the rest; `--stack NAME` limits `--data` to that stack.
- `flow machine prepare <host> [--data NAME,...]`: what a card placed on another machine takes from here, sent before
  the card is made there (the app's New change, the queue and Start review do it): the private folder, keeping
  files changed there, then the named stacks' data. Only to hosts flow syncs with.
- `flow capacity [--json]`: how much room this machine has for more work: CPUs and load, free memory and disk,
  the container runtime, slots in use per stack, the stages running now, the repositories and their stack data,
  the required doctor items that fail (and the warnings another machine's page shows too: flow runs as root), and a
  `headroom` score with the reason (formula in `lib/flowcapacity.py`).
- `flow storage [--json]`, `flow storage clean [--json]`: what flow keeps in Docker here that no single card owns, and
  cleaning it up. `flow home` does it by itself, once a day and shortly after a card's worktree went, and gives way to
  any build. It removes images built for a worktree that is gone, the older shared app images, the data of a slot
  nobody holds, and old build cache (`trim_build_cache`); only what flow can tell is its own, never a baseline, and
  nothing a container uses. It never starts Docker, and asks it nothing on a machine where no stack was ever set up.
- `flow models [--json]`, `flow models set '<json>'`: which AI tool, model and effort runs each role here, in
  `machine.json`'s `agents` (`default`, `build`, `testing`, `plan_review`, `code_review`, `second_look`, `writeups`;
  `lib/flowrunners.py`). `testing` (the test pass, the Before pass, setting up replays) left unset runs as `build` is
  set (replay setup as `writeups`), so nothing changes until you set it; Use recommended sets it to Opus at medium
  effort. `code_review` is the main reviewer: every review lane, the check of findings, the merge check and the
  walkthrough's checks; unset, the tool other than Building's. `second_look` runs Bugs, second look and lanes of your
  own set to run there, always on another tool than `code_review`'s; with no second tool set up they are skipped, and
  the review says so. The tools used are `agent_tools` when set, else the ones installed here.
- `flow home start|url|stop`: this machine's home page and the desktop app's API, on 127.0.0.1 only. Every request
  must name 127.0.0.1 or localhost as its Host. The API takes the token in `~/.local/state/flow/home-token`; the
  pages take a link with a key (`?k=`, good for an hour, then a 12-hour cookie), which `start` and `url` print and
  `GET /api/page-key` gives the app.
- `flow fix ["what is wrong"]`: a Claude session that repairs the private folder; `--undo` restores the backup
  (`--if-latest <backup>`: only when that backup is the newest). The app's Repair with Claude holds the same session
  a turn at a time: `flow fix --turn --message-file F [--new]` (the first turn backs the folder up) and `flow fix
  --done` (runs `flow doctor` again); its conversation lives in the work folder's `.repair/`.
- `flow stack init`: a Claude session that writes a repository's stack profile.
- `flow connections [--json]`: the trackers flow reads tickets from (Linear today), each connected or not.
  `connect <source>` reads a key from standard input (or asks), checks it with the tracker and keeps it in
  `connections/<source>.json` (mode 600); `disconnect <source>` removes it. `flow ticket <key or URL> [--json]`
  prints a ticket as `{source, id, key, title, body, url, branch, state, team, assignee, labels}`. `flow tickets
  [--json]` lists the open tickets assigned to you in every connected tracker, most recently updated first.
- `flow repos [<search>] [--json] [--refresh]`: the repositories a new card can start in: the checkouts flow knows
  here (earlier cards', the private folder's, the clones folder's) and what `gh` can see on GitHub (cached five
  minutes). `flow repos branches <repo>` lists a repository's branches, the default first; `flow repos clone
  <owner/name or URL>` clones one, blobless, into `clones_dir` (machine.json, default `~/src`), or fetches the clone
  already there.

## Commands for scripts and the desktop app

- `flow pr --now [task] [--yes]`: Open the PR now (app/docs/design.md section 24). On a built change with no PR, it
  commits and pushes what is there, writes the PR text with raise-pr from what exists, and opens a normal PR, without
  waiting for reviews, tests, final checks, the merge check or undecided findings. What wasn't done is recorded once
  as a process decision; nothing asks about it again. Work still running carries on and reports to the card, but
  edits nothing by itself from then on (the review-fix loop and the check of fixes only report). While a step is
  changing the code (a round of fixes, the build, a chat turn) it says so in one line and opens the PR when that
  ends; it refuses while `flow discuss` is open in a terminal. Run again once the PR is open, it commits and pushes
  what changed since (fixes you made later are pushed this way by themselves, after their check). `pr_now` in
  `flow status --json` says what isn't done (`left`), what still runs, and whether it was opened early.
- `flow merge [task] [--method squash|merge|rebase] [--check] [--yes] [--json] [--no-done]`: merges the card's
  open PRs with your own gh. The card's other repositories go first, then its own. Each PR is pinned to the head
  that was checked, never `--admin` or `--auto`, and the first failure stops it. `--check` only says whether they
  can merge now and why not. It writes to GitHub, so it asks first, or takes `--yes`. Once merged, it runs `flow done`
  unless `--no-done` is given.
- `flow done [task] [--force] [--json]`: stops what runs on a finished card, then cleans up after it. When something
  will not stop, nothing is removed and it says so. It keeps the record, tears the app's
  stack down (`flow stack teardown`), removes test files, then removes each worktree Flow made and its branch.
  Uncommitted or unpushed work keeps its worktree unless `--force` is given. A worktree another card still uses
  always stays, with its branch and stack, until the last card that uses it is done. It is safe to run again, and it
  carries on after a crash. Flow runs it by itself once every PR of the card is merged; a PR closed without merging
  leaves the card as it is until you mark it done.
- `flow replay [task] <ID>`: plays one browser test of the card again in Flow's browser, live, from the recording the
  last test pass made of it: its setup with fresh names (or a quick agent that sets it up), its sign-in, then its
  steps about a second apart. It is not a test and changes no result. It stops at a step it can't do and says which
  and why, leaving the page as it is. `--stop` ends it there at once; `--take-over` with it hands you the browser,
  and Flow's own test runs wait until you `--stop` again; with nothing playing, `[<ID>] --stop --take-over` hands
  you the page the last replay (of that test) ended on. `--status [--json]` lists the card's recorded tests and how
  each one's last replay ended. It needs Flow's browser: not on a machine that uses Claude in Chrome without it.
- `flow rec [--base] [--as NAME] [--max-seconds N] -- COMMAND [ARG ...]`: runs a command-line test's command in a
  terminal of its own, shows its output as it comes, and keeps a recording of it in the card's folder
  (`test-casts/NAME.cast`, asciicast v2 with its exit code and how long it ran), with credentials hidden. Output past
  256 KB or a run past 10 minutes is cut, and the recording says so. It ends with the command's exit code. A test
  report's exchange that names the recording (`"cast": "test-casts/NAME.cast"`) shows what it recorded, never what
  the tester typed; the evidence page plays it. `--base` runs the same command on the base branch: in a checkout of
  the commit the change starts from, which Flow makes in the card's folder (`base-checkout/`), reuses while the base
  stays that commit, and removes with the card's worktrees; in the same folder of the repository; saved as
  `NAME.base.cast` and shown beside the change's as Before and After. `--base-dir` prints that folder, to build the
  command there first. The test pass runs every command-line check through it (skills/implement-plan).
- `flow http [--as NAME] [-H "NAME: VALUE" ...] [--data TEXT | --data @FILE] [--save NAME=PATH ...] [--max-seconds N]
  METHOD URL`: makes an API test's request itself, prints the answer, and keeps exactly what went and came back in
  the card's folder (`test-http/NAME.http`; the Before pass's in `before-http/`) with credentials hidden:
  authorization and cookie headers, and every value saved with `--save` or filled in from the stack's login
  (`{{login_email}}`, `{{login_password}}`). A path is
  sent to the API of the app Flow runs for the card. Redirects are not followed; an answer past 64 KB is cut, and the
  file says so. `--data @FILE` and `--as` take only files in the card's folder or its worktree. A test report's
  exchange that names the file (`"http": "test-http/NAME.http"`) shows what the file holds, never what the tester
  typed. It ends with 0 when an answer came, whatever its status. The test pass and the Before pass send every API
  check through it (skills/implement-plan); each pass has its own cookies and saved values, so nothing the old app
  answered is sent to the change's app. Your own `flow http` keeps the card's.
- `flow before [task]`: the Before pass now. It chooses, from the plan (a review: the PR and its diff), only the
  checks of existing behavior the change alters, and when there are any, stops the change's app (its data kept),
  starts the app as it was (the base branch's commit, from `base-checkout/`) on the baseline data in a slot that
  holds no one's data (never the card's own slot once it has data, nor another card's), sees each check there
  (screens through the browser, API checks through `flow http`, commands through `flow rec --base`), stops it, and
  writes `before-report.md`, stamped with that commit and the run. The change's app then starts again in its own slot
  with its data; on a card that had no app yet, it takes the old app's slot from the baseline, so its own migrations
  run on data of the old schema. One app of the card runs at a time: Try it and the test pass wait while the old app
  runs, and stop one a stopped pass left running. A build runs the pass by itself beside the code being written, and
  a review beside its reviews, before the test pass, which waits for it and names on each check the before it
  repeats; the evidence page shows each such pair as Before and After, only with that run's before. Run by itself, it
  leaves a running change's app alone (you may be trying it) and says so. A change that only adds behavior has none,
  and no app starts. Stop ends the pass at once, and it runs again next time. Once the base moves on
  (`flow update-base`), the befores show as seen on an older base until the next pass. `"before_pass": false` turns
  the automatic pass off.
- `flow reopen [task] [--later] [--json]`: takes a card that isn't merged out of Done and remakes its worktrees.
  With `--later`, they are remade when work starts on it.
- `flow delete [task] [--check] [--force] [--yes] [--json]`: deletes a card from this machine at any stage. It tears
  the app's stack down, removes each worktree Flow made and its local branch, takes the card's record out of the
  repository's store, and removes its task folder with its chats. Nothing on GitHub changes: no PR is closed and no
  remote branch is deleted. Uncommitted or unpushed work refuses it unless `--force` is given. A worktree another card
  still uses stays, with its branch and stack. `--check` only says what
  would go and what would be lost. It asks first, or takes `--yes`, and stops whatever flow command runs for the card before it deletes it.
- `flow decide <key> <decision>`: records a decision on one finding without a session. On your own change
  `fix`, `drop`, `note`, or `defer` (a point in `discuss-notes.md`; a `fix` stays pending until `flow discuss`
  makes it); on a review `comment`, `drop`, or `ask` (a decision in `triage-notes.md`). A follow-up round's own
  finding takes its round key, `round<n>:<key>` (`followup.findings` in `flow status --json`), and is kept as a point
  in `discuss-notes.md` that `flow comments` drafts and posts. `undecided` takes a decision back while its comment is
  not up. `--reason` / `--note`, `--batch FILE|-` (a JSON list of `{key, decision, note}`), `--json`. On a review,
  `--said "..."` keeps your own note on the decision (how the comment should read, or why you dropped it; `said` in
  a batch item); without `--note` it changes only the note on the decision already made, and an empty one clears it.
  `flow comments` follows the note when it drafts, and a later round that restates a drop carries its note over.
- `flow chat`: more chats on a card beside its main one, each with its own history (app/docs/design.md section
  37). `--list [--json]`, `--new [--title T] [--json]`, `<id> --turn --message TEXT` (or `--message-file`,
  `--attach FILE`), `<id> --rename T`, `--close`, `--reopen`, and `<id> --done`, which checks a chat's edits as Done
  discussing does. While the card plans a chat edits nothing; once its plan is approved one may edit the branch, one
  editing turn at a time per card, checked with the discussion's edits; on a review it is read-only. A card's chat
  (and its main discussion) can use the card's running app in Flow's agent browser when asked, held to the card's own
  addresses and its test logins; `--pane-url URL` with `--turn` says which page to start on (the app's pane sends
  the one it shows). With no app running it says so and offers Try it; a review of code Flow may not run gets no
  browser (app/docs/design.md section 16, "A chat drives the browser").
- `flow repo-chat`: chats about up to three repositories before there is a card, kept in the work folder's
  `.chats/`. `--list`, `--new [--repo PATH | --github OWNER/NAME]` (repeatable; a chat may start with none),
  `<id> --add --repo PATH | --github OWNER/NAME` (a repository added later; the next turn is told),
  `--branch BRANCH` right after a repository (the chat reads that branch, here or on origin, from a detached
  worktree of Flow's own in the chat's folder; the checkout and its other worktrees never change), or `--pr NUMBER`
  there, or `--pr LINK` (or `OWNER/NAME#NUMBER`) on its own (the chat reads that pull request at its newest commit, a
  fork's, a merged or a closed one too, and knows what it says and changes),
  `<id> --read --repo PATH [--branch BRANCH | --pr NUMBER]` (another branch or pull request from the next turn on;
  neither: the checkout again), `<id> --newer` (which of them have commits the chat has not read yet), `<id> --turn --message TEXT`, `<id> --brief` (what to build, drafted from the chat), `--dismiss`,
  `--build [--title T] [--notes TEXT] [--base BRANCH]` (a build card made as New change makes one, through this
  machine's flow home, starting from the branch the chat read unless `--base` says otherwise, from an open pull
  request's own branch, and from the branch a fork's, a merged or a closed one goes into; it needs a repository), `--rename`, `--close`, `--reopen`, `--delete` (its worktrees go with it). A turn reads the code and
  runs read-only commands; it edits nothing.
- `flow logins`: the test logins you saved for the card's repository (the app's Test logins, Saved for), kept in
  its repo settings as `logins.json`, readable only by you. `--json` prints them; `--set-file FILE` replaces them
  with a JSON list of `{where, user, password, note}`. The test pass and `flow ui` are told to sign in with them
  first.
- `flow findings --explain-tests`: writes up each failing test case of the last pass that no finding explains as a
  finding (skills/explain-failure): a plain title, what goes wrong, who it hits, where it is likely caused, and a
  fix. Kept in the task folder's `test-failures.json` per case and the code it ran on. On a review it then does what
  `--same-as` does. `flow findings --same-as`: on a review, marks each later finding (a follow-up round's, or one
  that came after you posted) that restates a finding you already decided or posted with `same_as`
  (skills/same-finding); the earlier decision stands for it. Flow runs both in the background after a test pass, a
  review and a follow-up round. `flow findings --confirm`: checks the reviews' candidates against the code
  (skills/confirm-findings) when nothing has yet, then writes `findings.md`; one at a time per card. Flow runs it in
  the background after a chat turn, so no turn waits for it.
- `flow record --plain`: says again in one plain sentence what each test of the last pass saw, where the test wrote
  it only in shorthand ("6 ticks, next run now+1h") and gave no `seen` (skills/plain-words). Kept in the task
  folder's `plain-seen.json` per test as reported; the record shows it as what the test saw, the test's own words
  under Details. The same cheap pass writes the evidence page's captions (each failing check's caption, a problem's
  title, a plain name for each changed part, the headline), each by the id it was given and kept per input in the task
  folder's `captions.json`; then, when failures the links leave apart may be one problem, the fold pass
  (skills/same-finding, problems mode) says which are. Then the decisions' two cheap passes: which of the card's
  decisions are one decision said twice, or answer one question two ways (skills/same-finding, decisions mode), and
  which choices made without you are worth a second look (skills/second-look); each answer is kept per input in the
  task folder's `record-checks`, so nothing is asked twice. Flow runs it in the background after a test pass, after
  `flow doc` and after a decision is recorded, only when something is left to say.
- `flow record --attention [--json]`: the card's decisions by what needs you (app/docs/shapes-decisions.md): what
  needs you, what is worth a second look and why, the rest in one line, the notes about the work, and the faults the
  Behavior page does not show. Built from the card's files on every status read, no model. `flow record --keep ID`
  keeps a choice made without you as it is (Keep it, Fine as is): it leaves Worth a second look until it changes. A
  fault the walkthrough read in the code that no test showed is its own item to answer (`fault:<id>`), on the
  Decisions tab: Raise it or Drop it on a build (Raise it makes a pending fix), Comment on it or Drop it on a review
  (Comment on it drafts a comment). The answer is a recorded decision on the subject `fault:<id>`.
- `flow record --page [--json]`: the evidence page of the Behavior tab (app/docs/shapes-page.md): the change (the
  few shifts someone who knew the product before would notice, each a Was and a Now, as the walkthrough's Client
  surface part names them, each with the rows that show it), what was seen working, what doesn't work (with the
  findings folded into each problem), what was never seen running, and the checks on existing behavior. Built from
  the card's files on every status read, no model.
- A review that did not finish: `flow status` shows why beside it, in plain words, and where its log is; `flow
  status --json` lists each on the `review_failed` stop as `{lane, name, line, cause, says, log}` (on a review card
  with action `review`, on a build with action `run`). Running `flow review` or `flow run` again reruns only the
  reviews that are not current, so only the ones that failed, then goes on; `--only security,usability` runs exactly
  those, even when they are current. The causes Flow knows (`lib/flowfailure.py`): Claude refusing to run as root (an
  older Flow on that machine: update it), a sign-in that ended, a usage limit, a model the tool can't use, its service
  too busy, a timeout. The first four fail the review at once instead of after a second run.
- `flow comments --draft-only`: writes the review comment drafts and stops. `--yes` posts every draft without
  asking; with `--only-draft IDS` (a draft's decision ids, comma-separated, repeatable) only those drafts, as they
  are, and `--json` prints what went up. `--set N --body-file FILE` replaces draft N's text. Each comment goes up on
  the commit its finding was found on, also after the author pushed: GitHub shows it as outdated where later commits
  changed its lines. One whose commit is no longer the PR's (a force-push) is not posted, with why, and the others go
  up.
- `flow version` (or `flow --version`): the commit this flow runs, with `--json` as `{commit, bundled,
  app_version}`. A copy the Flow app carries has a `.bundled` file and no `.git`; it updates with the app, so
  `flow update` and `flow autoupdate on` only say so there, and it never writes into its own folder.
- Attachments on a conversation turn (`flow plan --turn`, `flow discuss --turn`, `flow thread <key> --turn`,
  `flow chat <id> --turn`): `--attach FILE`, repeatable. The file is kept in the task's `attachments/` folder.
  Images (png, jpeg, gif, webp, up to 5 MB) reach Claude as image blocks; text, code, data and PDF files (up to 10 MB) are named by their path.
  Anything else is refused with the reason. Ctrl+C during a turn (or Stop in the app) stops Claude and keeps the
  session, so the next turn resumes it.
