# flow-link

The program behind Flow's remote access. It lets a laptop reach its remote machines through a relay, with no
open ports on the machines. One binary plays every role. This page is for people who work on it.

## Roles

| Role | Where | What it does |
| --- | --- | --- |
| laptop | started by the app: `flow-link run --dir <state>/link --watch-stdin` | Holds the device key and the root key, signs the list of devices, keeps one connection to the relay and one per machine, and answers the app on a Unix socket. `ssh` reaches a machine through `flow-link pipe`, which only talks to that socket. |
| machine | a systemd service, user `flow-link`, no listening port | Dials out to the relay. Lets in only devices that the signed list names as laptops, and forwards their `ssh` streams to its own SSH server on `127.0.0.1:22`. |
| relay | a machine that also runs the relay program (user `flow-relay`) | The meeting point. It sees who talks to whom, never what is said. Its own connector is an ordinary machine on the list. |

A device is on the list or it is not. The list is a small JSON document signed with the laptop's root key
(ECDSA P-256). A machine keeps the public half and accepts only lists signed by it, with a serial that never
goes down. Being taken off the list closes that device's connections at once.

A machine decides what a connection attempt may cost it before it does anything for it. The relay names the
device each attempt comes from, so a device that is not on the list is turned away without a handshake (at
most 20 a second are told so, the rest get no answer). Devices on the list get a handshake, at most 32 at a
time; one more waits and tries again by itself. The handshake then proves the device is who the relay said.

Nobody calls a laptop. A device that tries is refused before a handshake (at most 20 a second, the rest get no
answer), so nothing it sends waits in a queue.

