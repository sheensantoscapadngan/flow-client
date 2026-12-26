# Remote access (the app's side)

Remote access lets the app reach a machine from anywhere, through a relay server of the person's own. It is optional.
Someone who has not set it up has no file made, no program started and no ssh call changed.

The work is done by a separate program, `flow-link` (its source is in `link/`). This page is about what the app does
around it:

- `src/shared/link.ts`: the pure part (shapes, checks, the pasted line, the words for every state and code).
- `src/main/link.ts`: where the program is, the list ssh reads, the control socket's client, the supervisor.
- `src/main/link-flows.ts`: what the person does (set up, add, move, forget, remove, updates), the IPC, the wiring.
- `lib/flowlink.py`: the engine's reading of the same list, for its own ssh and rsync calls.

The tests are `tests/unit/link*.test.ts` (the app) and `tests/link_test.py` (the engine). They run against a stand-in
for the program; see "The stand-in" below.

## Files on this computer

Everything is in one folder, `~/.local/state/flow/link`, for the app and the engine alike. It does not follow the
engine's `stack_state_dir` setting. `FLOW_APP_LINK_DIR` names another folder for the app (tests); the engine goes by
`HOME`.

The program writes these files; the app and the engine only read them:

- `config.json`: `{v: 1, role: "laptop", relay: {...}|null}`. Remote access is set up when `relay` is not null
  (`linkConfigured`). The app reads nothing else from it.
- `hosts.json`: the machines ssh reaches through remote access.
- `link.sock`: the control socket.
- `pipe/<host>`: one small program per machine, which ssh runs as its ProxyCommand.

```
hosts.json  {v: 1, hosts: {"<host>": {id, kind: "machine"|"relay", pipe: "<absolute path>"}}}
```

`<host>` is the host string the rest of Flow uses for the machine (`tester@build-box`). A pipe's path must match
`^/[A-Za-z0-9_./@:+,=-]{1,1023}$`: ssh hands a ProxyCommand to the person's shell after expanding `%`, so a path with
a space, a quote, a `%` or a bracket is refused. `id` is the machine's device id and must match `^[0-9a-f]{64}$`: it
becomes part of an ssh option, so anything else is refused. The file may be at most 4 MiB.

## ssh and rsync through remote access

A machine is reached through remote access when its host is a key in `hosts.json`. The rule is the same in both
languages (`linkArgs` in `src/main/link.ts`, `options` in `lib/flowlink.py`):

- No `hosts.json`: nothing is added, for any machine.
- The host is not in the list: nothing is added. Its calls are byte for byte what they were.
- The host is in the list: exactly `-o ProxyCommand=<its pipe> -o HostKeyAlias=flow-<its id>` is added, and nothing
  else changes.
- `hosts.json` is there and can't be read or trusted (not JSON, another version, not a file, too big, not text, no
  permission), or the host's own entry can't be used (its pipe or its id is not as above): the call is not made.
  `linkArgs` throws a `LinkListError` (`flowlink.LinkError` in the engine). A machine on the list is never dialled
  directly.

`HostKeyAlias` is the name ssh remembers the machine's host key under in `known_hosts`. The connection through the
pipe already reaches one device and no other, so the key is remembered for the device, not for the name. A new
machine that takes a forgotten one's name has another id, so ssh does not refuse it for a changed host key.

`LinkListError.message` is the sentence for the person. `LinkListError.line` is `flow-link: list-unreadable: <words>`,
the form of the program's own error lines, so the same code words it wherever an ssh failure is shown.

