// Pure clipboard-content logic: no Shell imports, so it runs under plain gjs
// (tests/test-content.js). Nothing here stores anything.

import GLib from 'gi://GLib';

export const MAX_TEXT_CHARS = 2000;
export const MAX_TEXT_LINES = 20;
export const MAX_FILES = 12;

// Text targets, in the order we read them (UTF-8 first).
const TEXT_PREFERENCE = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING', 'TEXT'];
// File managers offer copied files as one of these (Nautilus: both).
const FILE_TARGETS = ['x-special/gnome-copied-files', 'text/uri-list'];
const IMAGE_PREFERENCE = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'];

/**
 * Decide what the clipboard holds from its offered MIME types.
 *
 * @param {string[] | null} mimeTypes offered by the selection owner
 * @returns {{fileMime: string|null, imageMime: string|null, textMime: string|null,
 *            otherMime: string|null, empty: boolean}}
 */
export function classify(mimeTypes) {
    const types = mimeTypes ?? [];
    const fileMime = FILE_TARGETS.find(t => types.includes(t)) ?? null;
    const imageMime = pickImageMime(types);
    const textMime = TEXT_PREFERENCE.find(t => types.includes(t)) ??
        types.find(t => t.startsWith('text/plain')) ?? null;
    const otherMime = !fileMime && !imageMime && !textMime
        ? types.find(t => t.includes('/')) ?? types[0] ?? null
        : null;
    return {fileMime, imageMime, textMime, otherMime, empty: types.length === 0};
}

function pickImageMime(types) {
    const images = types.filter(t => t.startsWith('image/'));
    if (images.length === 0)
        return null;
    return IMAGE_PREFERENCE.find(t => images.includes(t)) ?? images[0];
}

/**
 * Parse a copied-files payload: text/uri-list (RFC 2483, CRLF, # comments)
 * or x-special/gnome-copied-files (first line "copy" or "cut").
 *
 * @param {string} text payload decoded as UTF-8
 * @returns {{action: string|null, files: string[]}} local paths where the URI
 *   is file://, the URI itself otherwise
 */
export function parseFileList(text) {
    let action = null;
    const files = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#'))
            continue;
        if (files.length === 0 && action === null && (line === 'copy' || line === 'cut')) {
            action = line;
            continue;
        }
        files.push(uriToDisplay(line));
    }
    return {action, files};
}

function uriToDisplay(uri) {
    if (uri.startsWith('file://')) {
        try {
            return GLib.filename_from_uri(uri)[0];
        } catch {
            // fall through: show the raw URI rather than nothing
        }
    }
    return uri;
}

/**
 * Cut text to what the menu shows; report how much was cut.
 *
 * @returns {{shown: string, hidden: number, total: number}} counts in characters
 */
export function truncateText(text, maxChars = MAX_TEXT_CHARS, maxLines = MAX_TEXT_LINES) {
    const chars = Array.from(text);
    let shown = chars.slice(0, maxChars).join('');
    const lines = shown.split('\n');
    if (lines.length > maxLines)
        shown = lines.slice(0, maxLines).join('\n');
    const hidden = chars.length - Array.from(shown).length;
    return {shown, hidden, total: chars.length};
}

export function formatBytes(n) {
    if (n === null || n === undefined)
        return '? B';
    if (n < 1024)
        return `${n} B`;
    if (n < 1024 * 1024)
        return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Scale (w, h) to fit inside (maxW, maxH), never upscaling. */
export function fitSize(w, h, maxW, maxH) {
    const s = Math.min(1, maxW / w, maxH / h);
    return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

/** "clears in 24 min": rounded up, so it never promises less time than there is. */
export function formatRemaining(ms) {
    return ms <= 60000 ? 'clears in under 1 min' : `clears in ${Math.ceil(ms / 60000)} min`;
}

export function formatChoice(minutes) {
    return minutes === 0 ? 'Off' : `after ${minutes} min`;
}

export function formatSize(entries) {
    return entries === 0 ? 'Off' : `last ${entries}`;
}

/** What a history entry would be read as, or null when it is not to be remembered. */
export function historyMime(mimeTypes) {
    const types = mimeTypes ?? [];
    // Password managers mark their copies with this type (KDE's convention).
    if (types.includes('x-kde-passwordManagerHint'))
        return null;
    const kind = classify(types);
    return kind.fileMime ?? kind.textMime ?? kind.imageMime;
}

/** One line for the menu. */
export function historyLabel(mime, size, text) {
    if (mime.startsWith('image/'))
        return `Image · ${mime.slice(6)} · ${formatBytes(size)}`;
    if (FILE_TARGETS.includes(mime)) {
        const {files} = parseFileList(text);
        const name = (files[0] ?? '').split('/').pop();
        return files.length === 1 ? `File · ${name}` : `${files.length} files · ${name} …`;
    }
    const line = Array.from(text.trim().replace(/\s+/g, ' '));
    return line.length > 45 ? `${line.slice(0, 44).join('')}…` : line.join('');
}
