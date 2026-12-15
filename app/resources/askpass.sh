#!/bin/sh
# sudo's askpass helper for the app's setup (SUDO_ASKPASS): macOS's own password dialog. The password goes from
# the dialog to sudo on stdout and nowhere else; the app never sees it.
exec /usr/bin/osascript \
  -e 'display dialog "Flow is installing developer tools and needs your administrator password." default answer "" with hidden answer with title "Flow" with icon caution buttons {"Cancel", "OK"} default button "OK"' \
  -e 'text returned of result'
