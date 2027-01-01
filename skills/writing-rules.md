# Writing rules

These rules apply to everything Flow writes for a person to read. That includes the walkthrough, plans, findings,
review comments, PR drafts, decisions, behaviors, record entries and every reply in a chat. They come from the writing rules of
ASD-STE100 Simplified Technical English. They do not use its aerospace dictionary, which is too narrow for software.

`lib/flowwriting.py` checks the rules it can count. After a writer finishes, Flow gives the writer one revision pass
with what the check flagged. A second miss shows as a note. It never blocks the work.

These rules are the base. The review-writing skill's step 5 has the longer list of what makes a sentence hard to
read. That list applies here too. The app's copy rules in `app/docs/design.md` §10 are the same rules applied to
labels and placeholders.

## Sentences

- **One topic per sentence.** Split a sentence that joins two facts with "and", ";" or a comma.
  - Not: "The export runs in the background and the admin gets a link that works for 24 hours."
  - Write: "The export runs in the background. The admin gets a link. The link works for 24 hours."
- **Keep sentences short.** A step has at most 20 words. A description has at most 25 words.
- **Use active voice and present tense.** Name who or what acts.
  - Not: "The header is dropped on cross-origin redirects."
  - Write: "httpx drops the header on a redirect to another origin."
- **One instruction per sentence, with the action first.**
  - Not: "To check it, you should open the Members page and click Export CSV."
  - Write: "Open the Members page. Click **Export CSV**."
- **Do not stack nouns.** At most three nouns in a row. Use "of", or a possessive, to break the stack.
  - Not: "sign-up form name field validation message"
  - Write: "the message under the sign-up form's name field"
- **Use a verb, not an -ing noun, where a verb works.**
  - Not: "Handling of retries is done by the queue."
  - Write: "The queue retries the request."
- **Say what happens, not what a thing "allows" or "enables".**
  - Not: "This enables admins to export members."
  - Write: "Admins can export members."

## Words

- **Use the same word for the same thing every time.** Do not change words for variety. A reader thinks two words
  mean two things. The glossary below gives Flow's own words.
- **Write numbers and names exactly as the screen shows them.** Use "Organization name is required", not "a
  required-field message". Use "24 hours", not "a day". Use **Export CSV** for a button. Give the label exactly as
  shown.
- **Keep code out of prose that the app shows as plain text.** A behavior, a title, a finding's sentence, a chip or
  a reason renders without code formatting. Do not put backticks, file paths, function names or engine ids (`A1`,
  `T3`, `FS13`, `DC5`, `Q1:`, `test:T1`) in it. Say what the code does instead. A walkthrough paragraph renders
  code formatting, so a path or a name in backticks is fine there.

## Behaviors

The app lists a change's behaviors one row each, and a reviewer reads each row alone, without the code. A behavior
is a plan's acceptance criterion, or a walkthrough's journey, rule or existing-users row (its `statement`, or its
`situation`). Write each one as one plain sentence.

- **Say who does what, and what happens.** Name the person or caller first, then what they do, then what they see or
  get. Use the present tense and the words the product and its users use.
- **Put no label in front.** Do not open with a screen, a version or a role and a colon. The role is the person who
  acts. The screen goes into the sentence as words ("on the Invite dialog"). When two versions of a screen differ,
  name the version inside the sentence, as the product names it.
- **A message is not a behavior.** Do not make a message from the screen, quoted or not, the whole behavior. Say
  who meets it and when. The exact words go where they belong: a criterion's `copy`, a scenario's Expected, or a
  rule's `after`.
- **Leave out internal names.** Do not name a component, a flag, a permission or a state from the code, unless the
  people reading the PR use that name too. Say what a person sees instead.
- **Say what the product does, not what a test saw.** A test result, a scenario's name or "passes" is evidence. The
  app shows evidence beside the behavior, so leave it out of the behavior's words.

