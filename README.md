# Clipboard Peek

A GNOME Shell extension that shows **what is in the clipboard right now**, behind
a top-bar icon. Click the icon and see:

- **Text**: the text (first 2000 characters / 20 lines) and its length
- **Image**: a thumbnail, its type, original size in pixels and byte size
- **Copied files**: the paths (first 12), and whether they were cut or copied
- anything else: its MIME type

GNOME has two clipboards, and both are always covered: what you **copied**
(Ctrl+V) and the text you last **selected** with the mouse (middle click).

In the same menu:

- **Clear everything now** empties both clipboards and the earlier entries.
- **Clear by itself**: off, or 5, 15, 30 or 60 minutes after the last change,
  counted for each clipboard and each earlier entry on its own. Time asleep or
  with the screen locked counts; what is overdue goes right after unlocking.
- **Keep earlier entries**: off, or the last 5, 10 or 20 things you copied. A
  click on one puts it back into the clipboard. Text you only selected is never
  remembered.
- **Quit** switches the extension off. Switch it on again in the Extensions app.

Both settings are off until you choose.

## What is kept, and what is not

- **Nothing is ever written to disk** except your two settings.
- With earlier entries off, the clipboard is read **only while the menu is
  open**, and closing the menu drops everything that was read.
- With earlier entries on, everything you copy is read once and held in memory
  until its time is up, too many came after it, you clear, quit or log out.
  Not remembered: anything over 10 MB, and copies that a password manager marks
  as secret (`x-kde-passwordManagerHint`; not every one does). An entry keeps
  one format, so formatted text comes back as plain text.
- Clearing cannot reach copies other programs made, such as another clipboard
  manager or a phone connected with GSConnect.
- **Never stale.** The menu shows either the newest read or an error saying
  the read failed (in orange, with the reason), and never an older value. While a read
  is in progress it says "Reading clipboard…". If the app holding the
  clipboard does not answer within 3 seconds, it says so.

## For other programs

While the extension runs, the session bus name
`io.github.gunther_schulz.ClipboardPeek` offers `Clear` (the same as "Clear
everything now") and `Count` (how many entries are remembered). Content is never
handed out.

```sh
gdbus call --session --dest io.github.gunther_schulz.ClipboardPeek \
  --object-path /io/github/gunther_schulz/ClipboardPeek \
  --method io.github.gunther_schulz.ClipboardPeek.Clear
```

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
tests/run-shell-test.sh          # the real extension inside a throwaway headless GNOME Shell (needs wl-clipboard)
```

`run-shell-test.sh` starts a separate headless `gnome-shell` with its own
D-Bus session, in-memory settings, and temporary data, config, cache and
runtime directories, so it does not touch the running session. It puts text,
an image, a file list, empty text and corrupt image data on the clipboard,
opens the menu, and checks what the menu shows, then clearing, the times, the
screen lock and the earlier entries. It also checks that the menu never shows a stale value: a failed read,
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
