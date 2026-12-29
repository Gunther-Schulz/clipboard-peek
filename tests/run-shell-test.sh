#!/bin/sh
# Run the extension inside a throwaway headless GNOME Shell and check what its
# menu shows. Isolated from the running session: private D-Bus session,
# in-memory GSettings, temporary XDG data/config/cache, own Wayland display,
# no Xwayland. Exit 0 = every check passed.
#
# Usage: tests/run-shell-test.sh [extension-dir]   (default: ./extension)
#        TEST_PART=1 (what the menu shows), 2 (clearing) or 3 (history, Quit) runs one
#        part; the parts may run at the same time.
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
src=${1:-$here/extension}
uuid=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$src/metadata.json")
[ -n "$uuid" ] || { echo "no uuid in $src/metadata.json" >&2; exit 2; }

tmp=$(mktemp -d "${TMPDIR:-/tmp}/clipboard-peek-test.XXXXXX")
mkdir -p "$tmp/data/gnome-shell/extensions" "$tmp/config" "$tmp/cache" "$tmp/out" "$tmp/run"
chmod 700 "$tmp/run"
cp -r "$src" "$tmp/data/gnome-shell/extensions/$uuid"
glib-compile-schemas --strict "$tmp/data/gnome-shell/extensions/$uuid/schemas"

# Own XDG_RUNTIME_DIR: the shell writes its crash guard
# (gnome-shell-disable-extensions) there, and the real session's systemd unit
# reads the real one -- a crashing test shell must not leave it behind.
XDG_RUNTIME_DIR=$tmp/run \
XDG_DATA_HOME=$tmp/data XDG_CONFIG_HOME=$tmp/config XDG_CACHE_HOME=$tmp/cache \
GSETTINGS_BACKEND=memory TEST_PART=${TEST_PART:-} TEST_WAYLAND=clipboard-peek-test-$$ CLIPBOARD_PEEK_TEST_OUT=$tmp/out \
timeout 120 dbus-run-session -- gnome-shell --headless --virtual-monitor 1280x800 \
    --no-x11 --wayland-display="clipboard-peek-test-$$" \
    --automation-script="$here/tests/shell-test.js" >"$tmp/shell.log" 2>&1 || true

echo "artifacts: $tmp"
if [ ! -s "$tmp/out/results.json" ]; then
    echo "FAIL: no results.json (shell did not run the test) -- see $tmp/shell.log" >&2
    tail -20 "$tmp/shell.log" >&2
    exit 1
fi
# Errors the shell only logs, such as using a widget that is already gone.
if grep -E 'JS ERROR|already disposed' "$tmp/shell.log" >&2; then
    echo "FAIL: errors in $tmp/shell.log" >&2
    exit 1
fi
exec python3 -I - "$tmp/out/results.json" <<'EOF'
import json, sys
r = json.load(open(sys.argv[1]))
fails = [c for c in r["checks"] if not c["pass"]]
for c in r["checks"]:
    print(("ok   " if c["pass"] else "FAIL ") + c["name"]
          + ("" if c["pass"] else f"\n     got  {c['got']!r}\n     want {c['want']!r}"))
for e in r["errors"]:
    print("ERROR", e)
n = len(r["checks"])
print(f"\n{n - len(fails)}/{n} passed, {len(r['errors'])} error(s)")
sys.exit(0 if n and not fails and not r["errors"] else 1)
EOF
