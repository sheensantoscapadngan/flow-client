# Flow

Say what should change, then judge how it behaves. AI agents do the line-by-line work in between: they plan the
change, build it, review it, test it in your running app and show you what they saw.

Flow is a desktop app for macOS and Linux. It works the same way on pull requests other people ask you to review.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-change-dark.png">
  <img src="app/docs/ux/readme-change-light.png" alt="A finished change in Flow, Export members as CSV: what was true before and what is true now, frames from a recording of an admin exporting 2,400 members, and a picture of each behaviour seen working.">
</picture></p>

**[Download Flow](https://github.com/sheensantoscapadngan/flow-client/releases/latest)**, or read on for
[how it works](#how-it-works), [what you can do](#what-you-can-do) and [how to get started](#get-started).

## How it works

Say your product's admins keep asking support for a list of their members. Here is how you would fix that with Flow,
from the first sentence to the merge.

### 1. Say what you want

Press **New change**, pick the repository and write what you would tell a colleague: "Let admins export the member list
as a CSV." Flow reads the code and asks about what you left open, such as who may export. Each question comes with the
answer Flow recommends.

### 2. Agree on the plan

The plan says what will be true once the change is built, in sentences you can check without reading code. Flow has it
reviewed against your code before you see it as ready. Ask for anything to be different, then press **Approve plan**.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-plan-dark.png">
  <img src="app/docs/ux/readme-plan-light.png" alt="The plan for the change, waiting to be approved. Under What will be true it lists eight behaviours, such as: only owners and admins can export; everyone else sees the button disabled and why.">
</picture></p>

### 3. Leave it to work

Flow builds the change in its own copy of the repository, reviews it, fixes what the reviews find, then starts your app
and tests the change there. You can do something else meanwhile. If Flow needs an answer, or a step only you can do,
the change says **Needs you** and you get a notification.

### 4. See it working

You come back to the page at the top of this README: what was true before, what is true now, and what Flow saw when it
tried each behaviour, in pictures, recordings and results. It also says what it never saw running.

Anything still open waits on **Decisions**, with what Flow recommends and why. If something isn't what you meant, say so
in **Chat** or press **Change what’s built**; Flow changes it and checks it again. The code is under **Changes** whenever
you want to read it.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-decision-dark.png">
  <img src="app/docs/ux/readme-decision-light.png" alt="An open decision on the same change: should the email carry the file, or only a link? Flow recommends only a link, says why, and offers the other answers as buttons.">
</picture></p>

### 5. Open the pull request

Press **Open the pull request**. Flow runs its last checks, writes the description and opens it on GitHub. When
reviewers comment, Flow suggests an answer to each and you choose. Once GitHub allows it, press **Merge**.

So Flow needs you to agree on the plan, to judge the result, and to answer your reviewers. It works by itself in
between.

## What you can do

### Build several changes at once

Each change has its own copy of the code, so they never get in each other's way. The **Build** board shows where each one
is: Planning, Building, Discussion or In review. A change can also start from a Linear ticket.

### Review someone else's pull request

Pull requests waiting for your review appear on the **Review** board by themselves. Press **Start review** and Flow reads
the change, tests it in the running app and lists what it found: what goes wrong, who it hits and why. For each finding
choose **Comment on it**, **Drop it** or **Ask**. Flow drafts the comments; you edit them and post the ones you want.
When the author pushes again, Flow reads what is new and says which of your comments were addressed.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-review-dark.png">
  <img src="app/docs/ux/readme-review-light.png" alt="A review of a pull request called Search your orders. The first finding, marked High, says a search without a shop id reads every shop's orders, who it hits and why, with buttons to comment on it, drop it or ask.">
</picture></p>

### Talk it through first

Not sure yet what to build? Start a **New chat** about a repository, or paste a link to a pull request you want to
understand. Flow reads the code and changes nothing. Once you know what you want, **Build this** turns the chat into a
change.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-chat-dark.png">
  <img src="app/docs/ux/readme-chat-light.png" alt="A chat that starts with: could people download their invoices as PDFs? Flow answers from the code, the idea is narrowed down, and a line at the end says it is ready to build.">
</picture></p>

### Watch a test again, and take over

Press **Replay** on a test and Flow plays its steps again in front of you: clicks in a browser, commands in a terminal.
**Pause and take over** hands it to you where it is, with everything set up.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-replay-dark.png">
  <img src="app/docs/ux/readme-replay-light.png" alt="A test playing again. Its five steps are listed on the left, with the second, Click Export CSV, under way; the page beside them shows the export dialog. A button says Pause and take over.">
</picture></p>

### Try it yourself

**Try it** starts your software with the change in it, right beside the change: a web app in a browser, a command-line
tool in a terminal.

### Answer the comments on your pull request

Flow checks each comment against the code and suggests what to do. You choose: **Fix it**, **Push back**, **Answer** or
**Skip**. Nothing is changed or posted until you do.

### Use another machine

Add a Linux server or another Mac under **Machines** and let changes run there. They keep going while your laptop sleeps,
and everything stays on the same boards.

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
