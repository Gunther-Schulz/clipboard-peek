// Earlier copied entries, in memory only. No Shell imports, so it
// runs under plain gjs (tests/test-content.js). Never written to disk.

export const MAX_ENTRY_BYTES = 10 * 1024 * 1024;

export class History {
    constructor() {
        this._entries = [];         // newest first: {mime, bytes: GLib.Bytes, label, at}
        this._current = null;       // the entry that is in the clipboard right now
    }

    /** Remember what is in the clipboard now. The same content again only moves up. */
    add(entry, size) {
        this._entries = this._entries.filter(e => !(e.mime === entry.mime && e.bytes.equal(entry.bytes)));
        this._entries.unshift(entry);
        this._current = entry;
        this.trim(size);
    }

    /** The clipboard changed to something that is not remembered, or was emptied. */
    noCurrent() {
        this._current = null;
    }

    /** How many are remembered, the one in the clipboard included. */
    get size() {
        return this._entries.length;
    }

    get current() {
        return this._current;
    }

    /** ENTRY, kept earlier, is in the clipboard again. */
    backIn(entry) {
        this._current = this._entries.includes(entry) ? entry : null;
    }

    /** What can be brought back: everything but the one in the clipboard. */
    earlier() {
        return this._entries.filter(e => e !== this._current);
    }

    /** Keep SIZE earlier entries beside the current one; 0 keeps nothing at all. */
    trim(size) {
        if (size <= 0) {
            this.clear();
            return;
        }
        const keep = new Set(this.earlier().slice(0, size));
        this._entries = this._entries.filter(e => e === this._current || keep.has(e));
    }

    /** Drop what was last in the clipboard LIMIT ms ago or longer. */
    expire(now, limit) {
        this._entries = this._entries.filter(e => now - e.at < limit);
        if (!this._entries.includes(this._current))
            this._current = null;
    }

    clear() {
        this._entries = [];
        this._current = null;
    }
}
