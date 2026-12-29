// In-shell test, loaded by a headless GNOME Shell via --automation-script
// (tests/run-shell-test.sh). It enables the real extension, puts real content
// on the real clipboard, opens the real menu and reads back what the menu
// actors display. Expected values are derived from the inputs below, not from
// the extension's code.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

const UUID = 'clipboard-peek@gunther-schulz.github.io';
const OUT = GLib.getenv('CLIPBOARD_PEEK_TEST_OUT');
const CLIPBOARD = St.ClipboardType.CLIPBOARD;

export const METRICS = {};

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

const results = {checks: [], errors: []};
// Progress marks, written synchronously so a crash leaves the last step on disk.
const marks = [];
function mark(step) {
    marks.push(`${GLib.get_monotonic_time()} ${step}`);
    GLib.file_set_contents(GLib.build_filenamev([OUT, 'progress.txt']), `${marks.join('\n')}\n`);
}
function check(name, got, want) {
    const pass = JSON.stringify(got) === JSON.stringify(want);
    results.checks.push({name, pass, got, want});
}
function checkTrue(name, cond, detail) {
    results.checks.push({name, pass: !!cond, got: detail ?? !!cond, want: 'truthy'});
}

function pngBytes(w, h, rgba) {
    const pb = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, w, h);
    pb.fill(rgba);
    const [ok, buf] = pb.save_to_bufferv('png', [], []);
    if (!ok)
        throw new Error('png encode failed');
    return new GLib.Bytes(buf);
}

function view(button, section = button.copied) {
    // Read the menu as displayed: the box's children, in order.
    const box = section._box;
    const [header, image, body, more] = box.get_children();
    const content = image.get_content();
    let contentSize = null;
    if (content) {
        const [, w, h] = content.get_preferred_size();
        contentSize = [Math.round(w), Math.round(h)];
    }
    return {
        header: header.text,
        imageVisible: image.visible,
        contentSize,
        body: body.visible ? body.text : null,
        more: more.visible ? more.text : null,
    };
}

async function shoot(name) {
    mark(`screenshot ${name}`);
    const file = Gio.File.new_for_path(GLib.build_filenamev([OUT, `${name}.png`]));
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Shell.Screenshot().screenshot(false, stream);
    stream.close(null);
}

async function withMenu(button, setClipboard, name) {
    mark(`set clipboard (${name ?? '-'})`);
    setClipboard();
    await sleep(300);
    mark('open menu');
    button.menu.open();
    await sleep(700);
    mark('read view');
    const v = view(button);
    if (name)
        await shoot(name);
    return v;
}

async function closeMenu(button) {
    mark('close menu');
    button.menu.close();
    await sleep(400);
}

