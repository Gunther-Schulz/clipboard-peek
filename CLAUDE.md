# clipboard-peek — agent notes

GNOME Shell 51 extension: current clipboard behind a top-bar icon. Humans: README.md.

## Rules (operator decisions, 2026-12-08)

- **History only on request, only in memory** (operator, 2026-12-29; replaces
  "no history" of 2026-12-08). Off by default; then nothing read outlives the
  open menu. On: kept in `history.js`, never on disk, never in a log. Auto-clear
  and "Clear everything now" always cover the history too.
- **Both clipboards, always** (operator, 2026-12-29): every function covers
  copied and selected text alike.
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
# faster: TEST_PART=1, 2 and 3 at the same time
```
