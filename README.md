# Flow

### Decide how your software behaves. See that it does.

Flow is a behavior development environment: you work on what your software does, and agents take care of the code.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-change-dark.png">
  <img src="app/docs/ux/readme-change-light.png" alt="A finished change in Flow, Let admins remove a member. Under The change, three lines say what was true before and what is true now, such as: the member's reports move to the admin and keep going out on schedule. Below are frames from the test's recording and a picture of each behavior seen working.">
</picture></p>

More and more of engineering is verification: opening the app, running the CLI, trying the cases that matter, and
making sure it all does what you intended. Flow is built to make that easy.

Bring it an idea, and it works out what that means for the system you already have: what it affects, what could break,
and what there is to decide. You shape the behavior you want, and agents build it. Then Flow runs your software, tries
it out and shows you what happened, before and after. Replay a test, take over where it is, or try it yourself, in a
browser or a terminal. If you want something different, change it there and then.

Your decisions carry forward, so each change builds on the ones before it. Your software keeps growing, and you keep
understanding it.

Flow is a free, open source desktop app for macOS and Linux. It works with Claude Code, Codex and Gemini CLI.

**[Download Flow](https://github.com/sheensantoscapadngan/flow-client/releases/latest)**, or read on for
[how it works](#how-it-works), [what else you can do](#what-else-you-can-do) and [how to get started](#get-started).

## How it works

Say people leave your customers' teams, and their admins have no way to remove them. Here is that change in Flow, from
the idea to the merge.

### 1. Bring an idea

Press **New change**, pick the repository and write what you would tell a colleague: "Let admins remove a member." A
Linear ticket works too. If the idea is still loose, start a **New chat** and talk it through against your code first.
**Build this** turns the chat into a change.

Flow reads your code to see what the idea touches. Here, members own scheduled reports that other people get by email.
So Flow asks what should happen to those reports, recommends an answer, and says what each choice would mean.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-decide-dark.png">
  <img src="app/docs/ux/readme-decide-light.png" alt="The change while it is being planned. On Decisions, Flow asks: what happens to the scheduled reports a removed member owns? It recommends moving them to the admin, and says what each answer means: everyone keeps getting the reports, the emails stop for everyone, or the admin picks a new owner for each.">
</picture></p>

### 2. Shape the behavior

Your answers become part of the plan. It says what will be true once the change is built, in sentences about your
software. Flow reviews the plan against your code before you approve it: what it would break, who else relies on what it
touches, and the cases nobody has mentioned.

Ask about any line, change what you like, then press **Approve plan**.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-plan-dark.png">
  <img src="app/docs/ux/readme-plan-light.png" alt="The plan for the change, waiting to be approved. Under What will be true it lists seven behaviors, such as: reports they owned move to the admin who removes them, and keep going out on schedule.">
</picture></p>

### 3. Agents build it

Agents write the code in a separate copy of the repository, review it, and fix what the reviews find. The reviews look
for what a screen can't show you, such as security, failures, and effects on the rest of the system. Then Flow starts
your software and tests the change there.

Follow along in **Chat**, or get on with something else. When there is something for you to decide or do, the change
says **Needs you** and you get a notification.

### 4. See how it behaves

The page at the top of this README is what you get: what was true before, what is true now, and the evidence from your
software running, in pictures, recordings and results. Monday's report still went out. The person removed was signed
out. When something was never seen running, the page says so, and **Prove it** has Flow test it.

Press **Replay** and a test plays again in front of you, with clicks in a browser or commands in a terminal. **Pause and
take over** hands it to you right there, with everything set up.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-replay-dark.png">
  <img src="app/docs/ux/readme-replay-light.png" alt="A browser test playing again. Its five steps are listed on the left, with the third, Read what will happen, under way. The page beside them asks: remove Kim Example? It says Kim owns 3 scheduled reports, which move to you and keep going out on time. A button says Pause and take over.">
</picture></p>

A command-line tool works the same way:

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-terminal-dark.png">
  <img src="app/docs/ux/readme-terminal-light.png" alt="A command-line test playing again, on another change. Its three steps are listed on the left, each with its command; the terminal beside them shows orders printed as JSON. A button says Pause and take over.">
</picture></p>

**Try it** starts your software with the change in it, so you can explore it for yourself.

### 5. Change direction

Seeing a change work often shows you what you really want. Perhaps the admin should choose who takes over each report.
Say so in **Chat** or press **Change what’s built**. Flow records the decision, changes the code and checks it again.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-direction-dark.png">
  <img src="app/docs/ux/readme-direction-light.png" alt="The same change, built and tested. Under Change what’s built someone has written: let the admin choose who takes over each report. A line below says Flow records it as a decision, makes the code follow it, and brings the plan in line. The button says Record and make it.">
</picture></p>

Your decisions stay with the repository. Flow brings related ones into the next plan, and tells you when a new decision
conflicts with an earlier one. You will find them under **Decisions**.

### 6. Merge it

Press **Open the pull request**. Flow runs its last checks, writes the description and opens it on GitHub. When
reviewers comment, Flow checks each comment against the code and suggests what to do. You choose: **Fix it**, **Push
back**, **Answer** or **Skip**. Once GitHub allows it, press **Merge**.

The code is under **Changes** the whole way through, whenever you want to read it.

## What else you can do

### Understand someone else's pull request

Pull requests waiting for your review appear on the **Review** board by themselves. Press **Start review** and Flow
reads the change, tests it in the running software and shows you how it behaves. Each problem it finds says what goes
wrong, who it hits and why. Choose **Comment on it**, **Drop it** or **Ask**. Flow drafts the comments; you edit them
and post the ones you want.

When the author pushes again, Flow reads what is new and says which of your comments were addressed.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-review-dark.png">
  <img src="app/docs/ux/readme-review-light.png" alt="A review of a pull request called Search your orders. The first finding, marked High, says a search without a shop id reads every shop's orders, who it hits and why, with buttons to comment on it, drop it or ask.">
</picture></p>

### Work on several changes at once

Each change has its own copy of the code, so they never get in each other's way. The **Build** board shows where each
one is: Planning, Building, Discussion or In review.

### Use another machine

Add a Linux server or another Mac under **Machines** and let changes run there. They keep going while your laptop
sleeps, and everything stays on the same boards.

## Get started

1. [Download Flow](https://github.com/sheensantoscapadngan/flow-client/releases/latest) for your computer:

   | Your computer | The file to download |
   |---|---|
   | Mac with Apple silicon (M1 or later) | `Flow-…-arm64.dmg` |
   | Mac with an Intel processor | `Flow-…-x64.dmg` |
   | Debian or Ubuntu | `Flow-…-amd64.deb`, or `-arm64.deb` for ARM |
   | Fedora or Red Hat | `Flow-…-x86_64.rpm`, or `-aarch64.rpm` for ARM |
   | Any other Linux | `Flow-…-x86_64.AppImage`, or `-arm64.AppImage` for ARM |

2. Open it. The first screen installs what is missing and takes you through each sign-in.
3. Press **New change**, pick one of your repositories and ask for something small.

You need a GitHub account and at least one of the AI tools Flow works with, with its subscription: Claude Code, Codex or
Gemini CLI. With two, one checks the other's work. To run your app, Flow uses containers; if you have nothing for that
yet, the first screen installs it (OrbStack on a Mac, Docker on Linux).

On a Mac, and with the AppImage, Flow updates itself: it downloads a new version quietly and waits for you to press
**Restart**. With a `.deb` or `.rpm`, install the new file over the old one.

## What Flow never does without you

- Open or merge a pull request.
- Post a comment or a reply. It never approves a pull request or asks for changes in your name.
- Put your work on GitHub before you open its pull request.
- Run the code of someone from outside the repository. Until you allow it, Flow only reads it.
- Delete work that isn't on GitHub yet.

Flow collects no usage data. The AI tools you chose read your code, as they do when you use them yourself.

## More

- [Flow in a terminal](docs/command-line.md): everything above as commands
- [How Flow reviews and tests a change](docs/how-reviews-work.md)
- [Telling Flow how your app runs](STACK.md), when it can't work that out by itself
- [Settings](REFERENCE.md)
- [Other machines](docs/machines.md)
- [Building Flow from source](app/README.md) and [working on Flow](docs/developing.md)
- [The design](app/docs/design.md), and why it is that way

Flow is free and open source, under the [MIT license](LICENSE).