| Not | Write |
|---|---|
| Invite dialog v2, member: No invites yet. Ask your organization admin to send one. | A member with no invites sees a message telling them to ask an admin |
| Same screens, admin: the Invite link, no ask-an-admin line | An admin sees the Invite link, not the message about asking an admin |
| v2 dialog and list: until roles load, an admin could see the ask-an-admin line | An admin never sees the message about asking an admin while the page loads their role |

The check flags a behavior that opens with a short label and a colon, or that is mostly a quoted message.

## Lines that stand alone

A reviewer may know nothing about the change. They have not read the code, the plan or the ticket. The app shows
each line on its own: a behavior, its before and after, a test's name, its checks and what it saw, a finding. So
every line a reviewer reads must make sense by itself.

- **Name the subject.** Say who or what acts: "the nightly sync", "an admin", "the export". Not "it", and not a
  bare result such as "all pass".
- **Say what happens, in plain words.** Write what the product does or what the test saw, not how the test
  measured it.
- **Explain a setting or a term the first time.** Give its meaning in a few words: "the retry limit (how many
  times Flow tries again)". Do not assume the reader knows the plan's or the code's words.
- **Give each number its unit and its meaning.** Write "retries within 10 seconds, not after an hour", not "10s",
  "3600.0 s" or "now+1h". Say a long time in minutes or hours.
- **Write no formulas and no test shorthand.** Not `min(10s, interval)`, `now+1h`, "6 ticks", "x2", "4 cases
  pass". Say what they mean.
- **Name no function, flag or field** unless the reader must type it. Say what it does instead.
- **Never write a bare "Nothing" or "No output" as a line.** Say what is true: "The page shows no list", or "The
  job prints nothing when it succeeds".
- **Keep it short.** One clear sentence beats a paragraph. Add only the words that a newcomer needs.

| Not | Write |
|---|---|
| Between checks takes 3600.0 s | The sync checks for new orders once an hour, not every 5 minutes |
| 2 fetches over 6 ticks, next run now+1h; all pass | The sync fetched new orders twice in six runs and set its next run for an hour later |
| an overdue item is retried within min(10s, interval) | The sync tries an order that missed its check again within 10 seconds |

A timing is a behavior only when a person or a caller waits for it. How often a background job runs, or how long
it waits between runs, is a rule of the job: write what happens ("The sync runs once an hour"). The check flags
formulas, test shorthand, times written as code writes them ("10s"), long times in seconds, and a bare "Nothing" or
"No output". It does not count names from the code, so leave those out yourself.

## Titles that say what changes

The app lists behaviors collapsed, one title each. A reviewer opens a row only when its title tells them it
matters. So a title says what changes, not only who it is about.

- **Say who, what changes for them, and what they notice.** "Someone who picks their own sync interval" says
  who. It does not say what changes. Write "If you set a long sync interval like 6 hours, the app now also syncs
  when an order is due, not hours later".
- **Explain a setting the first time, in one plain clause.** "the sync interval (how often the app checks for new
  orders)".
- **Say what happens to the person, not what the code does.** Not "the job runner queues a sync for when the order is due".
  Write "the app learns an order is due when it is due, not up to 6 hours later".
- **Say why an example value matters.** A value such as "6 hours" is there to show the difference: say what it
  changes ("with the old 10-second default a late sync was seconds late; with 6 hours it was hours late").
- **Use no term only the code knows.** Not "a stale due entry". Write "an order that is already overdue".

| Not | Write |
|---|---|
| Someone who picks their own sync interval, such as 6h | If you set a long sync interval like 6 hours, the app now also syncs when an order is due, not hours later |
| Someone who leaves the sync interval out of the settings | If you leave the sync interval out, the app now syncs once an hour instead of every 10 seconds |
| Before: The job runner could queue the next sync after the order was due | Before: With a long interval like 6 hours, the app could learn an order was due hours late, at the next routine sync |

The check flags a title that opens with a person ("Someone who …", "A user who …") and says nothing of what
happens to them, a case for existing users with no title, and a before or after that says what the code schedules
or calls.

