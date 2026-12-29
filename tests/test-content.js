// Unit test for extension/content.js under plain gjs:  gjs -m tests/test-content.js
// Exit code 0 = pass. Expectations come from the formats' definitions
// (RFC 2483 text/uri-list; Nautilus x-special/gnome-copied-files), not from
// the code under test.

import GLib from 'gi://GLib';

import * as C from '../extension/content.js';
import {History} from '../extension/history.js';

let failures = 0;
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) {
        print(`ok   ${name}`);
    } else {
        failures++;
        print(`FAIL ${name}\n     got  ${g}\n     want ${w}`);
    }
}

// classify — what Nautilus, a browser image copy, a terminal and nothing offer
const nautilus = ['x-special/gnome-copied-files', 'text/uri-list', 'text/plain;charset=utf-8', 'UTF8_STRING'];
eq('nautilus files -> gnome-copied-files', C.classify(nautilus).fileMime, 'x-special/gnome-copied-files');
eq('uri-list only -> uri-list', C.classify(['text/uri-list']).fileMime, 'text/uri-list');
const browserImg = ['text/html', 'image/png', 'image/jpeg', 'image/bmp'];
eq('browser image -> prefers png', C.classify(browserImg).imageMime, 'image/png');
eq('browser image -> no plain text', C.classify(browserImg).textMime, null);
eq('jpeg only -> jpeg', C.classify(['image/jpeg']).imageMime, 'image/jpeg');
eq('unknown image -> first image', C.classify(['image/x-foo']).imageMime, 'image/x-foo');
eq('terminal text -> prefers utf-8 mime', C.classify(['UTF8_STRING', 'text/plain;charset=utf-8']).textMime, 'text/plain;charset=utf-8');
eq('X11-only UTF8_STRING -> UTF8_STRING', C.classify(['UTF8_STRING']).textMime, 'UTF8_STRING');
eq('odd charset text/plain -> taken', C.classify(['text/plain;charset=iso-8859-1']).textMime, 'text/plain;charset=iso-8859-1');
eq('text/html alone is not plain text', C.classify(['text/html']).textMime, null);
eq('text -> no file, no image', [C.classify(['text/plain']).fileMime, C.classify(['text/plain']).imageMime], [null, null]);
eq('empty -> empty', C.classify([]).empty, true);
eq('null -> empty', C.classify(null).empty, true);
eq('unknown binary -> otherMime', C.classify(['application/x-foo']).otherMime, 'application/x-foo');
eq('text present -> no otherMime', C.classify(['text/plain', 'application/x-foo']).otherMime, null);

// parseFileList — both formats
eq('gnome-copied-files copy',
    C.parseFileList('copy\nfile:///home/u/a%20b.txt\nfile:///tmp/c.pdf'),
    {action: 'copy', files: ['/home/u/a b.txt', '/tmp/c.pdf']});
eq('gnome-copied-files cut',
    C.parseFileList('cut\nfile:///tmp/x'),
    {action: 'cut', files: ['/tmp/x']});
eq('uri-list CRLF + comment + trailing CRLF',
    C.parseFileList('# comment\r\nfile:///tmp/%C3%BC.txt\r\nhttps://example.org/y\r\n'),
    {action: null, files: ['/tmp/ü.txt', 'https://example.org/y']});
eq('a file literally named copy is not an action after the first entry',
    C.parseFileList('file:///a\ncopy'),
    {action: null, files: ['/a', 'copy']});
eq('empty payload', C.parseFileList(''), {action: null, files: []});

// truncateText — counts in characters (code points), not bytes
eq('short text untouched', C.truncateText('hello'), {shown: 'hello', hidden: 0, total: 5});
eq('char cut', C.truncateText('abcdef', 4, 99), {shown: 'abcd', hidden: 2, total: 6});
eq('line cut', C.truncateText('1\n2\n3\n4', 99, 2), {shown: '1\n2', hidden: 4, total: 7});
eq('emoji counted as one char', C.truncateText('😀😀😀', 2, 99), {shown: '😀😀', hidden: 1, total: 3});

// fitSize — fit inside, keep aspect, never upscale
eq('large wide image', C.fitSize(3840, 1080, 380, 260), [380, 107]);
eq('large tall image', C.fitSize(1000, 4000, 380, 260), [65, 260]);
eq('small image not upscaled', C.fitSize(16, 16, 380, 260), [16, 16]);
eq('degenerate stays >= 1', C.fitSize(10000, 1, 380, 260), [380, 1]);

eq('bytes', [C.formatBytes(512), C.formatBytes(2048), C.formatBytes(5 * 1024 * 1024)], ['512 B', '2.0 KB', '5.0 MB']);

eq('remaining: rounded up', [30, 1.01, 1, 0].map(m => C.formatRemaining(m * 60000)),
    ['clears in 30 min', 'clears in 2 min', 'clears in under 1 min', 'clears in under 1 min']);
eq('choices', [0, 30].map(C.formatChoice), ['Off', 'after 30 min']);

// history
const B = t => new GLib.Bytes(new TextEncoder().encode(t));
const h = new History();
const put = (t, at, size = 2) => h.add({mime: 'text/plain', bytes: B(t), label: t, at}, size);
const list = () => h.earlier().map(e => e.label);
put('a', 1); put('b', 2);
eq('current one is not listed as earlier', list(), ['a']);
put('a', 3);
eq('same content moves up instead of doubling', list(), ['b']);
put('c', 4); put('d', 5);
eq('only SIZE earlier ones kept', list(), ['c', 'a']);
h.noCurrent();
eq('clipboard emptied: the last one can be brought back', list(), ['d', 'c', 'a']);
h.expire(13, 9);
eq('expire: older than the limit goes', list(), ['d']);
h.expire(14, 9);
eq('expire: exactly the limit goes', list(), []);
put('x', 1); put('y', 2); h.trim(0); h.noCurrent();
eq('size 0 keeps nothing, not even the current one', list(), []);
eq('password managers are not remembered', C.historyMime(['text/plain', 'x-kde-passwordManagerHint']), null);
eq('history reads files before text', C.historyMime(nautilus), 'x-special/gnome-copied-files');
eq('label: one line, cut', C.historyLabel('text/plain', 9, `  a\n b${'x'.repeat(60)}`), `a b${'x'.repeat(41)}…`);
eq('label: files', C.historyLabel('text/uri-list', 9, 'file:///t/a.txt\nfile:///t/b.txt'), '2 files · a.txt …');

print(failures ? `\n${failures} FAILED` : '\nall passed');
imports.system.exit(failures ? 1 : 0);
