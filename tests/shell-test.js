// In-shell test, loaded by a headless GNOME Shell via --automation-script
// (tests/run-shell-test.sh). It enables the real extension, puts real content
// on the real clipboard, opens the real menu and reads back what the menu
// actors display. Expected values are derived from the inputs below, not from
// the extension's code.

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

function view(button) {
    // Read the menu as displayed: the box's children, in order.
    const box = button._box;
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

        // 1. text
        let v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'hello world\nsecond line'), 'text');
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
        const realTransfer = button._transfer;
        const enc = s => new GLib.Bytes(new TextEncoder().encode(s));
        const mentions = (view, s) => JSON.stringify(view).includes(s);

        // 9. a failed read after a good one: error, no old value
        await withMenu(button, () => clip.set_text(CLIPBOARD, 'OLD VALUE'));
        await closeMenu(button);
        button._transfer = () => Promise.reject(new Error('injected failure'));
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'NEW VALUE'), 'error');
        checkTrue('fail: error header', v.header.startsWith('⚠ Could not read the clipboard') && v.header.includes('injected failure'), v.header);
        check('fail: no body', v.body, null);
        check('fail: no old value anywhere', mentions(v, 'OLD VALUE'), false);
        button._transfer = realTransfer;
        await closeMenu(button);

        // 10. failure while the menu is open and showing content replaces it
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'SHOWN'));
        check('fail-open: before', v.body, 'SHOWN');
        button._transfer = () => Promise.reject(new Error('injected failure 2'));
        clip.set_text(CLIPBOARD, 'CHANGED');
        await sleep(700);
        v = view(button);
        checkTrue('fail-open: error header', v.header.includes('injected failure 2'), v.header);
        check('fail-open: shown content gone', mentions(v, 'SHOWN'), false);
        button._transfer = realTransfer;
        await closeMenu(button);

        // 11. an owner that never answers: "Reading…" first, then a timeout error
        button._transfer = () => new Promise(() => {});
        v = await withMenu(button, () => clip.set_text(CLIPBOARD, 'HANGS'));
        check('hang: reading shown meanwhile', [v.header, v.body], ['Reading clipboard…', null]);
        await sleep(3000);
        v = view(button);
        checkTrue('hang: timeout error after 3 s', v.header.includes('did not answer within 3 s'), v.header);
        button._transfer = realTransfer;
        await closeMenu(button);

        // 12. race: a slow superseded read must not overwrite the newer one
        let calls = 0;
        button._transfer = (mime, c) => {
            if (calls++ === 0)
                return sleep(1500).then(() => enc('SLOW OLD'));
            return realTransfer.call(button, mime, c);
        };
        await withMenu(button, () => clip.set_text(CLIPBOARD, 'first'));
        clip.set_text(CLIPBOARD, 'second');
        await sleep(1800);
        v = view(button);
        check('race: newest read wins', v.body, 'second');
        check('race: slow old result never shown', mentions(v, 'SLOW OLD'), false);
        button._transfer = realTransfer;
        await closeMenu(button);

        // 13. disable removes the button
        Main.extensionManager.disableExtension(UUID);
        await sleep(500);
        check('disable: button removed', Main.panel.statusArea[UUID] ?? null, null);
    } catch (e) {
        results.errors.push(`${e}\n${e.stack}`);
    } finally {
        const file = Gio.File.new_for_path(GLib.build_filenamev([OUT, 'results.json']));
        file.replace_contents(new TextEncoder().encode(JSON.stringify(results, null, 2)),
            null, false, Gio.FileCreateFlags.NONE, null);
    }
}
