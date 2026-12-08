# Clipboard Peek

A GNOME Shell extension that shows **what is in the clipboard right now**, behind
a top-bar icon. Click the icon and see:

- **Text**: the text (first 2000 characters / 20 lines) and its length
- **Image**: a thumbnail, its type, original size in pixels and byte size
- **Copied files**: the paths (first 12), and whether they were cut or copied
- anything else: its MIME type

## Not a clipboard manager

- **No history.** Nothing is stored, in memory or on disk.
- The clipboard is read **only while the menu is open**: once when it opens,
  and again if the clipboard changes while it is open. Closing the menu drops
  everything that was read.
- **Never stale.** The menu shows either the newest read or an error saying
  the read failed (in orange, with the reason), and never an older value. While a read
  is in progress it says "Reading clipboard…". If the app holding the
  clipboard does not answer within 3 seconds, it says so.

## Requirements

GNOME Shell 51 (Wayland or X11). `metadata.json` declares only 51, the
version it was tested on.

## Install (Arch / CachyOS)

```sh
git clone https://github.com/Gunther-Schulz/clipboard-peek
cd clipboard-peek
makepkg -si
```

Then **log out and back in** (on Wayland GNOME Shell only discovers new
extensions at login) and enable it:

```sh
gnome-extensions enable clipboard-peek@gunther-schulz.github.io
```

Remove: `gnome-extensions disable clipboard-peek@gunther-schulz.github.io`, then
`sudo pacman -R gnome-shell-extension-clipboard-peek`.

## Tests

```sh
gjs -m tests/test-content.js     # pure logic: MIME classification, file lists, truncation
tests/run-shell-test.sh          # the real extension inside a throwaway headless GNOME Shell
```

`run-shell-test.sh` starts a separate headless `gnome-shell` with its own
D-Bus session, in-memory settings, and temporary data, config, cache and
runtime directories, so it does not touch the running session. It puts text,
an image, a file list, empty text and corrupt image data on the clipboard,
opens the menu, and checks what the menu shows. It also checks that the menu never shows a stale value: a failed read,
a read failing while the menu is open, an owner that never answers (timeout),
and a slow superseded read racing a newer one. Screenshots of the menu land
in the printed artifacts directory.

## Implementation note

Clipboard bytes are read with `Meta.Selection.transfer_async` into a memory
stream, not with `St.Clipboard.get_content()`: on GNOME Shell 51 the latter's
callback crashes the shell (SIGSEGV after a `g_atomic_ref_count_inc`
CRITICAL), reproduced in a headless shell.

## License

GPL-2.0-or-later
