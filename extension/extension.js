// Clipboard Peek: what is in the clipboard right now, behind a top-bar icon.
//
// By default nothing is remembered: the clipboard is read only while the menu is
// open, and closing it drops everything read. With "Keep earlier entries" on, each
// newly copied content (never selected text) is read once and kept in memory (history.js), never on disk, until it
// is too old, too many came after it, "Clear everything now", Quit or logout.
//
// Never stale: the menu shows either the result of the newest read or an
// error saying the read failed -- never content from an earlier read. Each
// read builds its whole view off-screen and puts it on screen in one step,
// only if no newer read has started; any failure (read error, owner not
// answering within READ_TIMEOUT_MS) replaces the view with the error.
//
// Two clipboards, always both: what was copied (Ctrl+V) and the text last
// selected with the mouse (middle click). Shown, cleared and timed alike; only
// the history is for the copied one alone.
//
// Other programs can empty it all over D-Bus (Clear), and ask how many entries are
// remembered (Count); content is never handed out.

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
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Content from './content.js';
import {History, MAX_ENTRY_BYTES} from './history.js';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const PRIMARY = Meta.SelectionType.SELECTION_PRIMARY;
const AUTO_CLEAR_CHOICES = [0, 5, 15, 30, 60];      // minutes, 0 = off
const HISTORY_CHOICES = [0, 5, 10, 20];             // earlier copied entries
const CHECK_SECONDS = 20;
const BUS_NAME = 'io.github.gunther_schulz.ClipboardPeek';
const BUS_PATH = '/io/github/gunther_schulz/ClipboardPeek';
const BUS_INTERFACE = `<node><interface name="${BUS_NAME}">
  <method name="Clear"/>
  <method name="Count"><arg type="u" direction="out" name="entries"/></method>
</interface></node>`;
const THUMB_W = 380;
const THUMB_H = 260;
export const READ_TIMEOUT_MS = 3000;

// When each clipboard last changed: type -> {at, lost, entry}, wall-clock ms, so that
// time asleep counts. Content only as a pointer to a history entry. At module level
// on purpose: the shell disables extensions while the screen is locked, and the time
// must survive that.
const changed = new Map();
const copiedHistory = new History();

function forgetEverything() {
    changed.clear();
    copiedHistory.clear();
}

const now = () => GLib.get_real_time() / 1000;