In the app every ssh call takes its arguments from `hostArgs(host)` (`src/main/ssh.ts`: Flow's key, then `linkArgs`),
or from `linkArgs(host)` alone where no key may be offered (the password sign-in). `tests/unit/link-guard.test.ts`
reads the source of `src/main` and fails on any ssh, scp, sftp or rsync started with arguments built another way.
`tests/unit/link-ssh.test.ts` makes each kind of call for a machine that is on the list and for one that is not.

In the engine `ssh_shared(host)` ends with the two options, and rsync gets them through `rsync_ssh(host)`, which quotes
each argument the way rsync's `-e` reads them. `tests/link_test.py` holds the engine's guard.

## Where the program is

`linkPaths` (`src/main/link.ts`) returns `{link, signer, assets}`:

| Run | Folder |
| --- | --- |
| Packaged app | `<Resources>/link` |
| From source | `app/build/link/<mac-arm64, mac-x64, linux-x64 or linux-arm64>`; `assets.json` is in `app/build/link` |
| `FLOW_APP_LINK=<folder>` (tests) | that folder |

`link` is `<folder>/flow-link`. `signer` is `<folder>/Flow`, the Touch ID helper, on a Mac that has the file, else
null; it is passed as `--signer` only when it is there. `assets` is `assets.json`:

```
{version, base: "https://…", files: {"flow-link-linux-x86_64": {sha256}, "flow-link-linux-aarch64": {sha256}},
 relay: {version?, x86_64?: {url, sha256}, aarch64?: {url, sha256}}}
```

`version` is the version of `flow-link` this app ships. `base` is where a machine downloads its own copy. `relay` is
what the relay server downloads as the relay's own program (a `.tar.gz` per processor) and its version; a relay can
be set up only when both processors are named (`relayDownload`). The app has remote access in it (`available`) when
`link` exists and the run may use it. A run with demo data, and a test run, may use it only when `FLOW_APP_LINK` is
set.

## The program while the app runs

`LinkSupervisor` (`src/main/link.ts`) runs `flow-link run --dir <folder> [--signer <Flow>] --watch-stdin` and holds
its stdin open, so the program also ends when the app dies.

- It is started when the app starts, if remote access is set up, and by `setupRelay` for the first setup.
- It counts as running once it answers `status` on its socket. One that has not answered within 15 s is ended.
- When it ends it is started again after a wait: 1 s, doubled each time, at most 30 s. The wait starts over once it
  answered.
- `wake()` (after `powerMonitor` `resume`): a program that is gone is started at once. One that is there and does
  not answer is replaced.
- `stop()` sends SIGTERM before it returns and closes the program's stdin; SIGKILL follows after 2 s. The app calls
  it on `before-quit`, and before `app-restart` and `update-restart` leave, which skip `before-quit`.
- With demo data and in a test run without `FLOW_APP_LINK` it never starts.

The app's log gets one line when the program ends (its exit code, how long it ran, when it is started again): for
the first three tries, then every twentieth. What the program wrote goes to the state's `problemDetail`, never to the
log.

## The control socket

`LinkClient.ask(request, timeout?)` sends one JSON line to `link.sock` and reads one line back. One connection per
request. The default time limit is 10 s and an answer may be at most 4 MiB. It resolves with the answer when the
program said `ok: true`, and rejects with a `LinkClientError` whose `kind` is one of:

| `kind` | When |
| --- | --- |
| `not-running` | No socket, or nobody behind it |
| `timeout` | No whole answer within the time limit |
| `malformed` | The answer is not one JSON object with a boolean `ok` |
| `oversized` | The answer is longer than the limit |
| `refused` | The program answered `ok: false`; `words` is its `error`, `code` its `code` |

The requests the app sends (`LinkRequest`):

| Request | Fields | Answer |
| --- | --- | --- |
| `status` | | `{version, id, serial, provider, relay, hosts, untold}`; says what the program last heard, and asks no machine. `untold`: the names of machines removed while they could not be reached, which have not heard yet |
| `sync` | | `{pending: [hosts not reached]}`, after asking every machine. It also tells, in the background, each machine in `untold` that it is off the list; one that answers leaves `untold` |
| `join-open` | `{mode: "relay", addr, download}` or `{mode: "machine"}` | `{ticket, expires}` |
| `join-state` | | `{state, expires, candidate?, host?, error?, code?}` |
| `join-confirm` | `{host, ssh_keys, download?}` | |
| `join-cancel` | | refused with `too-late` once the approval began |
| `remove` | `{host, left?}` | `{pending}`; `left: true` when the machine removed its own remote access already: it is not told, not waited for, and not in `pending` |
| `relay-forget` | `{left?}` | refused with `machines-left` while machines are on the list; with `left` the relay server is not told or waited for |

`download` is `{x86_64: {url, sha256}, aarch64: {url, sha256}}`, from `assets.json`'s `relay` part; the app sends it
with a relay's `join-open` and again with its `join-confirm`. `ssh_keys` is the list of public keys the machine lets
in, from itself only. The app always sends exactly one: Flow's own key (`~/.ssh/flow_ed25519.pub`, made first when
there is none, `flowPublicKey` in `src/main/ssh.ts`). It never leaves the field out, because the program would then
send the person's own keys. A candidate's `id` in `join-state` is not kept (`toJoin`): nothing shows it. Requests and
answers are never logged.

