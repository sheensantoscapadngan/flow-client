# The Review inbox (flowops.API_LEVEL 4)

These shapes are for design.md section 6 ("The inbox: every PR waiting on you"). The code is in `lib/flowinbox.py`
and `lib/flowapi.py` (the routes), the app's in `src/shared/inbox.ts` (`toInbox`, `toInboxPreview`,
`waitingTiles`). `tests/inbox_test.py` uses a stand-in `gh`; `tests/unit/inbox.test.ts` and
`tests/e2e/inbox.spec.mts` (demo data, `FLOW_APP_DEMO_INBOX=1`) cover the app.

Every route reads GitHub through `gh api graphql` only (single sign-on adds `gh search prs` and one `gh api` GET per
organization; see below). Nothing is cloned, fetched or checked out until Start review,
and nothing is ever written to GitHub.

## The inbox

`GET /api/reviews/inbox[?fresh=1][&after=<seq>&wait=<seconds>]`

```
{signed_in, error, fix, login,
 errors: [{org, error, fix, url, sso}],  organizations GitHub left out (sso: single sign-on); the rest still shows
 prs: [{key: "owner/name#number", repo: "owner/name", number, title, url, author, updated, created, draft,
        why: "asked you" | "asked <team name>" | "assigned to you" | "you approved" | "you asked for changes"
             | "you commented" | "your review was dismissed" | "you started a review", team,
        files, additions, deletions, checks: passing | failing | pending | none, labels: [name],
        reviewed: never | before_push | since_push, re_requested, requested_at, head,
        new_commits,                   pushed since your latest review
        turn: yours | author,          Waiting for you, or Waiting on author (you reviewed, nothing new since)
        card: <task> | null,
        underneath: {database, api, config, permissions, dependencies: true|false} | null,   once its glance is done
        sso: {org, url} | null,        single sign-on keeps its details from gh: only what search shows
        starting?, start_error?,      while Start review from this machine is making the card, or failed to
        start_waits?: {machine, to}}], while it waits for that machine's Flow update (Cancel below)
 count,                                PRs with no card that are your turn: the sidebar's count
 hidden,                               PRs hidden with Not for me, not in prs
 mine: [{key, url, waiting, changes_requested}],   your own open PRs with reviewers waiting on you (API_LEVEL 5)
 seq, checked,
 rev}                                  which answer this is, counted as each is put together (below)
```

- **Who is asked.** One query, two searches: `is:open is:pr archived:false review-requested:@me` (a team's request
  counts) and `... assignee:@me`, 50 each (and the one below). A PR in several is listed once: asked, then assigned,
  then reviewed. Newest first by `updated`.
- **Reviewed by you.** A third search, `... reviewed-by:@me -author:@me` (50), finds the PRs you reviewed whose
  request GitHub dropped when you submitted. `turn` is `yours` when your review is asked, when you never reviewed it,
  or when `new_commits` > 0 (commits after the one your latest submitted review was on; after a force-push, those
  committed after you submitted it); else `author`, and `requested_at` is then when you submitted it. `seq` moves
  when a PR becomes your turn. Only PRs that are your turn are glanced in the background.
- **Organizations that hide their PRs.** Search leaves out a single sign-on organization's private PRs without an
  error, so `gh api user/orgs` is listed (every 30 minutes) and each organization asked with `gh api -i
  orgs/<org>/repos` (open ones every 30 minutes, closed ones every refresh); each closed one gets an `errors` line
  with `sso: true` and GitHub's link from `X-GitHub-SSO`, even with no PR of it in the answer.
- **`re_requested`.** You are asked and you have reviewed it before; `reviewed` says whether that review was on the
  head commit (`since_push`) or an older one (`before_push`).
- **`requested_at`.** The newest review-requested or assigned event; Not for me compares against it.
- **Kept and refreshed.** The answer is kept; a request older than 3 minutes, or `fresh=1`, asks GitHub again, and once
  asked flow home asks again every 3 minutes by itself.
- **The newest answer shows.** The app asks by several requests at once (the one that waits for a PR, the reads
  while a review starts, Refresh). One answer is put together at a time and numbered as it starts (`rev`, counting
  up from the clock so it goes on across a restart); the app gives every answer to one store and ignores one older
  than the one shown (design.md section 43, "What is shown never goes back in time").
- **Waiting for a new PR.** `seq` moves when a PR appears that was not there before. With `after` and `wait` (60 s at
  most) the request waits until `seq` passes `after`, then answers; with nothing new it answers after `wait` as it is.
  The app keeps one such request open, so a new PR shows without polling.
