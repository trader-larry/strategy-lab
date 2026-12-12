#!/bin/bash
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js is not installed. Get the LTS version from https://nodejs.org"; read; exit 1; }
# Open Strategy Lab in their own app window (no tabs or address bar). The app puts that window back at the
# size and position it was last closed at (public/js/window-pos.js). Set APPWINDOW=0 to open a normal browser tab instead.
APPWINDOW=1
# /index.html: Chrome remembers app-window position by host and path, not port, so this keeps it apart from Desktop Charts.
URL=http://localhost:8790/index.html
open_charts() {
  if [ "$APPWINDOW" = 1 ]; then
    for app in "Google Chrome" "Microsoft Edge"; do
      if [ -d "/Applications/$app.app" ]; then open -na "$app" --args --app="$URL"; return; fi
    done
  fi
  open "$URL"
}
(sleep 1; open_charts) &
node server.js