## State

One state says everything the window shows. `window.flow.link.state()` asks for it and `window.flow.link.on(cb)` gets
it on every change (channel `link-state`). While the program runs the app looks every 5 s, and every second while a
join is open. The countdown (`join.secondsLeft`) does not count as a change: count down from `join.expiresAt`.

The program's `status` says what it last heard from each machine. So the app has it ask every machine (`sync`) when
the program starts answering and once a minute after that, beside its looks and never before one. `check()` does the
same on request and answers with the state after it.

```
LinkView {
  available: boolean        this copy of the app has remote access in it and may run it
  setUp: boolean            there is a relay
  running: boolean          the program answers
  problem: string|null      why it does not, in plain words; null while it runs or when not set up
  problemDetail: string|null  what the program last wrote as it ended, for Details
  relay: {url, host: string|null, state: connecting|connected|unreachable|refused|untrusted, words, detail}|null
  hosts: [{host, kind: machine|relay, state: connected|idle|unreachable, words, detail: string|null,
           version: string|null, relayVersion: string|null, current: boolean,
           update: {state: updating|done|undone|no-admin|failed, words}|null}]
  pending: string[]         machines that have not taken the current list of who may reach them
  join: {mode: relay|machine, state, words, candidate, host: string|null, line: string|null,
         expiresAt, secondsLeft, detail: string|null, code: string|null}|null
  work: {kind: move|remove|remove-relay|update, host, words, error: string|null, detail: string|null, done}|null
}
```

Every `words` and `error` is a sentence to show as it is. Every `detail` is what a program said, for a Details fold.

- `relay.host` is the relay server's own host string, once it joined. `relay.url` is `https://<address>`.
- `hosts` holds the relay server too (`kind: "relay"`). `current` is false until the machine took the newest list.
  `version` is the machine's `flow-link`. `relayVersion` is the version of the relay's own program, on the relay
  server's row only.
- `pending` names the machines in `hosts` with `current` false, and machines that were forgotten while they could not
  be reached. Such a machine keeps letting this computer in until it is reached or reset. The second kind is kept for
  this run of the app only.
- `join` is the join the person has open. `join.state` is one of `waiting`, `candidate`, `signing`, `installing`,
  `joined`, `failed`, `expired`, `cancelled`.
  - `line` is the line to paste, while it can be used (`waiting`, `candidate`), else null.
  - `candidate` is `{hostname, os, arch, user, phrase, name, version}`: the machine that ran the line. `phrase` is
    the five words the machine shows too. `name` is the name Flow will give it. `version` is its `flow-link`, or
    null. It is null when the machine's account or name is not one ssh takes; such a machine can't be confirmed.
  - `host` is the new host string once `state` is `joined`. The screen goes on to that machine's setup with it.
  - `words` already says what `code` means; show `words`. `code` is there for the screen to tell cases apart:
    `cancelled` with `code: "sign-cancelled"` is the person saying no to the approval (Touch ID), not a failure.
  - `installing` in `relay` mode can last up to three minutes while the relay starts on the server. Its `words`
    say so ("Starting the relay on the server. This can take a few minutes…"); show it as progress.
  - `expiresAt` follows what the program says while the join is open.
  - A join that ended stays in the state until `cancel()` closes it.
