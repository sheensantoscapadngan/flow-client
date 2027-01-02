# How Flow works

Flow is for changing software that people rely on. You bring an idea and decide how it should behave. Agents build it
and review it, and you see it working before it merges.

## 1. Bring an idea

Press **New change** and say what you want in a sentence or two, or start from a Linear ticket. If you are still
thinking it through, start a **New chat** and talk about it with your code at hand. **Build this** turns the chat into a
change.

Flow reads your code to see what the idea touches, then asks about anything that is yours to decide. Each question
comes with a recommendation and what each answer would mean.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-decide-dark.png">
  <img src="../app/docs/ux/readme-decide-light.png" alt="The change while it is being planned. On Decisions, Flow asks: what happens to the scheduled reports a removed member owns? It recommends moving them to the admin, and says what each answer means: everyone keeps getting the reports, the emails stop for everyone, or the admin picks a new owner for each.">
</picture></p>

## 2. Shape the behavior

Your answers become part of a plan. It says what will be true once the change is built, in sentences about your
software. Flow checks the plan against your code: what it would break, who else relies on what it touches, and the cases
nobody has mentioned.

Press **Ask** on any line to know more, or **Change** to say what should be different. Flow shows you the line as it
would be, and it goes into the plan when you agree. The build starts when you press **Build**.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-plan-dark.png">
  <img src="../app/docs/ux/readme-plan-light.png" alt="The plan for the change, ready to build. Under What will be true it lists seven behaviors, such as: reports they owned move to the admin who removes them, and keep going out on schedule. Each has two buttons, Ask and Change.">
</picture></p>

## 3. Agents build it

Agents write the code in a separate copy of your repository, review it, and fix what the reviews find. The reviews look
for what you can't see on a screen, such as security, failures, and effects on the rest of your system. Then Flow starts
a separate copy of your software, on your computer or another machine of yours, and tests the change there.

While the reviews still run, Flow already tries the few tests that matter most, so you see early on whether the change
works. All the tests run at the end, on the finished code.

What an agent chose on its own while writing the code is under **Decisions** in the meantime. Keep it, or change it there
and then.

Follow along in **Chat**, or get on with something else. When there is something for you to decide or do, the change
says **Needs you** and you get a notification.

Press **Build** on as many changes as you like. A machine builds three changes at a time, and the rest wait their turn and start by
themselves. A change that waits says its place in line: **Build next** moves it to the front, and **Take out of line**
keeps it from starting. To build more or fewer at once, change the number on the machine's page under **Machines**.

## 4. See how it behaves

You get one page for each change: what was true before, what is true now, and a picture, recording or response for each
behavior. If something was never seen running, the page says so, and **Prove it** has Flow test it.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-change-dark.png">
  <img src="../app/docs/ux/readme-change-light.png" alt="A finished change in Flow, Let admins remove a member. Under The change, three lines say what was true before and what is true now, such as: the member's reports move to the admin and keep going out on schedule. Below are frames from the test's recording and a picture of each behavior seen working.">
</picture></p>

Press **Replay** to watch a test again, step by step. **Pause and take over** hands it to you where it is, with
everything set up.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-replay-dark.png">
  <img src="../app/docs/ux/readme-replay-light.png" alt="A browser test playing again. Its five steps are listed on the left, with the third, Read what will happen, under way. The page beside them asks: remove Kim Example? It says Kim owns 3 scheduled reports, which move to you and keep going out on time. A button says Pause and take over.">
</picture></p>

Command-line tools replay in a terminal, and you can take over there too.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-terminal-dark.png">
  <img src="../app/docs/ux/readme-terminal-light.png" alt="A command-line test playing again, on another change. Its three steps are listed on the left, each with its command; the terminal beside them shows orders printed as JSON. A button says Pause and take over.">
</picture></p>

**Try it** starts your software with the change in it, so you can explore it for yourself.

## 5. Change what you see

Seeing a change work often shows you what you really want. Press **Change** right there, on a behavior, an API response,
a diagram or a few words you highlight, and say what should be different. Flow shows you the same thing as it would be,
with what else would change, what stays the same, and who it would break.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-direction-dark.png">
  <img src="../app/docs/ux/readme-direction-light.png" alt="The page of the finished change, with a conversation open under one of its lines: the member's reports move to the admin and keep going out on schedule. It shows the line as it is now and as it would be, moving to whoever the admin chooses. Below are what also changes, what stays the same, and two buttons, Make this change and Not now.">
</picture></p>

Say more to adjust it. Press **Make this change**, and Flow builds it and checks it again, or **Not now** to leave
things as they are. When you only want to know something, press **Ask**. Nothing changes until you say so.

For something the page doesn't show, say it in **Chat** or press **Change what’s built**.

