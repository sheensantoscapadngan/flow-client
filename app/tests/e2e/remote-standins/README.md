Stand-ins for setting up another machine (machine-setup.spec.mts, tests/unit/setup-remote.test.ts): a bare Ubuntu
server reached through tests/helpers/fake-ssh, which runs each command here as that machine, with its own HOME and a
PATH of `bin/` (FAKE_SSH_DIR/env-<host>). Its state lives in files under $FLOW_SETUP_STATE: `packages` (git, Python
and curl are in), `sudo-password` (what sudo takes), `docker.running`, `signin.<tool>`, `refused.<tool>` (a refused
run its doctor still holds to though the tool is signed in), and `unsupported` (a system
Flow cannot set up, with its message). `later/` holds the tools setup-machine.sh "installs" by copying them onto PATH.
`engine/` is the Flow this app "came with": its setup-machine.sh is what the app sends first, and `flow machine
update` sends the engine itself, over the stand-in ssh, to the machine's ~/flow, where its doctor reads that state in
Linux's shape. Nothing here installs, signs in, or reaches anything real.
