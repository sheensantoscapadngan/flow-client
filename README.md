<p align="center"><img src="app/resources/icon.png" width="104" alt="Flow's icon: an F whose arms are a stream"></p>

<h1 align="center">Flow</h1>

<h3 align="center">Decide how your software behaves. See that it does.</h3>

<p align="center">
  Flow is a desktop app for changing production software with Claude Code, Codex or Antigravity.<br>
  It builds each change, tries it in your running software,<br>
  and shows you what was true before and what is true now.
</p>

<p align="center">
  <a href="https://github.com/sheensantoscapadngan/flow-client/releases/latest/download/Flow-mac-apple-silicon.dmg">Download for Mac</a> &nbsp;·&nbsp;
  <a href="https://github.com/sheensantoscapadngan/flow-client/releases/latest/download/Flow-linux-x86_64.AppImage">Download for Linux</a> &nbsp;·&nbsp;
  <a href="docs/how-it-works.md">How it works</a>
</p>

<p align="center">
  <sub>On a Mac with an Intel processor, <a href="https://github.com/sheensantoscapadngan/flow-client/releases/latest/download/Flow-mac-intel.dmg">download this one</a>.
  For Linux on ARM, or a .deb or .rpm, see <a href="#get-started">Get started</a>.</sub>
</p>

<p align="center">
  <a href="https://github.com/sheensantoscapadngan/flow-client/releases/latest"><img src="https://img.shields.io/github/v/release/sheensantoscapadngan/flow-client?label=release&color=2563eb" alt="The latest release"></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Linux-2563eb" alt="For macOS and Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-2563eb" alt="AGPL-3.0 license"></a>
</p>

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-hero-dark.webp">
  <img src="app/docs/ux/readme-hero-light.webp" width="100%" alt="A finished change in Flow, Let admins remove a member. Three lines say what was true before and what is true now, such as: the member's reports move to the admin and keep going out on schedule. In front of it, one of its tests plays again in a browser, with a button that says Pause and take over.">
</picture>
</p>

Flow is a behavior development environment: you work on what your software does, and agents take care of the code.

When people rely on your software, a change has to do what you intended and leave the rest as it was. More and more of
engineering is making sure of that: opening the app, running the CLI, trying the cases that matter. Flow is built to
make it easy. You shape the behavior you want, agents build it, and Flow shows you your software doing it. If you want
something different, change it right where you see it.

Your decisions carry forward, so each change builds on the ones before it. Your software keeps growing, and you keep
understanding it.

## What you can do

<table>
<tr>
<td width="40%" valign="middle">

### Know what an idea touches

Write what you would tell a colleague. Flow reads your code, finds what the idea affects, and asks what only you can decide, with what each answer would mean.

</td>
<td width="60%">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-idea-dark.webp">
  <img src="app/docs/ux/readme-idea-light.webp" width="100%" alt="A question Flow asks about an idea: what happens to the scheduled reports a removed member owns? It recommends moving them to the admin, and says what each of three answers means.">
</picture>

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### Shape the behavior

A plan says what will be true, in sentences about your software. Press **Ask** or **Change** on any line, before anything is built.

</td>
<td width="60%">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-shape-dark.webp">
  <img src="app/docs/ux/readme-shape-light.webp" width="100%" alt="A plan, as a list of what will be true. An admin can remove a member, who disappears from the list. Reports they owned move to the admin who removes them, and keep going out on schedule. Each line has two buttons, Ask and Change.">
</picture>

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### Have the code reviewed

Agents review each change for bugs, security, what happens when things fail, and what it could break elsewhere. Flow fixes the clear problems, and asks you when a fix would change what your software does. The code is there to read at any time, under **Changes**.

</td>
<td width="60%">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-checks-dark.webp">
  <img src="app/docs/ux/readme-checks-light.webp" width="100%" alt="What the reviews found in a change, and what happened to it. Five problems, each with how serious it is, the review that found it and a badge that says Fixed. The first, from the security review: a member could remove people through the API. Below, a line says 2 more were set aside because they did not hold up against the code.">
</picture>

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### See it working

Flow runs your software and tries the change. You see what was true before, what is true now, and what happened: a picture, a recording or a response for each behavior.

</td>
<td width="60%">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-see-dark.webp">
  <img src="app/docs/ux/readme-see-light.webp" width="100%" alt="The page of a finished change: what was true and what is true now for three behaviors, then a picture of each of five behaviors seen working in the running software.">
</picture>

