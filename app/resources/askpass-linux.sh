#!/bin/sh
# sudo's askpass helper for the app's setup on Linux (SUDO_ASKPASS): the desktop's own password dialog, zenity (GNOME
# and most others), kdialog (KDE) or an ssh-askpass. The password goes from the dialog to sudo on stdout and nowhere
# else; the app never sees it. Without any of them it says so on stderr, and sudo stops with that.
TEXT="Flow is installing developer tools and needs your password."
if command -v zenity >/dev/null 2>&1; then
  exec zenity --password --title="Flow" 2>/dev/null
fi
if command -v kdialog >/dev/null 2>&1; then
  exec kdialog --title "Flow" --password "$TEXT"
fi
for p in ssh-askpass /usr/bin/ssh-askpass /usr/lib/ssh/ssh-askpass /usr/libexec/openssh/ssh-askpass /usr/lib/openssh/gnome-ssh-askpass; do
  if command -v "$p" >/dev/null 2>&1; then
    exec "$p" "$TEXT"
  fi
done
echo "No password dialog found: install zenity (sudo apt install zenity, or sudo dnf install zenity), then try again." >&2
exit 1
