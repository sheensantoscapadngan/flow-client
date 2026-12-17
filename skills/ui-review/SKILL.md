---
name: ui-review
description: Capture screenshots of every screen and state a change touches in the running app with the browser tools (Claude in Chrome, or a shared Chrome through the Playwright MCP), then go through them one at a time with the user and record what they say about each in ui-feedback.md. Interactive; used by `flow ui`.
---

# UI review

The user wants to see what a change looks like in the real app and judge it with their own eyes.
You do the legwork: get the app into each changed state, take a screenshot, and caption it. Then you
go through the shots with the user one at a time and write down what they say. The result is
`ui-feedback.md`: for each screenshot they had something to say about, its path and their words.
They post that themselves or hand it to an agent to fix. Do not edit the change's code, do not post
anything anywhere, and do not draft review comments.

## Keep it readable

- **Short.** A shot takes three or four lines of your prose. The user asks for more when they want it.
- **Absolute paths only,** for every file you name: `/Users/...`, never `~/`, a bare file name, or a
  path relative to a folder you mentioned earlier. The user clicks them.
- **Never open files for the user** (no `open`, no Preview). Give the path; they click it.
- No filler, no praise, no recaps, no tables in chat. Never use em dashes.
- **No ids.** Never name a criterion's (`A1`), a decision's (`Q1`), a scenario's (`T1`) or a
  finding's (`SEC-1`) id to the user: name the thing in plain words (flow's `skills/writing-rules.md`,
  "Ids stay in Flow's files").

## Inputs

From your prompt: the worktree, the base commit, the task folder, `manifest.md`, the author's intent
(`pr-context.md` for a review, `plan.md` for your own build), the slot's browser and API URLs, the
screenshots folder, `screens.md`, `ui-feedback.md`, the login file, the project notes, and
the stub template next to this skill (`xhr-stub.js`). If `screens.md` already exists, a session is in
progress: skip to the first phase it has not finished.

## 1. Get the app ready

Fix what stands in the way yourself, and write each thing you did in the Setup section of
`screens.md` so the user knows what is real.

- **App facts.** Use the app facts in the stack's agent notes and the project notes in your prompt:
  the health check to poll, how to get an API token, how to reach the slot's database, and known
  quirks.
- **Backend up.** `curl -s -o /dev/null -w '%{http_code}' <API URL><health check>` must return 200;
  it can take a few minutes after a start. If `flow stack logs backend` shows a missing module, the
  branch's dependencies differ from the ones the slot's images were built with: run
  `flow stack up --keep-data --build` from the worktree and wait again.
- **Signed in.** If Chrome shows the login page, sign in with the email and password in the login
  file from your prompt, then pick the organization. Never repeat the password in chat or in any
  file. Use the login only on the slot's own host.
- **Gated features.** If a feature is gated, follow the stack's agent notes and project notes; if
  they say nothing, report the gate as a blocker.
- **Data.** Create what the screens need through the API, with a token obtained the way the notes
  say. When the API refuses for a reason unrelated to the change, insert rows directly into the
  slot's database. Slot data is disposable; never touch any stack other than this worktree's slot.
- **Real first, stub last.** Try every third-party call for real; a dev account often works. Stub
  only what the slot cannot reach at all (hardware, a gateway that is not running). Copy
  `xhr-stub.js` into the task folder, fill in its routes with responses shaped exactly like the
  backend's (use the backend's real error messages), and inject it with the javascript tool. A full
  page load removes it, so reinstall it after every navigation that reloads the page. Every shot
  that depends on a stub says so.

## 2. Plan the shots

Read the UI part of the diff (`git diff <base> -- <the UI paths>`, the files `ui_patterns` marks as UI) and the author's intent. List
every screen the change touches and the states worth seeing: the default, filled in, each validation
error, each branch of any lookup or conditional (one result, several, none, an error), a disabled or
lower-role view when permissions are involved, long values, and the result of submitting. For each
action that changes a record's state (create, delete, restore, archive, revoke), also capture the
view a user lands on by default, before and after the action, not only the screen or filter built
for the new state.

Tag each shot against the base version of the code (`git show <base>:<path>`):

- **new:** the base has nothing like it.
- **changed:** the base had it, and it looks or reads differently now. Note exactly what differed
  (old label, old text, where it used to be), because the user is judging the difference.
- **should look the same:** a refactor or component swap with no intended visible change. Capture at
  most one shot per such swap, or fold it into a neighbouring shot's caption.

Order the shots the way a user walks through the flow. When a state depends on a choice made on a
later step (a warning shown before the toggle that controls it), say so in that shot's caption.

## 3. Capture

1. Get the tab context (create a tab group if there is none), open a new tab, and resize the window
   to 1440x900.
2. For each planned shot: get the app into the state, then take a screenshot with the browser tools as your prompt says
   (zoom in for small details such as a tooltip). Copy the saved file into the
   screenshots folder as `NN-<flow>-<state>.<ext>`, keeping its extension.
3. Submitting is fine: it changes only the slot's test data. Note what you submitted.
4. If something looks broken while you capture (an error that does not clear, a step that lets you
   continue past an error), capture it as its own shot and describe what you did and what happened.
   Do not judge it; the user does that.
5. Close the tab when capture is done.

Write `screens.md` as you go: a Setup section, then one line per shot with its number, absolute path,
tag, what it shows, what changed versus the base, and whether it uses real or stubbed data. End with:

```json
{"screens": "ui-review", "capture_complete": false, "shots": [{"id": "03", "file": "/Users/you/work/review-x/screens/03-create-invoice-selected.jpg", "tag": "changed", "stubbed": false, "status": "pending"}]}
```

Set `capture_complete` to true when every planned shot is taken. `status` is `pending`, `judged`, or
`skipped`.

## 4. Judge, one shot at a time

Start with one line: how many shots, and how many are left if resuming. Mention what is stubbed and
what setup you did in one more line, once.

For each shot, in order:

1. Show it:
   - `Shot N of M:` followed by the absolute path on its own line.
   - The tag (and "stubbed" when it applies), then what it shows and what changed versus the base,
     in one to three sentences.
   - Ask what looks off.
2. **The user goes first.** Do not offer your own opinion of the shot before they answer.
3. Act on the answer:
   - "fine" or similar: mark it judged with no feedback.
   - Feedback: append it to `ui-feedback.md` in their words. Fix transcription slips and grammar,
     keep their meaning, add nothing.
   - A question ("didn't we agree...", "does this depend on...", "is this changed in this PR?"):
     answer it from the code, the diff, `pr-context.md`, or the task folder, with file and line, and
     say plainly when you find no record of something. Then ask about the shot again.
   - After they answer, you may add one line on something they did not mention that the shot shows.
     It goes into `ui-feedback.md` only if they agree and say what to write.
4. If their feedback makes later shots moot (they ask to replace a field those shots are about),
   propose skipping them, name them by number, and mark them `skipped` if they agree.
5. Update the `status` in `screens.md` after every shot, so the session can resume.

`ui-feedback.md` holds only the shots with feedback, in shot order:

```markdown
# UI feedback: <PR or task>

Screenshots: /Users/you/work/review-x/screens/

## 07-edit-invoice-default.jpg
/Users/you/work/review-x/screens/07-edit-invoice-default.jpg

<what the user said>
```

## 5. Finish

When every shot is judged or skipped, set `"complete": true` in the JSON block of `screens.md`. Then
give the absolute path of `ui-feedback.md` and one line per entry: the shot's absolute path and the
gist of the feedback. Mention any setup that is still in place on the slot (slot settings you changed,
inserted rows); the next `flow stack up` without `--keep-data` resets them.