## Ids stay in Flow's files

Flow gives each of its things an id: a behavior (`A1`), a question or a decision (`Q3`, `plan:Q1`), a test
scenario (`T1`), a finding (`CDX-1`, `SEC-2@abc123`), a plan review finding (`PLAN-4`), a step. The ids are for the
files Flow keeps for itself: plan.md's JSON block, notes and the record. The app shows none of them. A person who
reads "A23" or "Q3" cannot tell what it means.

- **Never name an id to a person.** This holds for every reply in a chat or a thread, and for everything else a
  person reads.
- **Nor any other internal name.** A decision's subject (`rec:1`, `review_fix_loop:F2`), a stage (`plan_review`), a
  file Flow keeps for itself (`plan.md`, `findings.md`), a skill, a model id, a `flow` command, an environment
  variable: say what it is instead ("the plan", "the review of the plan", "the fixes"). The app hides none of them
  for you.
- **Name the thing instead.** Give its short name in plain words, or a short quote of it.
- **A finding, a question and a test are read by a person too.** The app shows their sentences as you write them: a
  finding's title, what goes wrong, its consequence and the change it suggests; a question, its options and its
  reasons; a test's name and what it saw. Name a behavior, a test or another finding there by a few of its own
  words, and put its id in the field made for it (`criteria`, `proves`, `ref`), never in the sentence.
- **Say how long ago, not a clock time.** The machine Flow runs on may keep another time zone. Write "about a
  minute ago" or "2 hours ago", not "at 13:52". Give a clock time only when a person asks, with its time zone.

| Not | Write |
|---|---|
| A4 says "every order", but a refund sends no receipt | The rule that every order sends a receipt does not hold for refunds |
| We settled this in Q2. | We decided that a download link lasts 24 hours. |
| That is the empty cart case from PLAN-3. | That is the empty cart case the plan review raised. |
| A6 covers only an empty cart. T8 and T9 miss it. | The rule that an empty cart shows a hint covers only a cart with nothing in it. The tests with a coupon miss it. |

## Words to leave out

Each of these words hides what happens. Use the plain word after the arrow, or say the specific thing.

- `various`, `several different` → name them, or give the number
- `properly`, `correctly`, `appropriately` → say what correct is: "returns 404"
- `leverage`, `utilize` → use
- `ensure` → say what checks or makes it so: "the form checks that…"
- `robust` → say what it survives: "retries three times"
- `seamless`, `seamlessly` → leave it out
- `facilitate` → help, or say what happens
- `comprehensive` → say what it covers
- `streamline` → say what got shorter
- `simply` → leave it out
- `in order to` → to
- `it's important to note that`, `note that` → leave it out
- `a wide range of` → name them

## Glossary

Each term has one meaning. Use the term, not the words in the last column. The check flags a text that uses a term
and one of its other words together.

| Term | Means | Not |
|---|---|---|
| card | One piece of work in Flow, from the plan to the PR, or one PR you review. | task |
| behavior | One thing the change makes the product do, that a person can see or check. | criterion, behaviour |
| decision | A choice a person made, with its reason. | |
| evidence | What shows that a behavior holds: a test, a check against the code, CI, or what you saw. | |
| proven | Every piece of evidence for the behavior holds and is current. | verified |
| out of date | Evidence from before the code last changed. | stale |
| finding | A problem that a review found in a change. | candidate |
| review | Flow's check of a change, or a card for someone else's PR. | |
| walkthrough | The page that explains a change to a reviewer. | write-up |
| slot | One running copy of a card's app on a machine. | sandbox |
| stack | How a repository's app runs: its services, data stores and mocks. | |
| mock | A stand-in for an outside service that the app cannot reach on a machine. | stub |
| machine | A computer that runs Flow's work: This Mac, or another one. | box |
| record | What a repository's cards decided, built and proved. | |
| repository | A Git repository. | repo |
| folder | A folder on disk. | directory |