When a machine joins, both sides show the same five words (55 bits of a hash over the line's secret and both
devices' keys). The person compares them before saying yes.

Only the laptop the line names is answered while a machine waits to join. Through the relay, reaching the
machine takes the line, so the third device that is not that laptop ends the join. A machine that is becoming
the relay waits on a UDP port that anyone can send to: there, others are turned away without being counted
(at most 16 handshakes at a time, each for at most 10 seconds), and the join goes on.

## Commands

```
flow-link init --dir D [--signer P]          make the keys and the first list (changes nothing that exists)
flow-link run --dir D [--signer P] [--watch-stdin]
                                             run the connector for a folder, as whatever role it holds
flow-link pipe --sock S --host H             carry one ssh connection (ssh's ProxyCommand)
flow-link join -                             link this machine with the line the app showed, read from
                                             standard input (root)
flow-link leave                              take remote access off this machine (root)
flow-link update-apply --url U --sha256 H [--what link|relay] [--undo-after N]
flow-link update-confirm
flow-link update-undo
flow-link --version
```

`--signer` names the helper that signs with a key kept in the Mac's Secure Enclave (`sign/`). Without it,
or where it says it is not available, the root key is a file.

`join` takes the line on standard input and nowhere else: an argument can be read by every account on the
machine for as long as the command runs. Anything but a single `-` after `join` is refused, and the error does
not repeat what was given.

`join` never starts, enables or changes an SSH server. It looks whether one answers on `127.0.0.1:22`; where
none does, it stops before the laptop is answered and before anything is installed, and says how to start
one. The same line can then be run again.

A command that fails writes `flow-link: <why>` as its last line on stderr. When `init` could not get its
first list signed, the line carries the code a join uses for the same thing: `flow-link: sign-cancelled:
<why>`, `flow-link: sign-unavailable: <why>` or `flow-link: sign-failed: <why>`.

`update-apply` swaps the program and returns; the service restarts a moment later, and a timer puts the old
program back unless `update-confirm` is run in time. `update-confirm` only confirms a new version that is
really running: the service has been started again since the swap, is active, and has been up for three
seconds. Until then it changes nothing, writes `not-started: <why>` to stderr and exits with 3, so the caller
can try again. Any other failure is `flow-link: <why>` and exit code 1.

`leave`, `update-apply` and `update-undo` finish what they started when the terminal they were run from goes
away (an ssh session that came through the very connector they stop): they ignore the hang-up, and the
commands they run are not in the terminal's process group.

`leave` prints `flow-link: leaving` on a line of its own, waits a second, and only then stops anything. Asked
over a session that came through the connector it stops, that line is the last thing the caller hears, and the
exit code never arrives: the line is how the caller knows the removal ran. The laptop's `remove` then takes
`"left": true`, and neither tells that machine nor waits for it. It keeps the machine in mind all the same
(`untold.json`, quietly): should its connector answer again, it is told.

After stopping the services, `leave` looks whether `flow-link.service` and `flow-relay.service` are really
down (a unit that does not exist is). If one is still up, it fails, names it, and removes nothing: the files
of a service that still answers stay where they are, and `leave` can be run again.

## State

The laptop's folder (`<state>/link/`, mode 0700, every file 0600):

| File | What |
| --- | --- |
| `device.key` | this device's key |
| `root.json` | the root key that signs the list, or the handle of the one in the Secure Enclave |
| `config.json` | the role and the relay (address, token, certificate authority) |
| `list.json`, `state.json` | the signed list in force, and the highest serial accepted and signed |
| `hosts.json` | the name of each machine, for the app and for `ssh` |
| `untold.json` | the devices that are off the list and may not know it, each with the one list it is to be sent (below) |
| `pipe/<host>` | one small script per machine (0700), used as `ssh`'s ProxyCommand; the app adds `HostKeyAlias=flow-<device id>`, so ssh remembers the machine's host key by its device, not its name |
| `ca.key`, `ca.pem` | the certificate authority for the relay's certificate |
| `link.sock`, `link.lock` | the control socket, and the lock that allows one connector per folder |
| `link.log` | the log (one older file is kept) |

`untold.json` is `{"v":2,"devices":[{"host","id","since","quiet","above","list"}]}`. A device gets there
three ways: it was removed and did not answer (the only ones `status` names in `untold`); it was removed
after saying it left (`quiet`); or it was sent the signed list of a join that then broke off (`quiet`), so it
may have installed itself while the laptop's list does not name it. Each is told after every `sync`, after a
join, and after a removal (except that of a machine that said it left, which is taking itself down right
then), on a connection made for that and closed again, and is only ever sent `list`: the signed list that
removed it. One that does not answer is not dialled every time: after a try the next one waits 30 seconds, then
twice as long after each further try, up to ten minutes (kept in memory, so a connector that starts again tries
at once). It is never sent the list in force, so a removed device that keeps saying no learns
nothing about what changed since. For a join that broke off, `above` is the serial the machine was sent and
`list` is empty until the list in force has a higher serial; the first such list is kept and sent. An entry
goes when the device says it heard, when the device is on the list in force again, after 90 days, or when
the relay is forgotten. When the file is read, a file of another version holds nobody, and an entry is dropped
when its list is not signed by the root key, still names the device, or has a serial the device would refuse.
At most 64 devices and 8 MiB of lists are kept, the oldest go first.

A machine:

| Path | What |
| --- | --- |
| `/usr/local/lib/flow-link/` | `flow-link` and, on a relay, `iroh-relay`; the copy from before an update as `.prev`; `install.json` and `update.json` |
| `/var/lib/flow-link/` | `device.key`, `config.json`, `list.json`, `state.json`, `status.json` (0700, user `flow-link`) |
| `/etc/flow-link/` | on a relay: `relay.toml`, `relay.key`, `relay.pem` (user `flow-relay`) |
| `/etc/systemd/system/` | `flow-link.service` and, on a relay, `flow-relay.service` |

Every file is written to a temporary file in the same folder, synced, and renamed into place. Files that
hold a secret are created with their final mode.

The one file root changes in a folder that is not root's is the account's `~/.ssh/authorized_keys`. The
account can put a link there at any moment, so root never uses that path twice: `.ssh` is opened as a folder
without following a link, the file is opened inside it without following a link, what was opened is checked
(a regular file with one name, the account's or root's, not writable by others) and read from that same
descriptor, and the new content is a new file moved over the old name (`homefile`). Files root reads in the
connector's own folder are opened without following a link either.

## Layout

| Module | Concern |
| --- | --- |
| `list`, `root`, `keys` | the signed list and its rules, the root key (file or signer), the device key |
| `net`, `wire` | the endpoint and its relay, relay health, the lines exchanged on a stream |
| `machine` | the service on a machine: who is let in, the `ssh`, `list` and `status` streams |
| `laptop` | the connector on the laptop: control socket, connections, joins, list changes |
| `pipe` | the helper `ssh` starts |
| `ticket`, `join`, `install`, `system` | the join line, the joining machine's side, what is installed, and every call into the system behind one trait |
| `update` | replacing a program with an undo timer |
| `homefile` | the one file root changes in an account's home, without ever following a link |
| `ca`, `state`, `fsx`, `validate`, `codes`, `log` | certificates, state files, private atomic writes, input checks, error codes, the log |

`#![forbid(unsafe_code)]` holds for the whole crate. Input from the network, the socket and files has a
size limit and a time limit, and is checked before it is used.

A download (the relay program, an update) is fetched by `curl -q -fsSL --globoff --proto =https
--proto-redir =https`: root's own curl settings are not read, the address is used exactly as given, and
nothing but HTTPS is followed. What arrives is checked against its SHA-256 before it is used.

## Build and test

```
cargo build
cargo test                          # needs python3 (a stand-in for the Secure Enclave signer)
cargo test -- --ignored             # one slow test: a quiet connection is kept, a dead machine is noticed
cargo fmt --check
cargo clippy --all-targets -- -D warnings
```

The tests start a real relay inside the test process on a free local port, with a certificate made for the
test. They need no network and no root: everything a join or an update does to a machine goes through the
`System` trait, and the tests give it a folder under `/tmp`.

Two tests live inside the crate (`src/laptop/tests.rs`, `src/laptop/conns.rs`): they take the laptop's book or
a connection's slot at a moment that can't be hit on purpose from the control socket. They use the same
helpers as the integration tests (`tests/common`).

Release builds:

```
cargo zigbuild --release --target x86_64-unknown-linux-musl
cargo zigbuild --release --target aarch64-unknown-linux-musl
cargo build --release --target aarch64-apple-darwin
cargo build --release --target x86_64-apple-darwin
```

The Linux builds are static (`cargo-zigbuild` and `zig` are needed for them). `Cargo.lock` is committed;
the transport is pinned to one exact version, because both ends of a connection must agree on it.

`data/bip39-english.txt` is the BIP-39 English word list, unchanged, from
`https://raw.githubusercontent.com/bitcoin/bips/master/bip-0039/english.txt`
(SHA-256 `2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`). A test checks the hash.
