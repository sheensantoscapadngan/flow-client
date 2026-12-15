Stand-ins for the setup screen's e2e (setup.spec.mts): a bare Mac in a throwaway HOME. State lives in files under
$FLOW_SETUP_STATE; `bin/` is on PATH from the start, `later/` holds the tools setup-machine.sh "installs" by copying
them onto PATH, and `flow/` is the Flow the app "came with" (it has a `.bundled` marker, like Contents/Resources/flow; the
app copies it to its engine folder and runs it), whose doctor reads that state. Nothing here installs or signs in
to anything real.
