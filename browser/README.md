# The shared browser

For people who work on Flow, and for the agents that set it up. This is the browser Flow tests with on a machine that
has no screen, such as a Linux server: a real Chrome on a virtual one. `flow browser up` builds and runs it, and
`"browser": "cdp-container"` in `~/.config/flow/machine.json` makes Flow's browser stages use it.

- **A person** opens it at `http://localhost:6080/vnc.html` in their own browser, through an SSH tunnel
  (`flow doctor --tunnel` prints the config). It is a full Chrome window: click, type, open DevTools.
- **Agents** drive the same window through Chrome's debugging port (9222) with the Playwright MCP, in their
  own tabs, so a person can watch a test pass happen, then take over the same signed-in window.

Google Chrome on x86 machines; Chromium on ARM, where Google ships no Linux Chrome. The profile (logins,
cookies) lives in the `flow-browser_profile` Docker volume and survives restarts.

## Security

- Every listener (noVNC 6080, VNC 5900, debugging 9222) binds to 127.0.0.1. The container uses host
  networking so the browser can open the slots' `localhost` URLs, so these are the host's loopback ports:
  nothing outside the machine can reach them. `flow doctor` fails if any of them listens beyond loopback.
- None of them asks for a password. Anyone who can run commands on the machine can view and drive the
  browser, including its logged-in sessions. Use it on a machine only you can log in to, and sign in only
  to development and test accounts.
- Chrome's sandbox stays on. It creates user, PID and network namespaces, which Docker's default seccomp
  profile refuses to a container without `CAP_SYS_ADMIN`. The container runs with `seccomp.json` instead:
  Docker's default profile (from `moby/profiles`) with one rule added at the end that allows `clone` and
  `unshare`. It needs no extra capability, and every other syscall filter stays. A host can still block the
  namespaces another way, such as Ubuntu 24.04's AppArmor rule for unprivileged user namespaces; only then
  set `"browser_no_sandbox": true` in `machine.json`.

## Ports and screen size

`browser_ports` in `machine.json` changes the ports (`{"cdp": 9222, "novnc": 6080, "vnc": 5900}`).
`FLOW_SCREEN_GEOMETRY` (default `1600x1000x24`) sets the virtual screen when you run `flow browser up`.
