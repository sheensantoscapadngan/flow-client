# The Flow desktop app

Building, testing and packaging the app, for people who work on it. To use Flow, start with the
[README](../README.md) instead.

Flow is a desktop app, for macOS and Linux, for changing production software with Claude Code, Codex or Antigravity. It
is a behavior development environment: people work on what their software does, and agents take care of the code. The app
takes a change from an idea to a merged pull request, and a pull request someone is asked to review from the inbox to
their posted comments. It shows each one by how it behaves: what is true now, the decisions made along the way, and the
evidence for each behavior.

- **Build board.** Start a change from a description or a Linear ticket, across one or more repositories. Its stages
  are Planning, Building, Discussion and In review; the top of each page says where it is and what to do next.
  A line by the pull request says whether the change is up to date with main; Update brings main in, and Flow
  resolves any conflicts itself, then waits for you to read what it kept before it pushes.
- **Review board.** Pull requests waiting on you appear by themselves. Start a review and Flow reviews, tests and
  explains the change, then drafts your comments for you to confirm.
- **Try it.** A browser pane runs the change in its own throwaway copy of your app, on this Mac or another machine.
- **Machines and Settings.** Set up this Mac, or any Linux server over SSH, from one checklist; choose which AI tool
  and model runs each role.

The app runs on the Flow engine in this repository and ships with its own copy of it. The engine stays the source of
truth: the app reads what Flow writes (`flow status --json`, `events.jsonl`, the task folder's files) and asks Flow to
act. It adds no state of its own beyond a small settings file. The design is in [docs/design.md](docs/design.md).

## Run it

```sh
cd app
npm install
npm run dev        # the app with hot reload
npm run build      # build into out/
npm start          # run the built app
```

Needs Node 22 or newer to build. `FLOW_APP_DEMO=1 npm run dev` opens the app on demo data, with no setup or sign-ins.

### Package it

```sh
npm run package    # release/mac-arm64/Flow.app (Apple silicon) and release/mac/Flow.app (Intel)
```

Each app is also zipped (`release/Flow-<version>-<arch>.zip`, with a blockmap) and described in
`release/latest-mac.yml`: what the updater reads. Every build passes `--publish never`; only `npm run release`
uploads anything.

On Linux, `npm run package:linux` builds, for x64 and arm64, an AppImage (runs on most distributions as it is, and
updates itself from `release/latest-linux.yml` and `latest-linux-arm64.yml`), a `.deb` and an `.rpm` (installed as
`/opt/Flow`, started as `flow-desktop`, and updated the way they were installed). Build it on Linux: the packages'
tools run there. The AppImage uses the static AppImage runtime (`toolsets.appimage` in `electron-builder.yml`), so it
needs neither libfuse2 nor anything else from the system to open.

Every package carries small programs built from `link/`, which `npm run package` builds first
(`scripts/build-link.mjs --all`, into `build/link/`, git-ignored):

- `flow-link` (Rust), for the package's own processor, in `Contents/Resources/link` (on Linux `resources/link`). It
  reaches a machine from anywhere.
- `Flow` (Swift, `link/sign/flow-sign.swift`), in the Mac apps only: the Touch ID helper. The file is named `Flow`
  because Touch ID's prompt shows the name of the program that asks.
- `flow-select` (Swift, `link/select/flow-select.swift`), in the Mac apps only: reads the text highlighted in the app
  in front, and takes a picture of its window, when the person presses the shortcut, and sends on the screenshots they
  copy (design.md section 59). It is no part of remote access.
- `assets.json` beside them: flow-link's version, the address this app version's release is downloaded from, the
  SHA-256 of the two files a Linux server downloads from that release (`flow-link-linux-x86_64` and
  `flow-link-linux-aarch64`, static, in `build/link/release/`), and the relay server's own downloads, copied from
  `link/relay.json`. The checksums are of the files built here, so only a release's own packages match its files.

That build needs Rust with four targets, zig and cargo-zigbuild for the two Linux ones, and Swift (the Xcode Command
Line Tools):

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin x86_64-unknown-linux-musl aarch64-unknown-linux-musl
brew install zig && cargo install --locked cargo-zigbuild
```

`npm run dev`, `npm run build` and the tests need none of it (`FLOW_APP_E2E_PACKAGE=1 npm run test:e2e` packages, so
it does). The first build takes a few minutes, one after a change in `link/` about a minute, and one with nothing
changed a second or two: cargo keeps its work in `build/link/target/`, and a build that changes nothing touches no
file. The programs carry no path of the machine that built them.

`build/link/stamp.json` records each file's SHA-256 and a hash of what they were built from (everything in `link/`
but its tests, and the release address). `node scripts/build-link.mjs --check` says whether the build is whole and
still matches `link/`. After packing, `scripts/check-packed.mjs` (electron-builder's `afterPack`) stops any package
whose programs are missing, are for another processor, or are not the files that were built.

The Linux packages are built on a machine with no Rust, from a copy of this repository. They take the programs
built on the Mac:

1. On the Mac, at the commit being packaged, `node scripts/build-link.mjs --all` (`npm run package` and
   `npm run release` have already run it).
2. Copy the repository to the Linux machine with `app/build/link/` in it. `app/build/link/target/` is cargo's own
   folder and can be left out (`rsync --exclude /app/build/link/target`).
3. There, `npm run package:linux`. It runs `build-link.mjs --linux` first, which builds nothing when the copy passes
   the check, and otherwise stops and says what is wrong: a file missing, changed, or built from another `link/` or
   app version than the copy has.

For a release, copy after `npm run release` and do not build again in between, so the Linux packages carry the
same `assets.json` as the Mac apps and its checksums are those of the files the release has.

`npm run package` replaces the app under a running instance. On macOS closing the window does not quit Flow, so
clicking it in the Dock brings back the old process, still showing the old build. The app watches its own `app.asar`
and `Info.plist` and, when either changes, shows "Flow was updated. Restart to use the new version" with a Restart
button. Quitting with Cmd-Q and opening it again does the same.

`npm run package` leaves the apps unsigned (it sets `CSC_IDENTITY_AUTO_DISCOVERY=false`), so building needs no Apple
Developer ID. On the Mac that built it the app opens as usual. Copied to another Mac, Gatekeeper stops it the first
time: Control-click it and choose Open, or run `xattr -dr com.apple.quarantine Flow.app`.

To copy Flow to another Mac that opens it like any downloaded app, `npm run package:signed` (scripts/package-signed.mjs)
signs it with the keychain's "Developer ID Application" certificate under the hardened runtime
(`build/entitlements.mac.plist`: only what Electron's V8 needs), has Apple notarize it, staples the ticket, checks it
with `spctl`, and zips each app to `release/Flow-<commit>-<arch>.zip`. `-- --arm64` or `-- --x64` builds one. The
notary login stays out of the repository: store it once with
`xcrun notarytool store-credentials flow-notary --apple-id <you> --team-id <team>` (it asks for an app-specific
password from account.apple.com), or set `APPLE_KEYCHAIN_PROFILE` to another profile, or electron-builder's
`APPLE_API_KEY`/`APPLE_API_KEY_ID`/`APPLE_API_ISSUER`. `-- --no-notarize` signs only. `release/` is gitignored. Flow itself ships inside
the app: `npm run package` runs `scripts/bundle-engine.mjs`, which copies the engine (`bin`, `lib`, `skills`, `scripts`,
`shared`, `hooks`, `browser`, `install.sh`, the two config files; no tests, no `app/`) and a `.bundled` file with the
commit into `Contents/Resources/flow`. On launch the app copies that to
`~/Library/Application Support/Flow/engine/<commit>` when it is not there yet, removes older copies (keeping the one
`~/bin/flow` links to), and runs `python3 <copy>/bin/flow`. A build made with uncommitted engine changes gets its own
folder (`<commit>-dirty-<hash>`). `tests/e2e/packaged.spec.mts` opens the package for this Mac's
architecture when there is one.

### Release it

A signed Flow updates itself from the GitHub Releases of `sheensantoscapadngan/flow-client` (`publish` in
`electron-builder.yml`; [docs/design.md](docs/design.md) section 35). To publish a new version:

1. Set the new `version` in `app/package.json` (for example `0.1.1`) and commit it. Nothing bumps it for you.
2. Push that commit to `flow-client`. The release's tag points at it, and linked machines clone Flow from there.
3. From `app/`, with `gh` signed in to an account that can create releases there, and the Developer ID certificate
   and the `flow-notary` profile set up as for `package:signed`:

   ```sh
   npm run release -- --dry-run   # builds, signs, notarizes and checks everything; publishes nothing
   npm run release                # the same, then publishes release v<version>
   ```

`scripts/release.mjs` refuses to run when the working tree has changes, when the tag `v<version>` or a release of
that name already exists, or when the commit is not on GitHub yet. It builds both arches through
`scripts/package-signed.mjs --release` (signed, notarized, stapled; the engine records `flow-client` as its origin),
checks `latest-mac.yml` names this version and both zips, then runs `gh release create` as a draft with
`latest-mac.yml`, both zips, their blockmaps, a disk image per arch and the two flow-link files for Linux servers,
and publishes it once every file is uploaded, so no Flow sees a release without its `latest-mac.yml`.

Each disk image is uploaded twice: under its own name, and under one that never changes, `Flow-mac-apple-silicon.dmg`
and `Flow-mac-intel.dmg`. The README's download links name those, through
`releases/latest/download/<name>`, so they start the download from whatever release is latest. The two AppImages
get theirs, `Flow-linux-x86_64.AppImage` and `Flow-linux-arm64.AppImage`, once the Linux packages are on the
release:

```sh
node scripts/download-links.mjs           # adds each copy that is missing, then checks all four
node scripts/download-links.mjs --check   # only checks; exits 1 while any download link would fail
```

Until then "Download for Linux" finds nothing, so add the Linux packages and run it straight after the release.
`--from <folder>` uses installers already on this machine and saves downloading them again.

The two flow-link files are `flow-link-linux-x86_64` and `flow-link-linux-aarch64`. Their names carry no version,
because the release does. A remote machine downloads its one from the release of the app version that set it up and
checks it against the SHA-256 in that app's `assets.json`, so before anything is uploaded the script checks that:

- the build in `build/link/` is whole and from this commit's `link/` (`build-link.mjs --check --all`);
- `assets.json` inside both Mac apps, and inside both zips, is byte for byte `build/link/assets.json`;
- it names flow-link's version from `link/Cargo.toml` and downloads from this release's tag;
- each of the two files has the SHA-256 it lists;
- `flow-link --version`, run from inside this Mac's signed app, prints that version.

`scripts/package-signed.mjs` checks, for each app, that `flow-link` and `Flow` in it are for that app's processor and
signed like the app: the same Developer ID team, the hardened runtime, a timestamp. It uses your `gh` login; no token is read or
stored. Every signed Flow picks the release up within four hours, or at once with Check now in Settings. A first
install comes from the release page: the `.dmg` (or the `.zip`) for the Mac's chip.

### Test an update locally

A build made with `FLOW_APP_UPDATE_TEST_BUILD` set to a JSON object of environment variables bakes that environment
into the app (`electron.vite.config.mts`, `src/main/index.ts`): Squirrel.Mac relaunches an updated app with no
environment of its own, so the test's settings must travel inside it. Only such a build reads
`FLOW_APP_UPDATE_FEED`, a generic feed URL in place of GitHub; in every other build the override is not in the code.

```sh
S=$(mktemp -d)
export FLOW_APP_UPDATE_TEST_BUILD="{\"FLOW_APP_UPDATE_FEED\":\"http://127.0.0.1:47613/\",\"FLOW_APP_USER_DATA\":\"$S/user-data\",\"FLOW_APP_DEMO\":\"1\",\"HOME\":\"$S/home\",\"FLOW_APP_UPDATE_FIRST_MS\":\"3000\"}"
npx electron-vite build && node scripts/bundle-engine.mjs --committed && node scripts/build-link.mjs --all
B="npx electron-builder --mac zip --arm64 --config electron-builder.yml --publish never -c.mac.notarize=false"
env -u CSC_IDENTITY_AUTO_DISCOVERY $B -c.directories.output=$S/old
env -u CSC_IDENTITY_AUTO_DISCOVERY $B -c.directories.output=$S/new -c.extraMetadata.version=0.1.1
unset FLOW_APP_UPDATE_TEST_BUILD && npx electron-vite build   # out/ back to a normal build
python3 -m http.server 47613 --bind 127.0.0.1 --directory $S/new &
ditto $S/old/mac-arm64/Flow.app $S/run/Flow.app && open $S/run/Flow.app
```

Both builds must be signed with the same Developer ID; notarizing is not needed on the Mac that built them. Within
seconds the bar says "A new version of Flow is ready."; Restart opens 0.1.1 from the same place, and Settings says
"Flow 0.1.1 · Up to date". Demo data and the test's own user data and `HOME` keep it away from your Flow. Squirrel.Mac
keeps its own files in `~/Library/Caches/dev.flow.desktop` and `dev.flow.desktop.ShipIt`; remove them afterwards.

## Test it

```sh
npm run typecheck
npm test           # vitest: the pure logic in src/shared, against the real fixtures
npm run test:e2e   # builds, then Playwright launches the app on the fixtures and walks the slice
npm run test:e2e -- tests/e2e/record.spec.mts   # one spec (any Playwright arguments pass through)
```

Set `FLOW_APP_SHOTS=<dir>` to have the end-to-end test save its screenshots there (default `test-results/shots`).

A spec ends its app with `closeApp(app)` from `tests/helpers/close-app.mts`, never a bare `app.close()`. Under
Playwright, on a busy Mac, Electron can take from seconds to over a minute to exit after its window closes (it waits on
the renderer and on Playwright's inspector session; a real quit takes milliseconds), so `closeApp` waits 5 s and then
ends the process.

Several runs can share this folder at once (several agents, say). `npm run test:e2e` (`scripts/e2e.mjs`) gives each
run its own `.e2e/<run>/`: the app built there (`electron-vite build --outDir`), a `package.json` pointing at that
build with `fixtures/` and `resources/` linked back, and Playwright's output in `results/`. The specs launch
`FLOW_APP_E2E_APP` (that folder) and each makes its own temp user data; the demo app and previews listen on free
ports. So no run swaps the code under another's app or empties another's output. The build is removed when the run
ends, and `results/` is kept when something failed (the path is printed). Plain `npx playwright test` still works
against `out/` and `test-results/`, but shares them with everyone else. Screenshots in `docs/ux/` and
`test-results/shots/` are still written by every run; the last one wins.

The pictures people see first are `docs/ux/readme-*`, in light and dark: the `.webp` ones in the README, the `.png` ones
in [How Flow works](../docs/how-it-works.md). `tests/e2e/readme.spec.mts` renders them all; run it and commit them when
what they show has changed. The text around them is about the reader and their own software. The example stays in the
pictures, so it has to make sense with nothing said about it.

`docs/ux/` keeps only the screenshots the docs show. Its `.gitignore` ignores every other PNG a run writes there, so
an e2e run leaves no clutter; to show a new one in a doc, `git add -f` it.

A spec takes every screenshot with `screenshot(page or element, path)` from `tests/helpers/screenshot.mts`, never with
Playwright's `.screenshot()` itself: the helper finishes every animation and transition first, one that starts while
it captures too, so no screenshot catches a control half faded in under the pointer. `tests/unit/screenshots.test.ts`
fails on a spec that takes one itself.

A spec that waits for the page to settle before it measures or looks (a height, an overflow, a screenshot of a
loaded page) calls `settle(page)` from `tests/helpers/settle.mts`: every frame near the view drawn, every animation
that ends ended, and one that never ends (a running card's pulse in the sidebar, a spinner) left alone, since waiting
on it never returns. `tests/unit/settle.test.ts` fails on a spec that waits on `getAnimations()` itself.

`packaged.spec.mts` opens the package in `release/` and never rebuilds it (it is often the copy someone is running).
Its version check skips when the package was built before the app's latest committed changes; `npm run package`
brings it up to date.

## Where the data comes from

The main process picks a data source when it starts (`src/main/index.ts`):

- **The flow service** (`src/main/service.ts`). The app runs the Flow it came with (`src/main/engine.ts`; in
  development `FLOW_APP_ENGINE`, which `npm run dev` sets to this checkout): `flow home start --json`, and talks to the API in `docs/design.md` section 3 with the token it returns. The token
  never leaves the main process.
- **Fixtures** (`src/main/fixtures.ts`). Real `flow status --json` snapshots and events captured from a stand-in build
  (`fixtures/`) and a stand-in review (`fixtures/review/`), played as two small boards you can drive: approving starts
  a run, the run stops for a finding, deciding it moves the card on; a review's triage decisions, draft edits, holds,
  posting and follow-up move a review card the same way. A real Claude turn (`fixtures/turn.jsonl`) is replayed for
  every build message; finding threads answer from the finding.

Fixtures are demo data for development and the e2e tests only (`FLOW_APP_DEMO=1` or `FLOW_APP_DATA=fixtures`); the
app never falls back to them. The This Mac screen runs the app's own `flow doctor --json --offline`.

Environment variables, for tests and side-by-side runs:

| Variable | Meaning |
| --- | --- |
| `FLOW_APP_ENGINE` | run this Flow checkout instead of the one the app came with (development; `npm run dev` sets it) |
| `FLOW_APP_BUNDLE` | tests: a bundle to copy and run, as if it were `Contents/Resources/flow` |
| `FLOW_APP_DEMO`, `FLOW_APP_DATA=fixtures` | demo data (development and e2e tests) |
| `FLOW_APP_USER_DATA` | where settings live (a temp dir in tests) |
| `FLOW_APP_SPEED` | how fast fixtures replay turns and runs (tests use 20) |
| `FLOW_APP_BROWSER_ENDPOINT` | with fixtures, a Chrome debugging endpoint (`http://127.0.0.1:<port>`) for the live pane |
| `FLOW_APP_SLOT_URL` | with fixtures, what Preview loads for a demo slot (otherwise a stand-in page the app serves on a free local port) |
| `FLOW_APP_NOTICES` | tests: `quick` watches the boards for notifications, with short waits; `ask` also acts as a Mac where nobody answered Flow's question yet |
| `FLOW_APP_OVERLAY` | tests: `real` takes the shortcut, reads highlighted text and shows the small window on this Mac (design.md section 59), which a demo or test run never does |
| `FLOW_APP_UPDATE_FAKE` | outside a package, a stand-in updater: each check finds this version (or nothing, with `none`) |
| `FLOW_APP_UPDATE_FAKE_MS`, `FLOW_APP_UPDATE_FIRST_MS` | how long the stand-in's check takes; when the first check runs (default 10 s) |
| `FLOW_APP_LINK` | tests: the folder with remote access's program (`flow-link`, `assets.json`, and `Flow` on a Mac), in place of the app's own. A demo or test run has remote access only when this is set |
| `FLOW_APP_LINK_DIR` | tests: this computer's folder for remote access, in place of `~/.local/state/flow/link`. A demo or test run that sets none gets `link` in its user data, never the folder under the home folder |
| `FLOW_APP_LINK_REMOTE` | tests: `flow-link`'s path on a machine, in place of `/usr/local/lib/flow-link/flow-link` |
| `FLOW_APP_LINK_ALLOW_PRIVATE` | tests: `1` lets the relay server's address be a private one |
| `FLOW_LINK_BASE_URL` | tests: where a machine downloads `flow-link` from, in place of the release named in `assets.json` |

### Fixtures

`npm run fixtures` (or `python3 app/scripts/make-fixtures.py`) rebuilds `fixtures/` from a real flow build with the
stand-in agents in `tests/fake_agent.py`, in a temporary `HOME`. It snapshots each phase: planning with an open
decision, plan ready, approved, building, needs you, ready to test, finished. Temp paths are replaced with
`/fixture` and the checkout path with `/flow`. With `FAKE_REAL_MEDIA=1` the stand-in agent records a real WebM and
real PNG screenshots. The stand-in's slot URL answers nothing on another Mac, so demo cards show a stand-in app in
Preview instead.

`python3 app/scripts/make-review-fixtures.py` (also part of `npm run fixtures`) runs a real `flow review` of a
stand-in PR in a temporary `HOME` with the stand-in `gh`, through every phase (review, triage, comments, posting, an
author push and a follow-up round). It keeps what `flow status --json` prints at each phase (`fixtures/review/status/`)
and the files the review writes (`fixtures/review/task/`), as the app reads them.

`fixtures/turn.jsonl` was captured once from `claude -p --output-format stream-json --include-partial-messages` on a
tiny repo, then trimmed: the init line keeps only its basic fields, tool-input deltas are dropped (the app does not
draw them), and paths are scrubbed. Recapture it the same way if Claude's stream format changes.

## How it is put together

```
src/
  shared/      types.ts  the engine's shapes, as captured; never a field flow does not write
               logic.ts  pure functions: board columns, stage strip, the one primary action,
                         decisions grouping, conversation folding. Unit tested.
               review.ts review cards: reviewView() (the one adapter from flow's review status), columns, strip,
                         primary action, triage groups and counts, follow-up statuses; the PR chip's prRef(),
                         codeLink() and isGithubUrl(). Unit tested.
  main/        index.ts  window, IPC handlers, the flow-file:// protocol, settings, data source choice
               flow.ts   finding flow and running it with the login shell's environment (Finder-launched apps
                         get a bare PATH)
               datasource.ts, service.ts, fixtures.ts
               cdp.ts    the live pane: screencast frames from the agent browser, input while taken over
  preload/     index.ts  window.flow: named calls only. No Node, no token, no file system in the renderer.
  renderer/    App.tsx, views/ (Board, Card, ReviewCard, Machine, Settings, Setup), components/ (behaviour/,
               record/, address/, Chat, BrowserPane, TryIt, NewCard, NewReview, Inbox, Machines, ...)
```

Security: context isolation on, sandboxed preload, no Node in the renderer, a strict CSP. Task files (screenshots,
videos, reports) reach the renderer through `flow-file://task/<task>/<path>`, which the main process serves from the
data source, adding the token for the service and passing `Range` through for video.

### On screen

[docs/design.md](docs/design.md) describes each screen and the reasons behind it. In short:

- **A change's page** (`views/Card.tsx`): the full name, its repositories and branch, the labelled stages and the
  Next panel at the top, then the tabs Chat, Behavior (what it does, each behavior with its proof), Decisions and How
  it’s built, each shown when it has something in it (design.md sections 17 to 19 and 24). Everything on them offers Ask
  and Change: a change comes back as the same thing, changed, before anything is made (section 49).
- **A review's page** (`views/ReviewCard.tsx`): the pull request first, then the tabs Chat, Behavior, Findings (each
  becomes your comment on the PR or is dropped), How it’s built and Comments, and review rounds with what changed
  since your last one (sections 6, 31 and 32).
- **Try it** (`components/TryIt.tsx`, `components/BrowserPane.tsx`): one browser pane for the change's running app,
  with a persistent sign-in per repository and slot, and the agent's own browser when Flow is testing (sections 16 and 26).
- **Machines and Settings** (`views/Machine.tsx`, `views/Settings.tsx`): setup, sign-ins, what runs where, models
  per role and review lanes (sections 9, 13, 33 and 34).

### Links

The PR chip and any file:line or comment in a review call `window.flow.openGithub(url)`; the main process opens the
URL in the default browser only if it is an `https://github.com/` URL. Ticket links go through `openSourceUrl`, which
allows only a connected source's host. Other links open in the default browser for any `http(s)` URL and nothing
else: no `file:` or custom schemes, and the app window itself never navigates.

## The engine's API

`src/main/service.ts` follows `docs/design.md` section 3 as the engine serves it from `lib/flowapi.py` (`flow home`),
and `tests/unit/service.test.ts` holds it to those shapes with a stand-in server. `flow home start --json` prints
`{port, url, version, token}`, and every `/api/` call carries the bearer token.
