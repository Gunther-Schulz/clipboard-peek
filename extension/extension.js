// Clipboard Peek: what is in the clipboard right now, behind a top-bar icon.
//
// No history. The clipboard is read only while the menu is open (on open, and
// again if it changes while open); closing the menu drops everything read.
//
// Never stale: the menu shows either the result of the newest read or an
// error saying the read failed -- never content from an earlier read. Each
// read builds its whole view off-screen and puts it on screen in one step,
// only if no newer read has started; any failure (read error, owner not
// answering within READ_TIMEOUT_MS) replaces the view with the error.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Content from './content.js';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const THUMB_W = 380;
const THUMB_H = 260;
export const READ_TIMEOUT_MS = 3000;

const PeekButton = GObject.registerClass(
class PeekButton extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Clipboard Peek');
        this._selection = global.display.get_selection();
        this._serial = 0;

        this.add_child(new St.Icon({
            icon_name: 'edit-paste-symbolic',
            style_class: 'system-status-icon',
        }));

        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'clipboard-peek-box',
            x_expand: true,
        });
        item.add_child(this._box);

        this._header = new St.Label({style_class: 'clipboard-peek-header'});
        this._image = new St.Widget({
            style_class: 'clipboard-peek-image',
            visible: false,
            x_align: Clutter.ActorAlign.START,
        });
        this._body = new St.Label({style_class: 'clipboard-peek-body', visible: false});
        this._body.clutter_text.line_wrap = true;
        this._body.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._body.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._more = new St.Label({style_class: 'clipboard-peek-more', visible: false});

        for (const actor of [this._header, this._image, this._body, this._more])
            this._box.add_child(actor);
        this.menu.addMenuItem(item);

        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._refresh();
            else
                this._drop();
        });

        const ownerId = this._selection.connect('owner-changed', (_sel, type) => {
            if (type === CLIPBOARD && this.menu.isOpen)
                this._refresh();
        });
        this.connect('destroy', () => {
            this._serial++;
            this._selection.disconnect(ownerId);
        });
    }

    // Not St.Clipboard.get_content(): on GNOME 51 its bytes callback crashes
    // the shell (SIGSEGV after a g_atomic_ref_count_inc CRITICAL, reproduced
    // in a headless shell). Reading the selection into a memory stream
    // directly is what that call wraps, without the crashing callback.
    _transfer(mime, cancellable) {
        const out = Gio.MemoryOutputStream.new_resizable();
        return new Promise((resolve, reject) => {
            this._selection.transfer_async(CLIPBOARD, mime, -1, out, cancellable,
                (selection, res) => {
                    try {
                        selection.transfer_finish(res);
                        out.close(null);
                        resolve(out.steal_as_bytes());
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    }

    // One read, failing loudly: rejects on a transfer error and on an owner
    // that does not answer within READ_TIMEOUT_MS (the transfer is cancelled).
    _read(mime) {
        const cancellable = new Gio.Cancellable();
        let timeoutId = 0;
        const timeout = new Promise((_resolve, reject) => {
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, READ_TIMEOUT_MS, () => {
                timeoutId = 0;
                cancellable.cancel();
                reject(new Error(`the app holding the clipboard did not answer within ${READ_TIMEOUT_MS / 1000} s (${mime})`));
                return GLib.SOURCE_REMOVE;
            });
        });
        return Promise.race([this._transfer(mime, cancellable), timeout]).finally(() => {
            if (timeoutId)
                GLib.source_remove(timeoutId);
        });
    }

    // Clear the view. Bumping the serial makes every read still in flight
    // stale, so nothing it returns can reach the screen.
    _drop() {
        this._serial++;
        this._show({header: ''});
    }

    _show({header, body = null, more = null, pixbuf = null, error = false}) {
        this._header.text = header;
        if (error)
            this._header.add_style_class_name('clipboard-peek-error');
        else
            this._header.remove_style_class_name('clipboard-peek-error');

        this._body.text = body ?? '';
        this._body.visible = body !== null;
        this._more.text = more ?? '';
        this._more.visible = more !== null;

        if (pixbuf) {
            const content = St.ImageContent.new_with_preferred_size(pixbuf.width, pixbuf.height);
            content.set_bytes(
                global.stage.context.get_backend().get_cogl_context(),
                pixbuf.read_pixel_bytes(),
                Cogl.PixelFormat.RGBA_8888,
                pixbuf.width,
                pixbuf.height,
                pixbuf.rowstride);
            this._image.set_content(content);
            this._image.set_size(pixbuf.width, pixbuf.height);
            this._image.show();
        } else {
            this._image.set_content(null);
            this._image.hide();
        }
    }

    async _refresh() {
        this._drop();
        const serial = this._serial;
        this._show({header: 'Reading clipboard…'});
        try {
            const view = await this._buildView();
            if (serial === this._serial)
                this._show(view);
        } catch (e) {
            // A failure of a superseded read is not shown: a newer read owns
            // the screen and will show its own result or its own error.
            if (serial !== this._serial)
                return;
            logError(e, 'Clipboard Peek');
            this._show({header: `⚠ Could not read the clipboard\n${e.message}`, error: true});
        }
    }

    // Reads everything and returns the view; touches nothing on screen.
    async _buildView() {
        const kind = Content.classify(this._selection.get_mimetypes(CLIPBOARD));
        if (kind.empty)
            return {header: 'Clipboard is empty'};

        const lines = [];
        let body = null, more = null, pixbuf = null;

        if (kind.imageMime) {
            const bytes = await this._read(kind.imageMime);
            const img = decodeThumbnail(bytes, kind.imageMime);
            lines.push(img.header);
            pixbuf = img.pixbuf;
        }

        if (kind.fileMime) {
            const text = decodeUtf8(await this._read(kind.fileMime));
            const {action, files} = Content.parseFileList(text);
            lines.push(`${files.length} file${files.length === 1 ? '' : 's'}${action === 'cut' ? ' (cut)' : ''}`);
            const shown = files.slice(0, Content.MAX_FILES);
            body = shown.join('\n');
            if (files.length > shown.length)
                more = `+ ${files.length - shown.length} more`;
        } else if (kind.textMime) {
            const text = decodeUtf8(await this._read(kind.textMime));
            if (text.length === 0) {
                lines.push('Text · empty');
            } else {
                const {shown, hidden, total} = Content.truncateText(text);
                lines.push(`Text · ${total} char${total === 1 ? '' : 's'}`);
                body = shown;
                if (hidden > 0)
                    more = `+ ${hidden} more chars`;
            }
        }

        if (lines.length === 0)
            lines.push(`Other · ${kind.otherMime}`);
        return {header: lines.join('\n'), body, more, pixbuf};
    }
});

function decodeUtf8(bytes) {
    return new TextDecoder().decode(bytes.toArray());
}

// A decode failure is reported in the header, never hidden.
function decodeThumbnail(bytes, mime) {
    const size = Content.formatBytes(bytes.get_size());
    if (bytes.get_size() === 0)
        return {header: `⚠ Image · ${mime} · no data`, pixbuf: null};
    let orig = null;
    let pixbuf;
    try {
        const loader = new GdkPixbuf.PixbufLoader();
        loader.connect('size-prepared', (l, w, h) => {
            orig = [w, h];
            const [tw, th] = Content.fitSize(w, h, THUMB_W, THUMB_H);
            l.set_size(tw, th);
        });
        loader.write_bytes(bytes);
        loader.close();
        pixbuf = loader.get_pixbuf();
    } catch (e) {
        return {header: `⚠ Image · ${mime} · ${size} · cannot decode: ${e.message}`, pixbuf: null};
    }
    if (!pixbuf)
        return {header: `⚠ Image · ${mime} · ${size} · cannot decode`, pixbuf: null};
    if (!pixbuf.has_alpha)
        pixbuf = pixbuf.add_alpha(false, 0, 0, 0);
    const dims = orig ? ` · ${orig[0]}×${orig[1]}` : '';
    return {header: `Image · ${mime}${dims} · ${size}`, pixbuf};
}

export default class ClipboardPeekExtension extends Extension {
    enable() {
        this._button = new PeekButton();
        Main.panel.addToStatusArea(this.uuid, this._button);
    }

    disable() {
        this._button?.destroy();
        this._button = null;
    }
}
