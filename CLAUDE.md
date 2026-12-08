# clipboard-peek — agent notes

GNOME Shell 51 extension: current clipboard behind a top-bar icon. Humans: README.md.

## Rules (operator decisions, 2026-12-08)

- **No history.** Nothing read from the clipboard outlives the open menu.
  Closing drops it; no cache, no disk.
- **Never stale.** The menu shows the newest read or an error saying the read
  failed. Never a previous value. A read builds its whole view off-screen
  and is shown only if no newer read started; any failure (transfer error,
  timeout) replaces the view with the error. A change here keeps the
  "never stale" checks in `tests/shell-test.js` (cases 9–12) green, and a new
  failure path gets its own case there.
- **Packaging:** PKGBUILD in the repo, not on the AUR (operator: "dont put on
  aur yet"). Release = tag `vX.Y.Z`, then a separate commit
  "PKGBUILD: sha256 for vX.Y.Z tarball".

## Do not use `St.Clipboard.get_content()`

On GNOME Shell 51 its bytes callback SIGSEGVs the shell (reproduced headless,
2026-12-08). Bytes go through `Meta.Selection.transfer_async` (`_transfer`).
A shell crash on Wayland ends the operator's whole session, so any new shell
API in this code is first exercised in the headless test, never in the live
session.

## Verify

```sh
gjs -m tests/test-content.js
tests/run-shell-test.sh        # headless isolated shell; exit 0 = all checks pass
```