Your decisions stay with the repository, under **Decisions**. Flow brings the related ones into your next plan, and
tells you when a new decision conflicts with an earlier one.

## 6. Merge it

Press **Open the pull request**. Flow runs its last checks, writes the description and opens it on GitHub. When
reviewers comment, Flow checks each comment against your code and suggests what to do. You choose: **Fix it**, **Push
back**, **Answer** or **Skip**. Once GitHub allows it, press **Merge**.

The code is under **Changes** the whole way through, whenever you want to read it.

## Understand someone else's pull request

Pull requests waiting for your review appear on the **Review** board by themselves. Press **Start review** and Flow
reads the change, tests it in the running software and shows you how it behaves. Each problem it finds says what goes
wrong, who it hits and why. Choose **Comment on it**, **Drop it** or **Ask**. If you notice something yourself, press
**Raise** on it. Flow drafts the comments; you edit them and post the ones you want.

When the author pushes again, Flow reads what is new and says which of your comments were addressed.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-review-dark.png">
  <img src="../app/docs/ux/readme-review-light.png" alt="A review of a pull request called Search your orders. The first finding, marked High, says a search without a shop id reads every shop's orders, who it hits and why, with buttons to comment on it, drop it or ask.">
</picture></p>

## What the reviews look for

Before you see a change, agents review its code from several sides, each looking for one kind of problem: bugs,
security, what it can break elsewhere, what happens when things fail or grow, and whether there was a simpler way. With
two AI tools, a second one looks for bugs on its own.

Flow then checks every finding against the code. What doesn't hold up is dropped, repeats are folded into one, and clear
problems are fixed. You are asked only when a fix is a decision: it would change what your software does, or go against
something you chose.

**Decisions** lists what needs you. Under it, **What happened to the rest** says what else the reviews found, and what
Flow did about each one.

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="../app/docs/ux/readme-checks-dark.png">
  <img src="../app/docs/ux/readme-checks-light.png" alt="The Decisions tab of a finished change. Under Reviews, nothing needs you, it lists the five problems the reviews found, each with how serious it is, the review that found it and a badge that says Fixed. The first, from the security review: a member could remove people through the API.">
</picture></p>

Choose how much runs in **Settings**, from quick to thorough. You can add reviews of your own, in your own words.

## Ask from any app

On a Mac, highlight text in any app, such as a message somebody sent you, and press ⌥Space. A small window opens
over that app with the text in it. Ask your question, and Flow answers there, with your code at hand. Esc hides the
window, and the answer carries on.

With nothing highlighted, a picture of the window you are looking at comes along instead. Take it out if you don't need
it: nothing is sent until you press Enter.

To ask about one part of the screen, press ⌘⌃⇧4 and select it, as you would to copy a screenshot. A card appears at the
top of the screen: click it, or press ⌥Space, and the screenshot is in the chat. Otherwise the card goes away by itself.
For this, Flow looks at the clipboard only while macOS takes a screenshot. **Settings** turns the card off.

Your question starts a new chat about the repository shown over the box. Click it to pick another, or add up to three.
To go on with a chat you already have, click it in the list, or search your open chats at the top of the window: what
you typed and brought goes along. Every chat is in Flow too. Press the shortcut again with other text highlighted to
add that. If an answer is still on its way, or came while the window was hidden, the shortcut opens that chat.

The first time, turn on Flow in macOS's System Settings: under **Accessibility**, so it can read the text you
highlight, and under **Screen Recording** (**Screen & System Audio Recording** from macOS 15), so it can take the
picture. It does either only when you use the shortcut.
In Flow's **Settings** you can choose other keys or turn it off.

## Use another machine

Changes can run on a Linux server or another Mac, and keep going while your laptop sleeps. Under **Machines**, press
**Add a machine** and give its name or address. Flow checks what it has, installs what is missing and takes you through
each sign-in. Everything stays on the same boards.

Flow reaches the machine over SSH. Debian, Ubuntu, Fedora, Red Hat and Amazon Linux work, on Intel, AMD or ARM.

For a shell on one of your machines, press the terminal button on the machine's page, or pick the machine from the
menu beside **+** in the terminals panel.

A chat can run on one of your machines too. **New chat** says where the chat runs, under its repositories: open that
line and pick the machine. The chat reads each repository as it is on GitHub, and **Build this** makes the change on
that machine.

Remote access lets Flow reach your machines from any network. It goes through a relay: one small server of your own
with a public IP address, which only passes connections along and is not one of the machines you work on. Under
**Machines**, press **Set up remote access**. Flow gives you one line to paste on the relay server, shows you the
server that ran it, and asks whether it is yours. After that, **Add a machine** gives you a line to paste on each new
machine, and a machine you added by its address has **Use remote access**.