/** One of the two clipboards: its part of the menu and its reads. */
class Section {
    constructor(type, title, settings, {history = null, ...limits} = {}) {
        this.type = type;
        this.history = history;     // null: this clipboard is never remembered
        this._settings = settings;
        this._copies = 0;
        this._name = title;
        this._limits = limits;
        this._selection = global.display.get_selection();
        this._serial = 0;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'clipboard-peek-section',
            x_expand: true,
        });
        this._title = new St.Label({text: title, style_class: 'clipboard-peek-title'});
        this._box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'clipboard-peek-box',
            x_expand: true,
        });
        this.actor.add_child(this._title);
        this.actor.add_child(this._box);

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
    }

    // Makes every read still in flight stale; the actors go with the menu.
    destroy() {
        this._serial++;
        this._copies++;
    }

    get _historySize() {
        return this._settings.get_int('history-size');
    }

    // Makes a read for the history that is still in flight worthless.
    _stopRemembering() {
        this._copies++;
        this.history?.noCurrent();
    }

    // Read the new content once, for the history.
    remember() {
        this._stopRemembering();
        if (this.history && this._historySize > 0 && this.filled)
            this._readForHistory();
    }

    async _readForHistory() {
        const copy = this._copies;
        const mime = Content.historyMime(this._selection.get_mimetypes(this.type));
        const at = changed.get(this.type)?.at ?? now();
        if (!mime)
            return;
        try {
            const bytes = await this._read(mime);
            const size = bytes.get_size();
            if (copy !== this._copies || size === 0 || size > MAX_ENTRY_BYTES)
                return;
            const label = Content.historyLabel(mime, size, mime.startsWith('image/') ? '' : decodeUtf8(bytes));
            if (label)
                this.history.add({mime, bytes, label, at}, this._historySize);
        } catch (e) {
            // Only the reason, never content; the entry is missing, nothing else is wrong.
            console.warn(`Clipboard Peek: one entry was not remembered: ${e.message}`);
        }
    }

    // Back into the clipboard, as a new copy: its time starts again.
    restore(entry) {
        this._selection.set_owner(this.type, Meta.SelectionSourceMemory.new(entry.mime, entry.bytes));
    }

    get filled() {
        return this._selection.get_mimetypes(this.type).length > 0;
    }

    showRemaining(ms) {
        this._title.text = ms === null ? this._name : `${this._name} · ${Content.formatRemaining(ms)}`;
    }

    // Called on every change of this clipboard. The app that held it closing is
    // not a change: mutter then puts its own copy in place (seen on 51: first
    // the signal without an owner, right after it one with a memory source).
    // The time goes on as if nothing had happened.
    noteChange(owner) {
        const old = changed.get(this.type);
        if (!owner) {
            if (old)
                Object.assign(old, {lost: now(), entry: this.history?.current});
            this._stopRemembering();
        } else if (old?.lost && now() - old.lost < 1000 && owner instanceof Meta.SelectionSourceMemory) {
            changed.set(this.type, {at: old.at});
            // mutter keeps one format only; what we read from the app is better
            if (old.entry)
                this.history.backIn(old.entry);
            else
                this.remember();
        } else {
            changed.set(this.type, {at: now()});
            this.remember();
        }
    }

    // Two steps, because without an owner mutter brings its own saved copy
    // back: a new owner makes it drop that copy, and it saves none of a type it
    // does not know. Then nobody owns the clipboard.
    clear() {
        this._stopRemembering();
        if (!this.filled)
            return;
        const source = Meta.SelectionSourceMemory.new('application/x-cleared', new GLib.Bytes([0]));
        this._selection.set_owner(this.type, source);
        this._selection.unset_owner(this.type, source);
        changed.delete(this.type);
    }

    // Not St.Clipboard.get_content(): on GNOME 51 its bytes callback crashes
    // the shell (SIGSEGV after a g_atomic_ref_count_inc CRITICAL, reproduced
    // in a headless shell). Reading the selection into a memory stream
    // directly is what that call wraps, without the crashing callback.
    _transfer(mime, cancellable) {
        const out = Gio.MemoryOutputStream.new_resizable();
        return new Promise((resolve, reject) => {
            this._selection.transfer_async(this.type, mime, -1, out, cancellable,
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
    drop() {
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

    async refresh() {
        this.drop();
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
        const kind = Content.classify(this._selection.get_mimetypes(this.type));
        if (kind.empty)
            return {header: 'Empty'};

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
                const {shown, hidden, total} = Content.truncateText(text, this._limits.chars, this._limits.lines);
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
}

const PeekButton = GObject.registerClass(
class PeekButton extends PanelMenu.Button {
    _init(settings, uuid) {
        super._init(0.5, 'Clipboard Peek');
        this._settings = settings;
        this._selection = global.display.get_selection();
        this._timerId = 0;

        this.add_child(new St.Icon({
            icon_name: 'edit-paste-symbolic',
            style_class: 'system-status-icon',
        }));

        this.copied = new Section(CLIPBOARD, 'Copied (Ctrl+V)', settings, {history: copiedHistory});
        this.selected = new Section(PRIMARY, 'Selected text (middle click)', settings, {chars: 500, lines: 6});
        this._sections = [this.copied, this.selected];
        for (const section of this._sections) {
            const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            item.add_child(section.actor);
            this.menu.addMenuItem(item);
            if (section.history) {
                this._earlierItem = new PopupMenu.PopupSubMenuMenuItem('');
                this.menu.addMenuItem(this._earlierItem);
            }
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        this._clearItem = new PopupMenu.PopupMenuItem('Clear everything now');
        // Not the 'activate' signal: that closes the menu, and the menu showing
        // "Empty" twice is the answer to the click.
        this._clearItem.activate = () => this.clear();
        this.menu.addMenuItem(this._clearItem);

        this._autoItem = this._addChoices('auto-clear-minutes', AUTO_CLEAR_CHOICES, Content.formatChoice);
        this._historyItem = this._addChoices('history-size', HISTORY_CHOICES, Content.formatSize);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Off until switched on again (Extensions app). Not from inside the
        // click: this destroys the menu the click is still being handled in.
        this._quitItem = new PopupMenu.PopupMenuItem('Quit');
        this._quitItem.connect('activate', () => {
            this.menu.close(BoxPointer.PopupAnimation.NONE);
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                forgetEverything();
                Main.extensionManager.disableExtension(uuid);
                return GLib.SOURCE_REMOVE;
            });
        });
        this.menu.addMenuItem(this._quitItem);

        this.menu.connect('open-state-changed', (_menu, open) => {
            for (const section of this._sections) {
                if (open)
                    section.refresh();
                else
                    section.drop();
            }
            this._check();
            if (open)
                this._showEarlier();
            else
                this._emptyEarlierSoon();
        });

        const ownerId = this._selection.connect('owner-changed', (_sel, type, owner) => {
            const section = this._sections.find(s => s.type === type);
            if (!section)
                return;
            section.noteChange(owner);
            if (this.menu.isOpen) {
                section.refresh();
                this._showTimes();
            }
        });
        const settingsId = this._settings.connect('changed::auto-clear-minutes', () => this._setUp());
        const sizeId = this._settings.connect('changed::history-size', () => this._setUpHistory());
        this.connect('destroy', () => {
            this._sections.forEach(s => s.destroy());
            this._selection.disconnect(ownerId);
            this._settings.disconnect(settingsId);
            this._settings.disconnect(sizeId);
            if (this._timerId)
                GLib.source_remove(this._timerId);
            this._timerId = 0;
            if (this._emptyId)
                GLib.source_remove(this._emptyId);
            this._emptyId = 0;
        });

        // Something copied before we could see it: its time starts now.
        for (const section of this._sections) {
            if (!section.filled)
                changed.delete(section.type);
            else if (!changed.has(section.type))
                changed.set(section.type, {at: now()});
        }
        this._setUp();
        this._setUpHistory();
    }

    _setUpHistory() {
        const size = this._settings.get_int('history-size');
        this._showChoice(this._historyItem, 'Keep earlier entries', size, Content.formatSize);
        copiedHistory.trim(size);
        this.copied.remember();         // what is in the clipboard now is the first one
        this._showEarlier();
    }

    _addChoices(key, values, format) {
        const parent = new PopupMenu.PopupSubMenuMenuItem('');
        parent.choices = new Map();
        for (const value of values) {
            const choice = new PopupMenu.PopupMenuItem(format(value));
            choice.activate = () => {
                this._settings.set_int(key, value);
                parent.menu.close(true);
            };
            parent.choices.set(value, choice);
            parent.menu.addMenuItem(choice);
        }
        this.menu.addMenuItem(parent);
        return parent;
    }

    _showChoice(parent, title, value, format) {
        parent.label.text = `${title}: ${format(value)}`;
        for (const [v, item] of parent.choices)
            item.setOrnament(v === value ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
    }

    clear() {
        this._sections.forEach(s => s.clear());
        copiedHistory.clear();
        this._showEarlier();
    }

    // Not at once: a click on an entry closes the menu, and the entry must not be
    // destroyed while its own click is still being handled.
    _emptyEarlierSoon() {
        this._emptyId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._emptyId = 0;
            this._showEarlier();
            return GLib.SOURCE_REMOVE;
        });
    }

    // The list is built when the menu opens and dropped when it closes.
    _showEarlier() {
        const entries = this.menu.isOpen ? copiedHistory.earlier() : [];
        this._earlierItem.menu.removeAll();
        this._earlierItem.visible = entries.length > 0;
        this._earlierItem.label.text = `Earlier (${entries.length})`;
        for (const entry of entries) {
            const item = new PopupMenu.PopupMenuItem(entry.label);
            item.connect('activate', () => this.copied.restore(entry));
            this._earlierItem.menu.addMenuItem(item);
        }
    }

    get _limitMs() {
        return this._settings.get_int('auto-clear-minutes') * 60000;
    }

    // A short repeating check instead of one long timer: timers stand still
    // while the computer sleeps, so a long one would clear much too late.
    _setUp() {
        const minutes = this._settings.get_int('auto-clear-minutes');
        this._showChoice(this._autoItem, 'Clear by itself', minutes, Content.formatChoice);
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        if (minutes > 0) {
            this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, CHECK_SECONDS, () => {
                this._check();
                return GLib.SOURCE_CONTINUE;
            });
        }
        this._check();
    }

    _remaining(section) {
        const at = changed.get(section.type)?.at;
        if (!this._limitMs || at === undefined || !section.filled)
            return null;
        // never longer than the limit, also when the clock was set back
        return Math.min(this._limitMs, at + this._limitMs - now());
    }

    _check() {
        for (const section of this._sections) {
            const ms = this._remaining(section);
            if (ms !== null && ms <= 0)
                section.clear();
        }
        if (this._limitMs)
            copiedHistory.expire(now(), this._limitMs);
        this._showTimes();
    }

    _showTimes() {
        this._sections.forEach(s => s.showRemaining(this._remaining(s)));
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
        this._button = new PeekButton(this.getSettings(), this.uuid);
        Main.panel.addToStatusArea(this.uuid, this._button);
        const button = this._button;
        this._bus = Gio.DBusExportedObject.wrapJSObject(BUS_INTERFACE, {
            Clear: () => button.clear(),
            Count: () => copiedHistory.size,
        });
        this._bus.export(Gio.DBus.session, BUS_PATH);
        this._busNameId = Gio.DBus.session.own_name(BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    disable() {
        if (this._busNameId)
            Gio.DBus.session.unown_name(this._busNameId);
        this._busNameId = 0;
        this._bus?.unexport();
        this._bus = null;
        // An open or still closing menu must not be laid out after it is gone.
        this._button?.menu.close(BoxPointer.PopupAnimation.NONE);
        this._button?.destroy();
        this._button = null;
        // While the screen is locked the shell disables us too: only then is
        // anything kept, so that it is still there after unlocking.
        if (!Main.sessionMode.isLocked)
            forgetEverything();
    }
}