- `work` is something Flow does by itself: a move, a removal, an update. `words` says where it stands. Once `done` is
  true, `error` is null (it worked) or the sentence that says what failed. It stays until `dismiss()` or the next
  piece of work. A move's own join is never shown as `join`.
- `hosts[].update` is what became of this app's update of that machine's `flow-link` in this run: `updating`, `done`,
  `undone` (it did not come back, so the machine put back the version it had), `no-admin` (Flow can't act as an
  administrator there without a password), `failed` (nothing changed).

## Calls

`window.flow.link` (the preload). Each answers `{ok: true, value?}` or `{ok: false, error, details?, code?}`: `error`
is a plain sentence, `details` what a program said, `code` the program's own name for why when it gave one the app
knows (`sign-cancelled`: the person said no to the approval, which the window says as their own choice, not as a
failure).

| Method | Channel | Value |
| --- | --- | --- |
| `state()` | `link-state` | `LinkView` |
| `on(cb)` | push `link-state` | returns the function that stops listening |
| `setupRelay(address)` | `link-relay-setup` | `{line, expiresAt}` |
| `addMachine()` | `link-machine-add` | `{line, expiresAt}` |
| `confirm(phrase?)` | `link-join-confirm` | `{host}` |
| `cancel()` | `link-join-cancel` | none |
| `move(host)` | `link-machine-move` | `{host}`, once the move ended |
| `forget(host)` | `machine-forget` | none (no `details`) |
| `removeRelay()` | `link-relay-remove` | none |
| `check()` | `link-check` | `LinkView`, after every machine was asked whether it answers |
| `dismiss()` | `link-work-dismiss` | none |

`expiresAt` is in ms since the epoch. Arguments are checked in the main process; the window can send anything.

### setupRelay(address)

`address` must be a public IPv4 address (`relayAddress`). A private, loopback, link-local or unspecified address is
refused with the reason, before anything starts. The first time, `flow-link init` makes this computer's keys; on a
Mac with the helper this asks for Touch ID and may take a while. Then the program is started and a join for the
server is opened. The value's `line` is what the person pastes on the server. From here on the state's `join` says
where it stands, as for a machine.

Errors: the address's reason; "You didn't approve it, so nothing changed."; "Flow couldn't set up remote access on
this Mac."; "Remote access didn't start on this Mac. Restart Flow, then try again."; "Remote access is already set
up. Remove it first to use another server."; "This copy of Flow has no remote access in it." (also when `assets.json`
does not name the relay's download for both processors; nothing is started then).

### addMachine()

