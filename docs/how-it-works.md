# How Flow works

One change in [Flow](../README.md), from the idea to the merge. Say people leave your customers' teams, and their admins
have no way to remove them.

## 1. Bring an idea

Press **New change**, pick the repository and write what you would tell a colleague: "Let admins remove a member." A
Linear ticket works too. If the idea is still loose, start a **New chat** and talk it through against your code first.
**Build this** turns the chat into a change.

Flow reads your code to see what the idea touches. Here, members own scheduled reports that other people get by email.
So Flow asks what should happen to those reports, recommends an answer, and says what each choice would mean.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-decide-dark.png">
  <img src="../app/docs/ux/readme-decide-light.png" alt="The change while it is being planned. On Decisions, Flow asks: what happens to the scheduled reports a removed member owns? It recommends moving them to the admin, and says what each answer means: everyone keeps getting the reports, the emails stop for everyone, or the admin picks a new owner for each.">
</picture></p>

## 2. Shape the behavior

Your answers become part of the plan. It says what will be true once the change is built, in sentences about your
software. Flow reviews the plan against your code before you approve it: what it would break, who else relies on what it
touches, and the cases nobody has mentioned.

Ask about any line, change what you like, then press **Approve plan**.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-plan-dark.png">
  <img src="../app/docs/ux/readme-plan-light.png" alt="The plan for the change, waiting to be approved. Under What will be true it lists seven behaviors, such as: reports they owned move to the admin who removes them, and keep going out on schedule.">
</picture></p>

## 3. Agents build it

Agents write the code in a separate copy of the repository, review it, and fix what the reviews find. The reviews look
for what a screen can't show you, such as security, failures, and effects on the rest of the system. Then Flow starts
your software and tests the change there.

Follow along in **Chat**, or get on with something else. When there is something for you to decide or do, the change
says **Needs you** and you get a notification.

## 4. See how it behaves

You get one page about the change: what was true before, what is true now, and the evidence from your software running,
in pictures, recordings and results. Monday's report still went out. The person removed was signed out. When something
was never seen running, the page says so, and **Prove it** has Flow test it.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-change-dark.png">
  <img src="../app/docs/ux/readme-change-light.png" alt="A finished change in Flow, Let admins remove a member. Under The change, three lines say what was true before and what is true now, such as: the member's reports move to the admin and keep going out on schedule. Below are frames from the test's recording and a picture of each behavior seen working.">
</picture></p>

Press **Replay** and a test plays again in front of you, with clicks in a browser or commands in a terminal. **Pause and
take over** hands it to you right there, with everything set up.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-replay-dark.png">
  <img src="../app/docs/ux/readme-replay-light.png" alt="A browser test playing again. Its five steps are listed on the left, with the third, Read what will happen, under way. The page beside them asks: remove Kim Example? It says Kim owns 3 scheduled reports, which move to you and keep going out on time. A button says Pause and take over.">
</picture></p>

A command-line tool works the same way:

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-terminal-dark.png">
  <img src="../app/docs/ux/readme-terminal-light.png" alt="A command-line test playing again, on another change. Its three steps are listed on the left, each with its command; the terminal beside them shows orders printed as JSON. A button says Pause and take over.">
</picture></p>

**Try it** starts your software with the change in it, so you can explore it for yourself.

## 5. Change direction

Seeing a change work often shows you what you really want. Perhaps the admin should choose who takes over each report.
Say so in **Chat** or press **Change what’s built**. Flow records the decision, changes the code and checks it again.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-direction-dark.png">
  <img src="../app/docs/ux/readme-direction-light.png" alt="The same change, built and tested. Under Change what’s built someone has written: let the admin choose who takes over each report. A line below says Flow records it as a decision, makes the code follow it, and brings the plan in line. The button says Record and make it.">
</picture></p>

Your decisions stay with the repository. Flow brings related ones into the next plan, and tells you when a new decision
conflicts with an earlier one. You will find them under **Decisions**.

## 6. Merge it

Press **Open the pull request**. Flow runs its last checks, writes the description and opens it on GitHub. When
reviewers comment, Flow checks each comment against the code and suggests what to do. You choose: **Fix it**, **Push
back**, **Answer** or **Skip**. Once GitHub allows it, press **Merge**.

The code is under **Changes** the whole way through, whenever you want to read it.

## Understand someone else's pull request

Pull requests waiting for your review appear on the **Review** board by themselves. Press **Start review** and Flow
reads the change, tests it in the running software and shows you how it behaves. Each problem it finds says what goes
wrong, who it hits and why. Choose **Comment on it**, **Drop it** or **Ask**. Flow drafts the comments; you edit them
and post the ones you want.

When the author pushes again, Flow reads what is new and says which of your comments were addressed.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-review-dark.png">
  <img src="../app/docs/ux/readme-review-light.png" alt="A review of a pull request called Search your orders. The first finding, marked High, says a search without a shop id reads every shop's orders, who it hits and why, with buttons to comment on it, drop it or ask.">
</picture></p>

## What the reviews look for

Before you see a change, agents review its code from several sides, each looking for one kind of problem: bugs, security,
what it can break elsewhere, what happens when things fail or grow, and whether there was a simpler way. With two AI
tools, a second one looks for bugs on its own.

Flow then checks every finding against the code. What doesn't hold up is dropped, repeats are folded into one, and clear
problems are fixed. You are asked only when a fix is a decision: it would change what your software does, or go against
something you chose.

Choose how much runs in **Settings**, from quick to thorough. You can add reviews of your own, in your own words.

## Use another machine

Changes can run on a Linux server or another Mac, and keep going while your laptop sleeps. Under **Machines**, press
**Add a machine** and give its name or address. Flow checks what it has, installs what is missing and takes you through
each sign-in. Everything stays on the same boards.

Flow reaches the machine over SSH. Debian, Ubuntu, Fedora, Red Hat and Amazon Linux work, on Intel, AMD or ARM. If your
software runs there too, give it 16 GB of memory.
