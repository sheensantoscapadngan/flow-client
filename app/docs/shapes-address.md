# The comments on your pull request: what is saved, and how it is read

Reviewers said (design.md section 21) lists the unresolved review threads on the card's own PR that wait on the
person. Reading them from GitHub takes seconds (a paginated GraphQL query, screenshots, the collaborator check), so
the engine keeps what its last read found, the app is answered from that at once, and GitHub is asked again in the
background (design.md section 42). The engine side is `bin/flow` (`address_save_threads`, `address_saved`,
`address_app`) and `lib/flowapi.py` (`Api.address`, `address_folder`, `address_saved`, `address_net_later`); the app
side is `src/shared/address.ts` (`toAddress`) and `src/renderer/src/resources.ts` (`address`). Tests:
`tests/address_cache_test.py`, `tests/run.py` address_app_test, `app/tests/e2e/steady.spec.mts`.

## threads.json

In the card's address task folder (`<work>/address-<branch>/threads.json`), written whole (a temporary file, then
renamed) by every read of GitHub (`address_fetch`: `flow address`, `--threads`):

```
{pr: {number, url, owner, repo, ...as open_pr found it: the card's own PR},
 prs: [every PR on the card, its own first (card_prs): {name, primary, error, number, url, owner, repo}],
 threads: [the threads waiting on the person, after pending_threads and download_images, as address_fetch has them;
           a linked repository's carry `repo`, its name],
 fetched_at: seconds since the epoch, when GitHub was read}
```

Nothing else writes it. A file that is missing or does not parse counts as nothing saved. One written before `prs`
(a card with one PR) reads as `prs: [the card's own PR]`, its threads the card's own (`address_saved`). A linked PR
whose read failed has `error` (plain words), and its threads are those its last read found.

## `flow address --threads --saved` (and with `--prepare`, `--decide`, `--redraft`, `--push-back`, `--undo`)

The app's read without GitHub: the PR and threads come from threads.json, and nothing of a read is written again
(no `comments.md`, no state save), so it never races a read of GitHub in the background and never asks GitHub.
What is local still runs: the proposals kept while their code stands and the findings the threads restate
(`address_refresh`), the decisions, and what a push would take (`git status`, `git rev-list`). With nothing saved,
there are no threads and `fetched_at` is null. A key given to `--decide`, `--redraft`, `--push-back` or `--undo` is checked against
the saved threads.

The JSON view (`address_view`, as without `--saved`) also carries:

- `prs`: the PRs on the card as threads.json has them ({name, primary, url, error}); each thread's `repo` is null
  for the card's own PR and the linked repository's name for the others, and `push.files` names a linked
  repository's files `<repo>:<path>`;
- `fetched_at`: when the threads were read from GitHub (seconds), null when never;
- `folder`: the address task's folder name, which the service keeps to find threads.json.

## GET /api/tasks/<card>/address

| Query | What it does | GitHub |
|---|---|---|
| (none) | The saved view (`--saved`), built again only when the address task or the worktree changed (`address_stamp`: the notes, replies, round, threads.json, state, the briefs' folders, the locks and whether their holders run, the worktree's `tree_stamp`) or after `ADDRESS_LOCAL_MAX_AGE` (30 s). When the saved threads are `ADDRESS_NET_EVERY` (60 s) old, one background read of GitHub starts for the card (`flow address --threads`); the next read shows what it found. Threads with no proposal yet start `--prepare --saved` in the background. | In the background, at most once a minute per card |
| `?fresh=1` | Reads GitHub now, then answers. The app asks this after its own Post. | Now |
| `?cached=1` | The saved view and nothing more: no background read, nothing prepared. | Never |

The first read of a card with nothing saved reads GitHub now. After a restart the service finds the card's address
task on disk (`address-<card>` or `address-<branch>`, when its state names the same worktree), so it answers from
the saved threads at once.

Every answer, and the answers of `POST .../address/threads/<key>`, `.../redraft` and `.../undo` (which run on the saved
threads with `--saved` when there are any, so Accept and Skip cost no GitHub call), carries:

- `refreshing`: a background read of GitHub runs for the card now;
- `refresh_error`: the last background read failed, in plain words ("Flow couldn't check GitHub for new comments just
  now."), or null. Cleared by the next read that works. The threads stay as of `fetched_at`.

## In the app

`toAddress` maps them to `fetchedAt` (ms), `refreshing` and `refreshError`, and `prs` and each thread's `repo` as they
are. The section's quiet freshness line
(`ui/feedback.tsx` `Freshness`) says "Updated just now" for a few seconds after a background read changed the list,
and "Couldn't check for new comments just now · as of 2m ago" while reads fail (two in a row, or `refreshError`).
The threads stay listed; nothing is red.
