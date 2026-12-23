# Other machines

Flow can run on a server or a second computer and be used from yours. In the app, **Machines** does this for you: add
the machine and its checklist sets it up. This page is the same from a [terminal](command-line.md), with what each
step does.

- [Set up a machine](#set-up-a-machine)
- [Work on it from your browser](#work-on-it-from-your-browser)
- [A browser on a machine without a screen](#a-browser-on-a-machine-without-a-screen)
- [Keep it healthy](#keep-it-healthy)

## Set up a machine

Your main machine (the one with your private folder, usually your laptop) sets up every other one. You need it running
flow already ([Set it up](command-line.md#set-it-up)), with an SSH key it can log in with.

**1. Create the machine.** Any Debian, Ubuntu, Fedora, RHEL (or Rocky, AlmaLinux, CentOS Stream) or Amazon Linux 2023
server on x86_64 or arm64, a Mac you can SSH into, or a Linux machine in OrbStack (`orb create ubuntu flow-box`). For
a cloud server such as a DigitalOcean droplet:

- Ubuntu 22.04 LTS, 16 GB of memory if you run the app in slots (8 GB fits one slot and the browser).
- Your SSH key as the only way in; no password logins.
- A cloud firewall that lets in SSH only, ideally only from your own address. flow keeps every port it opens on
  127.0.0.1, but the firewall is the outer wall.

**2. Give it a name.** Add it to `~/.ssh/config` on your main machine, then check that it answers:

```
Host box
  HostName 203.0.113.10
  User root
  IdentityFile ~/.ssh/id_ed25519
```

```sh
ssh box true
```

**3. Set it up.**

```sh
flow machine add box
```

This one command, safe to rerun at any point:

1. installs what flow needs: OrbStack on a Mac, Docker Engine on Linux, and git, Python, Node.js, the GitHub CLI,
   tmux, rsync, Claude Code and Codex (`--with-ngrok` adds ngrok);
2. asks you to sign in to `gh`, `claude` and `codex` there, each with a link and code you open on your main machine,
   and gives git the name and email your main machine commits with if it has none;
3. clones flow from your repository and turns on `flow autoupdate`, so the machine follows that repository;
4. sends your private folder, each stack's env file (the app's keys, owner-only) and its baseline (`--no-data` leaves
   the last two out);
5. runs `flow doctor` there and prints what is left, with the fix for each.

**4. Connect.** Add the `LocalForward` lines the last step printed to the machine's entry in `~/.ssh/config`, so its
browser and app slots open on your main machine. Then work there in tmux, so a dropped connection never stops a run:

```sh
ssh box
tmux new -A -s flow
```

**Afterwards:**

- Code: every machine pulls new commits of Flow from its repository within a few minutes.
- Settings and notes: edit them on your main machine, then `flow sync push` sends them to every machine you have set
  up. Every flow command says when one is behind.
- Fresh app data: `flow stack baseline refresh`, then `flow sync push --data`.

Over SSH, `flow replies` copies through the terminal (OSC 52).

## Work on it from your browser

When flow runs on a server, `flow connect` (on your own machine) opens a Chrome window that runs there. It lands on
the server's home page, which lists its worktrees, each with its slot (a link to the app) and its flow tasks
(walkthrough, test report, videos, test result, and whether a session is running now), plus the shared browser and the
mail inbox. Every address in that window is the server's, the slots' own URLs included, so email links and sign-in
redirects work, while your other Chrome windows keep reaching your own machine's slots.

The window has its own Chrome profile (made on the first run, in `~/.cache/flow/browsers/`), so you sign in to a slot
there once. flow starts an SSH proxy and the server's home page (`flow home`, on its 127.0.0.1 only) when they are not
running: after your laptop sleeps or you close the window, run `flow connect` again. It uses the machine you sync
with; with several, name it: `flow connect <host>`. `flow connect stop` stops the proxy.

`flow pages [task]` copies a task's pages, screenshots and videos into `~/.cache/flow/pages/` instead, for reading
them when the server is off.

## A browser on a machine without a screen

On a Mac you sit at, flow uses Claude in Chrome, except for the test pass, which records video and so always drives
the Playwright MCP (in a headless browser of its own there). On a remote Linux machine, `flow browser up` runs a real
Chrome on a virtual screen: you open it in a browser tab through noVNC, and agents drive the same window through its
debugging port, so you can watch a test pass and take over the same signed-in window for your own check. Set
`"browser": "cdp-container"` in `machine.json` (or `"cdp-local"` for a Chrome you started with
`--remote-debugging-port`). Both ports listen on 127.0.0.1 only; reach them with an SSH tunnel, which `flow doctor
--tunnel` prints. Sign in to dev and test accounts only in that browser.

[browser/README.md](../browser/README.md) says how that browser is built and kept private.

## Keep it healthy

[REFERENCE.md](../REFERENCE.md#commands-that-keep-a-machine-healthy) lists each command with its options. In short:

- `flow doctor` says what is missing or misconfigured, with the fix for each.
- `flow update` brings this copy of Flow up to date, and waits while a task runs. `--rollback` returns to the version
  before, and `--to <commit>` picks one. flow prints one line when it is behind.
- `flow autoupdate on` does that by itself every few minutes. It skips while a task runs, and while a version is
  pinned with `--rollback` or `--to`.
- `flow sync push` and `flow sync pull` copy your private folder between machines. They show what changes and ask
  first, and stop when the other side changed a file since the last sync. `machine.json` never syncs, and
  `--no-secrets` leaves login and env files out.
- `flow fix ["what is wrong"]` opens a Claude session that repairs the private folder. The folder is backed up first,
  and `flow fix --undo` restores it.