- **Your own PRs (`mine`).** The same query also searches `is:open is:pr archived:false author:@me`. `waiting` counts
  the unresolved review threads where someone other than you has the last word, and `changes_requested` is the PR's
  review decision. `seq` also moves when `waiting` goes up or changes are newly requested, so the Build board's
  "Reviewers said n" shows up the same way a new PR does (design.md section 21). A thread you skipped (Reviewers said,
  or `flow address`: a `skip` in the address task's notes) is left out of `waiting` until the reviewer writes in it
  again, which gives it a new key (`<thread id>-<last comment id>`); a PR left with nothing waiting and no changes
  requested drops out of `mine`.
- **Signed out.** `{signed_in: false, error: "gh is not signed in to GitHub.", fix: "gh auth login", prs: []}`; gh
  missing gives `fix: "brew install gh && gh auth login"`. Another failure (offline, timed out) keeps
  `signed_in: true` with `error` and no PRs.
- **Single sign-on.** For a PR in an organization whose SAML single sign-on gh's token has not passed, GraphQL answers
  `null` in its place with a `saml_failure` error that names no organization; the rest of the answer still comes. The
  inbox then asks `gh search prs --review-requested=@me` and `--assignee=@me`, which still list such PRs, and adds
  each one it did not have with `sso: {org, url}` and what search knows (repository, number, title, author, url,
  labels, dates; no files, checks, head or glance). Each such organization gets one line, `{org, error: "<org> uses
  single sign-on, so gh sees only the titles of its PRs. Sign in there once; no gh command can do it.", fix: null,
  url}`, where `url` is GitHub's sign-on page for this token (the `X-GitHub-SSO` header of `gh api -i
  orgs/<org>/repos`, else `https://github.com/orgs/<org>/sso`). No gh command authorizes a token for single sign-on
  (`gh auth refresh` does not): the person opens `url` and signs in. When search finds none either, the line says its
  PRs aren't shown. A missing `read:org` scope is the one case with a command, `fix: "gh auth refresh -h github.com
  -s read:org"`.

## The preview

`GET /api/reviews/inbox/<owner>/<name>/<number>`

```
{key, head, repo, number, title, url, body, author, draft, state, updated, additions, deletions,
 files_total, files: [{path, additions, deletions}],                   the first 100
 areas: [{area: "src/billing/" | "(top level)", files, changed}],     two folders deep, most changed first
 checks: [{name, state, url}], checks_state,                          check runs (conclusion or status) and statuses
 reviewers: [{login, team, state: requested | approved | changes_requested | commented | dismissed, at?}],
 conversation,                                                        comments plus review threads
 card}
```

Errors: 400 for a bad key, 401 `signed_out`, 403 `sso` (single sign-on keeps it from gh), 404 `not_found` (gh
cannot read it), 502 `gh_failed`. The app does not ask for the preview or the glance of a PR with `sso`.

## What it changes (the glance)

`GET /api/reviews/inbox/<owner>/<name>/<number>/glance[?head=<sha>]`

```
{state: running | ready | failed, key, head,
 summary: ["2 to 4 plain sentences on what it changes in behaviour"],
 underneath: {database | api | config | permissions | dependencies: {changed, what: ["new table invoices", ...]}},
 truncated,                     the diff was cut at 200 KB
 diff_error,                    GitHub would not give the diff (too large): the files and description only
 verified: "unchecked",         a model's reading: never checked against the code, and the app says so beside it
 error, at}                     failed: why; asked again after a minute
```

- Running answers at once; ask again until ready. Without `head` it reads the PR's head first (the preview's query).
- The diff comes from `gh api -H "Accept: application/vnd.github.v3.diff" repos/<owner>/<name>/pulls/<number>`.
  Nothing is cloned or checked out.
- Flow finds the areas from the paths and lines (`flowinbox.underneath`); `skills/glance-pr` (a cheap read-only
  Claude run, `claude_models` `glance-pr`) writes the sentences and may reword or add to the areas. An area is
  changed when either says so.
- Kept in the work folder's `.inbox/glances/`, one file per PR and head commit. The inbox makes them in the background
  for its newest 10 PRs without one, one at a time; a tile's `underneath` comes from there.

## Not for me

`POST /api/reviews/inbox/<owner>/<name>/<number>/hide` → `{hidden: "owner/name#number"}`. Kept in the work folder's
`.inbox.json` (`{hidden: {key: when}}`) on this machine only. The PR comes back when its `requested_at` is later
than the hide.

## Start review

`POST /api/reviews/inbox/<owner>/<name>/<number>/start {machine?: "auto" | "local" | <host>}`

- `200 {card, key}` when the review card already exists.
- `202 {starting: key}` otherwise, at once. In the background: where it runs (here when no other machine is known;
  "auto" lets `flowmachines.place` pick, here when none has room; another machine runs its own start through `flow
  machine call`), the checkout of owner/name there (cloned into the clones folder when there is none), then
  `start_review`, as `POST /api/reviews` does. Until the card exists the PR carries `starting: true`, or
  `start_error`. A start on a machine whose Flow is being updated waits for the update to end first, and carries
  `start_waits: {machine, to}` meanwhile (GET .../start has it as `waits`).
- Asked again while it starts, naming another machine (Runs on changed while it waits): `202 {starting: key}`, and the
  start goes there instead, at once when that machine has room, else waiting for its update. Once handed over to a
  machine it is not moved: 409 "it is already being made on <machine>". The same machine, or none named: `202`, as is.
- `DELETE /api/reviews/inbox/<owner>/<name>/<number>/start` (Cancel, intent kind `inbox.cancel`) → `{cancelled: true}`
  for a start that waits: taken back before anything is made there, and the PR waits for you again; `{cancelled:
  false}` when nothing is starting; 409 when it is being made there already.
- A PR leaves the app's column once any review card, on any machine, has its URL.