export async function run() {
    try {
        await sleep(500);
        Main.extensionManager.enableExtension(UUID);
        let ext = null;
        for (let i = 0; i < 50; i++) {
            ext = Main.extensionManager.lookup(UUID);
            if (ext && (ext.state === ExtensionState.ACTIVE || ext.state === ExtensionState.ERROR))
                break;
            await sleep(100);
        }
        check('extension state ACTIVE', ext?.state, ExtensionState.ACTIVE);
        if (ext?.error)
            results.errors.push(`extension error: ${ext.error}`);
        const button = Main.panel.statusArea[UUID];
        checkTrue('button in panel', button);
        if (!button)
            return;
        const clip = St.Clipboard.get_default();

        const part = GLib.getenv('TEST_PART');
        let v;
        if (!part || part === '1') {
        // 1. text
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'hello world\nsecond line'), 'text');
        check('text: header', v.header, 'Text · 23 chars');
        check('text: body', v.body, 'hello world\nsecond line');
        check('text: no image', v.imageVisible, false);
        await closeMenu(button);

        // 2. long text: 3000 chars, shown 2000
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'x'.repeat(3000)));
        check('long text: header', v.header, 'Text · 3000 chars');
        check('long text: shown length', v.body?.length, 2000);
        check('long text: more', v.more, '+ 1000 more chars');
        await closeMenu(button);

        // 3. image 800x400 -> thumbnail fits 380x260 keeping 2:1 -> 380x190
        const img = pngBytes(800, 400, 0x3070e0ff);
        v = await withMenu(button, () => clip.set_content(CLIPBOARD, 'image/png', img), 'image');
        checkTrue('image: header starts with dims', v.header.startsWith('Image · image/png · 800×400 · '), v.header);
        check('image: visible', v.imageVisible, true);
        check('image: thumbnail size', v.contentSize, [380, 190]);
        check('image: no text body', v.body, null);
        await closeMenu(button);

        // 4. after close, nothing is held
        v = view(button);
        check('closed: header cleared', v.header, '');
        check('closed: image content dropped', v.contentSize, null);
        check('closed: body hidden', v.body, null);

        // 5. files, Nautilus format
        v = await withMenu(button, () => clip.set_content(CLIPBOARD, 'x-special/gnome-copied-files',
            new GLib.Bytes(new TextEncoder().encode('copy\nfile:///home/u/a%20b.txt\nfile:///tmp/c.pdf'))), 'files');
        check('files: header', v.header, '2 files');
        check('files: body', v.body, '/home/u/a b.txt\n/tmp/c.pdf');
        await closeMenu(button);

        // 6. empty text
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, ''));
        check('empty text: header', v.header, 'Text · empty');
        await closeMenu(button);

        // 7. clipboard changes while the menu is open
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'before'));
        check('live: before', v.header, 'Text · 6 chars');
        clip.set_content(CLIPBOARD, 'image/png', pngBytes(100, 50, 0xff0000ff));
        await sleep(700);
        v = view(button);
        checkTrue('live: updated to image while open', v.header.startsWith('Image · image/png · 100×50'), v.header);
        check('live: small image not upscaled', v.contentSize, [100, 50]);
        await closeMenu(button);

        // 8. corrupt image data must not break the menu
        v = await withMenu(button, () => clip.set_content(CLIPBOARD, 'image/png',
            new GLib.Bytes(new TextEncoder().encode('not a png'))));
        checkTrue('corrupt image: reported, not crashed', v.header.includes('cannot decode'), v.header);
        check('corrupt image: no image shown', v.imageVisible, false);
        await closeMenu(button);

        // --- Never stale (operator requirement): a failed read shows an error,
        // never a previous value. Failures are injected at the read seam.
        const realTransfer = button.copied._transfer;
        const enc = s => new GLib.Bytes(new TextEncoder().encode(s));
        const mentions = (view, s) => JSON.stringify(view).includes(s);

        // 9. a failed read after a good one: error, no old value
        await withMenu(button, () => clip.set_text(CLIPBOARD, 'OLD VALUE'));
        await closeMenu(button);
        button.copied._transfer = () => Promise.reject(new Error('injected failure'));
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'NEW VALUE'), 'error');
        checkTrue('fail: error header', v.header.startsWith('⚠ Could not read the clipboard') && v.header.includes('injected failure'), v.header);
        check('fail: no body', v.body, null);
        check('fail: no old value anywhere', mentions(v, 'OLD VALUE'), false);
        button.copied._transfer = realTransfer;
        await closeMenu(button);

        // 10. failure while the menu is open and showing content replaces it
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'SHOWN'));
        check('fail-open: before', v.body, 'SHOWN');
        button.copied._transfer = () => Promise.reject(new Error('injected failure 2'));
        clip.set_text(CLIPBOARD, 'CHANGED');
        await sleep(700);
        v = view(button);
        checkTrue('fail-open: error header', v.header.includes('injected failure 2'), v.header);
        check('fail-open: shown content gone', mentions(v, 'SHOWN'), false);
        button.copied._transfer = realTransfer;
        await closeMenu(button);

        // 11. an owner that never answers: "Reading…" first, then a timeout error
        button.copied._transfer = () => new Promise(() => {});
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'HANGS'));
        check('hang: reading shown meanwhile', [v.header, v.body], ['Reading clipboard…', null]);
        await sleep(3000);
        v = view(button);
        checkTrue('hang: timeout error after 3 s', v.header.includes('did not answer within 3 s'), v.header);
        button.copied._transfer = realTransfer;
        await closeMenu(button);

        // 12. race: a slow superseded read must not overwrite the newer one
        let calls = 0;
        button.copied._transfer = (mime, c) => {
            if (calls++ === 0)
                return sleep(1500).then(() => enc('SLOW OLD'));
            return realTransfer.call(button.copied, mime, c);
        };
        await withMenu(button, () => clip.set_text(CLIPBOARD, 'first'));
        clip.set_text(CLIPBOARD, 'second');
        await sleep(1800);
        v = view(button);
        check('race: newest read wins', v.body, 'second');
        check('race: slow old result never shown', mentions(v, 'SLOW OLD'), false);
        button.copied._transfer = realTransfer;
        await closeMenu(button);

        }
        if (part === '1')
            return;

        // --- Both clipboards, clearing (operator requirement: always both)
        const PRIMARY = St.ClipboardType.PRIMARY;
        const settings = ext.stateObj.getSettings();
        const types = t => global.display.get_selection().get_mimetypes(t).length;
        const fill = () => {
            clip.set_text(CLIPBOARD, 'SECRET COPIED');
            clip.set_text(PRIMARY, 'SECRET SELECTED');
        };
        const current = () => Main.panel.statusArea[UUID];     // new after each enable
        const enc2 = s => new GLib.Bytes(new TextEncoder().encode(s));
        const realNow = GLib.get_real_time;
        const later = minutes => {
            GLib.get_real_time = () => realNow() + minutes * 60e6;
        };

        // Without a keyboard no client may set the clipboard: give the shell one.
        const kb = globalThis.testKeyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        for (const down of [1, 0])
            kb.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, down);
        // A separate Wayland client that owns the clipboard, as an app does. Its
        // window is brought to the front, or the shell refuses its copy.
        const holder = text => {
            const l = Gio.SubprocessLauncher.new(Gio.SubprocessFlags.NONE);
            l.setenv('WAYLAND_DISPLAY', GLib.getenv('TEST_WAYLAND'), true);
            const p = l.spawnv(['wl-copy', '--foreground', text]);
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                Main.overview.hide();
                for (const a of global.get_window_actors())
                    a.meta_window.activate(global.get_current_time());
                return GLib.SOURCE_REMOVE;
            });
            return p;
        };

        if (!part || part === '2') {
        // 13. both shown
        v = await withMenu(button, fill, 'both');
        check('both: copied shown', v.body, 'SECRET COPIED');
        check('both: selected shown', view(button, button.selected).body, 'SECRET SELECTED');
        check('off by default: no time shown', button.copied._title.text, 'Copied (Ctrl+V)');

        // 14. the button empties both, menu stays open and says so
        button._clearItem.activate();
        await sleep(700);
        check('clear now: both empty', [types(CLIPBOARD), types(PRIMARY)], [0, 0]);
        check('clear now: menu says so', [view(button).header, view(button, button.selected).header], ['Empty', 'Empty']);
        check('clear now: menu still open', button.menu.isOpen, true);
        await shoot('cleared');
        await closeMenu(button);
        await sleep(1500);
        check('clear now: stays empty', [types(CLIPBOARD), types(PRIMARY)], [0, 0]);

        // 15. off: nothing goes, however old
        fill();
        later(600);
        button._check();
        check('off: nothing cleared', [types(CLIPBOARD) > 0, types(PRIMARY) > 0], [true, true]);
        later(0);

        // 16. 30 minutes, each clipboard by its own last change
        settings.set_int('auto-clear-minutes', 30);
        fill();
        later(20);
        clip.set_text(PRIMARY, 'NEWER');
        later(29);
        button._check();
        check('29 min: both still there', [types(CLIPBOARD) > 0, types(PRIMARY) > 0], [true, true]);
        button.menu.open();
        await sleep(500);
        check('29 min: times shown', [button.copied._title.text, button.selected._title.text],
            ['Copied (Ctrl+V) · clears in under 1 min', 'Selected text (middle click) · clears in 21 min']);
        button._autoItem.menu.open(false);
        await sleep(300);
        await shoot('times');
        await closeMenu(button);
        later(31);
        button._check();
        check('31 min: the old one gone, the newer one kept', [types(CLIPBOARD), types(PRIMARY) > 0], [0, true]);
        later(51);
        button._check();
        check('51 min: the newer one gone too', types(PRIMARY), 0);
        later(0);

        // 17. the timer itself, not only the check it calls
        fill();
        later(31);
        await sleep(21000);
        check('timer: both cleared without the menu', [types(CLIPBOARD), types(PRIMARY)], [0, 0]);
        later(0);

        // 18. real screen lock mode: the shell disables the extension; the time goes
        // on, the history stays, and what is overdue is cleared at once on unlock
        settings.set_int('history-size', 5);
        fill();
        await sleep(1100);
        Main.sessionMode.pushMode('unlock-dialog');
        await sleep(500);
        check('lock: extension off', current() ?? null, null);
        later(10);
        Main.sessionMode.popMode('unlock-dialog');
        await sleep(500);
        check('lock, 10 min: all still there',
            [types(CLIPBOARD) > 0, types(PRIMARY) > 0, current().copied.history.current?.label], [true, true, 'SECRET COPIED']);
        Main.sessionMode.pushMode('unlock-dialog');
        await sleep(500);
        later(31);
        Main.sessionMode.popMode('unlock-dialog');
        await sleep(500);
        check('lock, 31 min: cleared on unlock', [types(CLIPBOARD), types(PRIMARY)], [0, 0]);
        check('lock, 31 min: history too', current().copied.history.earlier().length, 0);
        settings.set_int('history-size', 0);
        later(0);

        // 19. a real app copies and quits: mutter keeps its copy; the time does not start again
        const app = holder('FROM AN APP');
        await sleep(1500);
        check('app: copied', types(CLIPBOARD) > 0, true);
        later(20);
        app.force_exit();
        await sleep(700);
        check('app gone: content still there', types(CLIPBOARD) > 0, true);
        later(31);
        current()._check();
        check('app gone: cleared by the first time', types(CLIPBOARD), 0);
        later(0);

        // 20. clearing while a real app holds it, and it stays empty
        const app2 = holder('HELD');
        await sleep(1500);
        check('held: copied', types(CLIPBOARD) > 0, true);
        current().clear();
        await sleep(1000);
        check('held: empty', types(CLIPBOARD), 0);
        app2.force_exit();
        await sleep(700);
        check('held: still empty after the app quit', types(CLIPBOARD), 0);

        }
        if (part === '2')
            return;

        // 21. history: copied content only, never selected text (operator requirement)
        settings.set_int('auto-clear-minutes', 30);
        const list = () => current()._earlierItem.menu._getMenuItems().map(i => i.label.text);
        const copy = async (c, p) => {
            clip.set_text(CLIPBOARD, c);
            clip.set_text(PRIMARY, p);
            await sleep(1100);
        };
        await copy('unseen', 'unseen');
        current().menu.open();
        check('history off: nothing kept', [list(), current()._earlierItem.visible], [[], false]);
        await closeMenu(current());
        settings.set_int('history-size', 5);
        await sleep(1100);
        await copy('one', 'sel one');
        await copy('two', 'sel two');
        clip.set_content(CLIPBOARD, 'image/png', pngBytes(40, 20, 0x3070e0ff));
        await sleep(300);
        current().menu.open();
        await sleep(400);
        current()._earlierItem.menu.open(false);
        await sleep(300);
        await shoot('history');
        check('history: copied', list(), ['two', 'one', 'unseen']);
        check('history: no selected text', JSON.stringify(list()).includes('sel'), false);

        // 22. a click brings an entry back; the selected text stays as it is
        current()._earlierItem.menu._getMenuItems()[1].activate(null);
        await closeMenu(current());
        await sleep(900);
        current().menu.open();
        await sleep(500);
        check('restore: back, selection untouched', [view(current(), current().copied).body, view(current(), current().selected).body], ['one', 'sel two']);
        check('restore: not doubled, image kept', list().map(s => s.slice(0, 11)), ['Image · png', 'two', 'unseen']);
        await closeMenu(current());
        check('closed: no labels left in the menu', list(), []);

        // 23. auto-clear takes the history too, each entry by its own age
        later(20);
        await copy('late', 'sel late');
        later(31);
        current()._check();
        current().menu.open();
        check('31 min: old entries gone, late one still in place', [list(), types(CLIPBOARD) > 0], [[], true]);
        await closeMenu(current());
        later(51);
        current()._check();
        current().menu.open();
        check('51 min: nothing left', [list(), types(CLIPBOARD), types(PRIMARY)], [[], 0, 0]);
        await closeMenu(current());
        later(0);

        // 24. Clear everything now takes it as well, also a read still on its way
        await copy('three', 'sel three');
        await copy('four', 'sel four');
        clip.set_text(CLIPBOARD, 'five');
        current().clear();
        await sleep(1200);
        current().menu.open();
        check('clear now: history empty', list(), []);
        await closeMenu(current());

        // 24b. another program (Clear History) empties it all over D-Bus
        const bus = method => new Promise((resolve, reject) => {
            const p = Gio.Subprocess.new(['gdbus', 'call', '--session', '--timeout', '5',
                '--dest', 'io.github.gunther_schulz.ClipboardPeek',
                '--object-path', '/io/github/gunther_schulz/ClipboardPeek',
                '--method', `io.github.gunther_schulz.ClipboardPeek.${method}`],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
            p.communicate_utf8_async(null, null, (o, res) => {
                try {
                    resolve(o.communicate_utf8_finish(res)[1].trim());
                } catch (e) {
                    reject(e);
                }
            });
        });
        await copy('eight', 'sel eight');
        await copy('nine', 'sel nine');
        check('bus: count, selected text not in it', await bus('Count'), '(uint32 2,)');
        check('bus: clear answers', await bus('Clear'), '()');
        check('bus: nothing left', [await bus('Count'), types(CLIPBOARD), types(PRIMARY)], ['(uint32 0,)', 0, 0]);
        await copy('ten', 'sel ten');
        clip.set_text(PRIMARY, 'only marked');
        await sleep(1100);
        check('bus: marking text adds nothing', await bus('Count'), '(uint32 1,)');

        // 25. the app an entry came from quits: still the current one, not listed twice
        const app3 = holder('FROM APP 3');
        await sleep(1500);
        check('history, app: copied', types(CLIPBOARD) > 0, true);
        app3.force_exit();
        await sleep(700);
        current().menu.open();
        check('history, app gone: in the clipboard, not in the list',
            [types(CLIPBOARD) > 0, current().copied.history.current?.label, list()], [true, 'FROM APP 3', ['ten']]);
        await closeMenu(current());

        // 26. a password manager's copy is never remembered
        clip.set_content(CLIPBOARD, 'x-kde-passwordManagerHint', enc2('secret'));
        await sleep(500);
        check('password: not remembered', current().copied.history.current, null);

        // 27. Quit takes the icon away and leaves the extension off
        await copy('six', 'sel six');
        await copy('seven', 'sel seven');
        current().menu.open();
        await sleep(400);
        await shoot('quit');
        current()._quitItem.emit('activate', null);
        await sleep(700);
        Main.extensionManager.enableExtension(UUID);
        await sleep(400);
        Main.panel.statusArea[UUID].menu.open();
        await sleep(400);
        check('quit: nothing remembered afterwards', list().includes('six'), false);
        Main.extensionManager.disableExtension(UUID);
        await sleep(400);
        check('quit: switched off', Main.extensionManager.lookup(UUID).state === ExtensionState.ACTIVE, false);
        check('off: no longer on the bus', (await bus('Count')).startsWith('Error'), true);
        check('quit: button removed', Main.panel.statusArea[UUID] ?? null, null);
    } catch (e) {
        results.errors.push(`${e}\n${e.stack}`);
    } finally {
        const file = Gio.File.new_for_path(GLib.build_filenamev([OUT, 'results.json']));
        file.replace_contents(new TextEncoder().encode(JSON.stringify(results, null, 2)),
            null, false, Gio.FileCreateFlags.NONE, null);
    }
}