Opens the join for one machine and returns the line to paste there. Only one join is open at a time: opening a new
one ends the one before, unless that one is being approved or installed ("Remote access is busy with another change.
Try again in a moment."). Refused with "Set up remote access first." until there is a relay.

### The pasted line

`joinCommand(assets, ticket)` builds it. It is one line:

```
 printf '%s\n' '<ticket>' | sh -c 'a=$(uname -m); case $a in x86_64) h=<sha256>;; aarch64|arm64) a=aarch64; h=<sha256>;; *) echo "Flow needs a 64-bit Intel/AMD or ARM Linux machine"; exit 1;; esac; t=$(mktemp) && curl -fsSL <base>/flow-link-linux-$a -o "$t" && echo "$h  $t" | sha256sum -c - >/dev/null && chmod +x "$t" && { if [ "$(id -u)" = 0 ]; then "$t" join -; else sudo "$t" join -; fi; }; r=$?; rm -f "$t"; exit $r'
```

The ticket is never an argument of a program: it would show in the machine's list of processes and in sudo's log,
and a machine's ticket holds the relay's long-lived secret. It is an argument of the shell's own `printf` only, and
`flow-link join -` reads it from stdin. Nothing between the `printf` and `join -` reads stdin. The line starts with a
space, so a shell set up to keep such lines out of its history (bash as most Linux systems ship it) does not write
the ticket there; other shells do, which is one reason a line works once and for ten minutes only. The part from `sh -c`
on is `joinScript(assets, base?, as?)`, wholly inside one pair of single quotes; `as` is `sudo` (the pasted line) or
`sudo -n` (a move, where nobody can type a password).

`<ticket>` must match `^FLOW1-[A-Za-z0-9_-]{1,8192}$`, each `<sha256>` must be 64 hex digits and `<base>` an https
address without characters a shell reads; otherwise no line is made. `FLOW_LINK_BASE_URL` gives another `<base>`
(tests; http is allowed there).

### confirm() and cancel()

`confirm(phrase?)` is "Yes, it's mine" for `join.candidate`. The machine joins as `<candidate.user>@<candidate.name>`, which
is the value's `host`, and lets in Flow's own key and no other. It answers at once; the state then goes `signing`
(Touch ID, where there is a helper), `installing`, then `joined`, `failed` or `cancelled`. With no candidate it fails
with "No machine is waiting for your answer." When Flow's key can't be made or read it fails with "Flow couldn't make
its key on this Mac." and nothing is sent.

`phrase` is the candidate's words as the window showed them. When another machine waits by the time of the click
(other words), nothing is sent: "Another machine is waiting now. Check its words, then answer again." And no machine
joins under a name Flow already has on its own list of machines (one added by its address, or by a name the
person's ssh knows), since what is meant for that machine would then go to this one: the sentence is
`nameTaken(host)`, and when the list can't be read, "Flow couldn't check its machines, so it added nothing. Try
again." The candidate goes on waiting either way.

`cancel()` is "Not mine" and Cancel: the line stops working and `join` becomes null. It also closes a join that ended.
While a move runs it stops the move instead. Once the approval began (`signing`, `installing`) the program takes no
cancel: the call fails with "It's too late to cancel. Flow is already adding the machine." and the join, or the move,
goes on.

How a join ends, by `join.code` (`codeSentence`; a code the app does not know keeps the state's own words):

| `state`, `code` | `words` |
| --- | --- |
| `cancelled`, `sign-cancelled` | You didn't approve it, so nothing changed. |
| `failed`, `sign-unavailable` | Flow couldn't ask for your approval on this Mac, so nothing changed. |
| `failed`, `sign-failed` | The approval didn't go through, so nothing changed. Try again with a new line. |
| `failed`, `machine-failed` | Remote access couldn't be set up on the machine. Try again with a new line. |
| `failed`, `connection-lost` | The connection to the machine dropped before it finished. Try again with a new line. |
| `failed`, `relay-down` | Flow can't reach the relay, so nothing was added. Check that its server is on. |
| `cancelled`, none | Cancelled. |
| `expired` | The line is no longer valid. Start again to get a new one. |

In `relay` mode "the machine" reads "the server". A request the program refuses fails the call with the code's
sentence: `host-taken` ("Another machine already has that name. Try again with a new line."), `busy`, `no-relay`
("Set up remote access first."), `no-candidate`, `too-late`, `machines-left`; any other with "Remote access couldn't
do that. Try again." and the program's words under `details`.

### move(host)

For a machine that was added by its address and answers over ssh: it goes onto remote access under the same host
string, so it keeps its name and its cards. Flow runs the line there itself, so the person pastes nothing. The state's
`work` (`kind: "move"`) says where it stands; the call answers when it ended.

1. The machine must not be on remote access already, no join may be open, and there must be a relay.
2. Flow asks the machine whether it is root there or can use sudo without a password, and for its processor. With
   neither, it stops: "<host> asks for a password before it changes system settings, so Flow can't move it by itself.
   Let your account there use sudo without a password, then try again."
3. It opens a join and runs `joinScript` over its ssh connection (with `sudo -n`, or no sudo as root). The ticket is
   not in that command: Flow writes it to that ssh's stdin.
4. The machine that answers the join must print the same five words the program reports for it. Only then does Flow
   confirm it, with the host string the machine already has and Flow's own key. If the words don't show within 10 s
   it stops: "The machine that answered isn't <host>, so Flow changed nothing. Try again." If the person does not
   approve it: "You didn't approve it, so Flow changed nothing on <host>."
5. Once joined, the shared ssh connection is ended, so the next one goes through remote access.
6. One command on a connection of its own checks that the machine answers that way: it must see the connection
   coming from itself. If it does not, the machine is put back: taken off the list again, the connection made direct
   again, and its own remote access removed. The error ends with "Flow put <host> back as it was."

Any failure before the machine joined cancels the join and changes nothing. `cancel()` during a move gives "Cancelled.
<host> is as it was.", or is refused as too late once the approval began. While a move runs, `setupRelay`,
`addMachine` and `confirm` are refused. A move ends the shared ssh connection to the machine, so a terminal open on
it closes.

### forget(host)

The one Forget machine, for every machine (`machine-forget`, `LinkFlows.forget`):

- A machine that is not on remote access is forgotten as it always was. Nothing else happens.
- A machine that is: first its own remote access is removed there (`flow-link leave`, best effort, at most 20 s).
  `leave` prints `flow-link: leaving` on a line of its own before it stops anything. From a machine reached through
  the remote access it removes, that line is all that arrives: the session is cut, the removal goes on there by
  itself, and Flow waits 3 s more and no longer. So the removal ran when `leave` ended well or said that line.
  Then it is forgotten as any machine, so it is off Flow's own list of machines (one that was never on it is no
  failure). Only then the program takes it off the list every machine trusts (`remove`, with `left` when the
  machine's own removal ran, so nobody waits for a machine that has nothing left to tell). The order matters: a
  machine still on Flow's list and no longer on remote access would be dialled by its name alone. A machine
  that can't be reached is still removed; it is then in the state's `pending`, and `work.words` says "It could not
  be reached, so it has not heard yet." The program keeps its name (`untold.json`, for 90 days) and tells it when it
  answers again; it then lets nobody in, and it leaves `pending` (shown for this run of the app only).
- The relay server is refused: "<host> is the relay. Remove remote access to take it away."
- If forgetting it as any machine fails, it stays on remote access and nothing else changed here; its own remote
  access may be gone by then, which Flow remembers for this run of the app when Forget is asked again.
- If the program refuses the removal, the machine stays on remote access (and is off Flow's list): Forget is offered
  again on its row under Remote access, on the Machines page.

### removeRelay()

Refused while a machine is still reached through remote access: "Machines are still reached through remote access.
Forget them first." Otherwise the server removes its own part (best effort), the server leaves Flow's list of
machines (a failure there stops the removal, as in `forget`), this computer forgets the relay (`relay-forget`, with
`left` when the server's own removal ran: the relay is gone with it, so there is nobody to tell and nothing to wait
for), and the program stops. This computer's keys stay for a later setup.

### Updates

A machine's own `flow-link` is kept on this app's version (`assets.version`). After each look at the state, the first
connected machine whose version is older, and that nobody works on (no terminal and no setup open on it), is updated:
`flow-link update-apply --url <base>/flow-link-linux-<arch> --sha256 <sha256>` over ssh, then `flow-link
update-confirm` on a connection of its own once the machine answers through remote access again. A machine that does
not come back within 75 s is not confirmed; it puts the version it had back by itself (`undone`). One machine at a
time, and each machine once per run of the app. The relay's own program on the relay server is updated the same way
when `status` says an older `relay_version` for it than `assets.relay.version`: `update-apply --what relay --url
<assets.relay.<arch>.url> --sha256 <its sha256>`.

Move, forget, remove and update take turns: each waits for the one before.

## What went wrong, in words

When ssh can't connect through remote access, the pipe writes one line, `flow-link: <code>: <words>`, and ssh adds
lines of its own after it. `linkProblem(text)` finds the line; `sshSaid` (`src/main/ssh.ts`) and `ssh_said`
(`lib/flowmachines.py`) return it in place of ssh's last line. `linkSentence(code, name)` is what the person reads;
`<words>` goes under Details. `reachProblem`, `sshProblem`, `addError` and `plainError` all go through it.

ssh hides that line on a shared connection that persists. With `ControlPath` and `ControlPersist` set it sends the
pipe's stderr to /dev/null, and all that is left is its own `Connection closed by UNKNOWN port 65535`. Every ssh call
of the engine is such a call (`ssh_shared`), and so are the setup's (`src/main/setup-remote.ts`); the app's own
connection (`ControlPersist=no`) and a call with `ControlPath=none` are not. So when ssh itself failed (exit 255)
and wrote no such line, Flow asks the pipe again: `linkWhy(host)` (`src/main/ssh.ts`) and `flowlink.why(host)` run
the machine's pipe by itself, with its input closed, for at most 25 s (the program answers a pipe within 20). The
pipe fails as it did under ssh and writes its line. When the connection works it connects, sees the end of its
input and exits 0, and ssh's own last line stands. `sshSaidTo(host, text)` and `ssh_said(text, host)` do this for a
failed call. It happens once for a failure, never for a call that reached the machine, and nothing is run for a
machine that is not on the list.

| Code | Sentence |
| --- | --- |
| `not-running` | Remote access isn't running on this Mac, so Flow can't reach build-box. Try again in a moment. |
| `unknown-host` | Remote access doesn't know build-box any more. Forget it and add it again. |
| `relay-unreachable` | Flow can't reach the relay. Check that its server is on. |
| `relay-refused` | The relay isn't letting this Mac in. Remove remote access and set it up again. |
| `relay-untrusted` | The server at the relay's address isn't the relay Flow set up. If you rebuilt it, set up remote access again. |
| `machine-unreachable` | Can't reach build-box through the relay. Is it on and connected to the internet? |
| `machine-refused` | build-box isn't letting this Mac in. Forget it and add it again. |
| `failed` | Remote access couldn't connect to build-box. Try again in a moment. |
| `list-unreadable` | Flow can't read its remote access list, so it won't connect to build-box. Restart Flow to write the list again. |

A code the app does not know reads as `failed`. `list-unreadable` is Flow's own (see "ssh and rsync through remote
access"). On Linux "this Mac" reads "this computer". The engine's sentence for `not-running` differs, because the
engine may run without the app: "Remote access runs only while the Flow app is open, so Flow can't reach build-box.
Open Flow, then try again."

## Environment (tests only)

| Variable | What it does |
| --- | --- |
| `FLOW_APP_LINK` | The folder with `flow-link`, `assets.json` and maybe `Flow`. Lets a demo or test run use remote access. |
| `FLOW_APP_LINK_DIR` | This computer's folder for remote access, in place of `~/.local/state/flow/link`. |
| `FLOW_APP_LINK_REMOTE` | `flow-link`'s path on a machine, in place of `/usr/local/lib/flow-link/flow-link`. |
| `FLOW_APP_LINK_ALLOW_PRIVATE` | `1`: the relay's address may be a private one. |
| `FLOW_LINK_BASE_URL` | Where a machine downloads `flow-link` from, in place of `assets.base`. |

A demo or test run that sets no `FLOW_APP_LINK_DIR` gets `<userData>/link`, so it never reads the folder under the
home folder. The unit tests get a folder that does not exist (`vitest.config.mts`).

## The stand-in

`tests/helpers/fake-link/flow-link` stands in for the program. It is a Node script with no dependency and no network.
It speaks the control socket's protocol, writes `hosts.json` and the pipe scripts as the program does, and its `pipe`
hands ssh a banner. It also plays the machine's side: `join -` (the ticket on stdin; a ticket as an argument is
refused), `leave`, `update-apply`, `update-confirm`. Those find this computer's side through `$FAKE_LINK_DIR` (this
computer's folder for remote access).

It is stricter than the program where a slip of the app's would otherwise pass: a relay's `join-open` without a whole
`download` is refused, and so is a `join-confirm` without `ssh_keys`.

`tests/helpers/link-standin.mts` sets it up for a test:

- `linkStandIn(folder)` makes a folder to name in `FLOW_APP_LINK` (the stand-in as `flow-link`, and an `assets.json`
  with the stand-in's own checksums) and returns `env` (`FLOW_APP_LINK`, `FLOW_APP_LINK_REMOTE`) for the app.
- `standInMachineEnv(home, linkDir)` is the environment of a stand-in machine: stand-ins for `sudo`, `curl` and
  `sha256sum` (`tests/helpers/fake-link/machine-bin`) first in its PATH, and `FAKE_LINK_DIR`.

The stand-in ssh (`tests/helpers/fake-ssh/ssh`) honours `-o ProxyCommand=`: it runs the pipe, and the connection is
up once the pipe hands it a banner. A pipe that ends first is a connection that closed, with the pipe's line and then
ssh's own, exit 255. On a shared connection that persists it hides the pipe's line, as ssh does: only `Connection
closed by UNKNOWN port 65535` is left. A command on such a connection sees `SSH_CONNECTION` from `127.0.0.1`. Write
`standInMachineEnv(...)` to `$FAKE_SSH_DIR/env-<host>` to make this computer answer as that machine. It takes
`-o HostKeyAlias=` and does nothing with it: it checks no host key. `calls.log` has the option, so a test can see it.

The unit tests use `fakeLink()` (`tests/helpers/fake-link.ts`), which puts these together with the real supervisor,
client, `SshManager` and `LinkFlows`.

### Scripting it

The stand-in reads `<folder>/fake/script.json` (or the file `$FAKE_LINK_SCRIPT` names) again for every request, so a
test can change it while the program runs. Every key is optional:

```
{
  version: "0.1.0",                      what `status` says the program's version is
  init:   {fail: "words"},                `init` fails with these words ("sign-cancelled: …": the person said no)
  run:    {failStarts: n, exitAfterMs, exitOnce, exitCode, stderr, noSocket},
  relay:  {state, detail},                the relay's state in `status`; a state that is not connected fails `pipe`
  hosts:  {"<host>": {state, version, serial: n|"behind"|null, error,
                      relayVersion,          the relay server's `relay_version` in `status` (1.7.0 when not given)
                      pipe: {code, error},   ssh to it fails with `flow-link: <code>: <error>`
                      unreachable: true}},  it is in the `pending` of `remove` and `sync`
  join:   {candidate: {hostname, os, arch, user, phrase, name}, candidateAfterMs,
           joinerPhrase, signMs, installMs, sign: "<code>", fail: "words", failCode: "<code>",
           ttl: seconds, ticket, openFail: "words"},
  remove: {fail: "words"},
  update: {host, version, relayVersion, fail: "words", comesBack: false},
  leave:  {fail: "words"},
  delayMs: {"<op>": ms},                  that request is answered late
  answers: {"<op>": "raw text"}           that request is answered with exactly this text
}
```

- `join.candidateAfterMs`: a machine "runs the line" by itself that long after the join opened. Without it, run the
  line: paste it into a shell with the stand-in machine's environment, or let `move` run it.
- `join.joinerPhrase`: the machine's side prints these words in place of the candidate's.
- `join.sign`: the approval does not happen. `sign-cancelled` ends the join as `cancelled`, any other code as
  `failed`. `join.fail` fails it while installing, with `join.failCode` as its code (`machine-failed` when not given).
- While a join is `signing` or `installing`, `join-cancel` is refused with `too-late` and `join-open` with `busy`.
- `update.comesBack: false`: after `update-apply` the machine (`update.host`) no longer answers.
- The default candidate is `{hostname: "build-box", os: "Ubuntu 24.04", arch: "x86_64", user: "tester", phrase:
  "apple brave candy delta eagle", name: "build-box"}`. A name that is taken gets `-2`, `-3`.

It keeps what it did in `<folder>/fake/`: `log.jsonl` (one line per request and per machine-side command, never a
ticket), `state.json` (its list), `machine.json` (what the machine-side commands did), `starts` (how often `run`
started). A `join-confirm`'s line has `keys` (the `ssh_keys` it was sent); a request that came with a `download` has
it too. A machine's `join` line has `sudo`, `neverAsks` (it ran as `sudo -n`) and `stdin` (a ticket came on stdin).
On the stand-in machine, the file `fake/sudo-password` makes `sudo` ask for a password and `fake/curl-fails` makes the
download fail.