</td>
</tr>
<tr>
<td colspan="2">

### Replay a test, and take over

Watch a test play again step by step, in a browser or a terminal. Take over where it is and carry on yourself, with
everything set up.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-replay-dark.webp">
  <img src="app/docs/ux/readme-replay-light.webp" width="100%" alt="A test plays again in a browser: it opens the members page, clicks Remove beside Kim, and reads what will happen. The pointer presses Pause and take over, and the page is yours.">
</picture>

</td>
</tr>
<tr>
<td colspan="2">

### Change what you see

Press **Change** on a behavior, an API response or a diagram, and say what should be different. Flow shows it back to
you, changed, with what else would change and what stays the same. Say yes, and Flow builds it and checks it again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-direction-dark.webp">
  <img src="app/docs/ux/readme-direction-light.webp" width="100%" alt="On the page of a finished change, someone presses Change beside a line that says the member's reports move to the admin. They type: let the admin choose who takes over each report. The line comes back changed, with what else changes and what stays the same. They press Make this change, and the page says Flow is making it.">
</picture>

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### Understand someone else's pull request

Flow runs it, shows you how it behaves, and says what goes wrong, who it hits and why. You choose what to comment on.

</td>
<td width="60%">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/readme-review-dark.webp">
  <img src="app/docs/ux/readme-review-light.webp" width="100%" alt="A review's findings. The first, marked High, says a search without a shop id reads every shop's orders. Someone presses Comment on it, adds a line of their own, and the next finding takes its place.">
</picture>

</td>
</tr>
</table>

Work on several changes at once, each in its own copy of the code. Run them on your computer, a Linux server or another
Mac, and they keep going while your laptop sleeps.

[See how it works, step by step](docs/how-it-works.md)

## What Flow never does without you

Each change is built in a separate copy of your code. It is tried in a separate copy of your software, on your computer
or another machine of yours, and not in your live system. Flow also never does any of these by itself:

- Open or merge a pull request.
- Post a comment or a reply. It never approves a pull request or asks for changes in your name.
- Put your work on GitHub before you open its pull request.
- Run the code of someone from outside the repository. Until you allow it, Flow only reads it.
- Delete work that isn't on GitHub yet.

Flow collects no usage data. The AI tools you chose read your code, as they do when you use them yourself.

## Get started

1. Download Flow for your computer:

   | Your computer | Download |
   |---|---|
   | Mac with Apple silicon (M1 or later) | [Flow-mac-apple-silicon.dmg](https://github.com/sheensantoscapadngan/flow-client/releases/latest/download/Flow-mac-apple-silicon.dmg) |
   | Mac with an Intel processor | [Flow-mac-intel.dmg](https://github.com/sheensantoscapadngan/flow-client/releases/latest/download/Flow-mac-intel.dmg) |
   | Linux | [Flow-linux-x86_64.AppImage](https://github.com/sheensantoscapadngan/flow-client/releases/latest/download/Flow-linux-x86_64.AppImage), or [Flow-linux-arm64.AppImage](https://github.com/sheensantoscapadngan/flow-client/releases/latest/download/Flow-linux-arm64.AppImage) for ARM |
   | Debian or Ubuntu, as a package | `Flow-…-amd64.deb`, or `-arm64.deb` for ARM, from [the latest release](https://github.com/sheensantoscapadngan/flow-client/releases/latest) |
   | Fedora or Red Hat, as a package | `Flow-…-x86_64.rpm`, or `-aarch64.rpm` for ARM, from [the latest release](https://github.com/sheensantoscapadngan/flow-client/releases/latest) |

   To see which Mac you have, open the Apple menu and choose **About This Mac**: it says **Chip** for Apple silicon
   and **Processor** for Intel.

2. Open it. The first screen installs what is missing and takes you through each sign-in.
3. Press **New change**, pick one of your repositories and ask for something small.

You need a GitHub account and at least one of the AI tools Flow works with, with its subscription: Claude Code, Codex or
Antigravity. With two, one checks the other's work. To run your app, Flow uses containers; if you have nothing for that
yet, the first screen installs it (OrbStack on a Mac, Docker on Linux).

On a Mac, and with the AppImage, Flow updates itself: it downloads a new version quietly and waits for you to press
**Restart**. With a `.deb` or `.rpm`, install the new file over the old one.

## Contributing

[Working on Flow](docs/developing.md) says where things are and how to build and test them. Flow is free and open source,
under the [GNU Affero General Public License, version 3](LICENSE).
