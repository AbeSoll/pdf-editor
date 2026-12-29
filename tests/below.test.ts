// When a paragraph gets longer, what stands below it makes room by itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Done, Editor } from '../src/engine/editor.ts';
import { annotsOf, rectOf } from '../src/engine/notes/annots.ts';
import { dark, makePdf, open, wordsOf } from './kit.ts';

const text = (x: number, y: number, words: string[], size = 12, lead = 14): string => `BT /F1 ${size} Tf ${lead} TL ${x} ${y} Td ${words.map((w) => `(${w}) Tj T*`).join(' ')} ET\n`;
const pageId = (ed: Editor, no = 0): number => ed.info().pages[no].id;
const find = (ed: Editor, label: string, no = 0) => { const t = ed.things(pageId(ed, no)).find((x) => x.kind === 'text' && x.label.startsWith(label)); assert.ok(t, `“${label}” is on page ${no + 1}`); return t; };
/** How far down something stands. */
const top = (ed: Editor, label: string, no = 0): number => { const { corners: c } = find(ed, label, no); return Math.min(c[1], c[3], c[5], c[7]); };
/** Types at the end of a text. */
async function typeAt(ed: Editor, label: string, words: string, push = true): Promise<Done> {
  const t = find(ed, label), c = t.corners;
  await ed.textOpen(pageId(ed), t.id, c[4] - 1, c[5] - 1, 'letter', push);
  await ed.textRun([{ do: 'move', to: 'bottom', extend: false }, { do: 'insert', text: words }], 1);
  return ed.textClose();
}
const near = (a: number, b: number, what: string): void => assert.ok(Math.abs(a - b) < 0.6, `${what}: ${a.toFixed(1)} should be ${b.toFixed(1)}`);

const LETTER = text(40, 260, ['The first paragraph', 'has two lines.']) + text(40, 210, ['The second paragraph.']) + '0.8 0.2 0.1 rg 300 150 50 30 re f 0 g\n' + text(190, 14, ['1'], 9);

test('what stands below goes down, the page number stays, and one Undo puts it all back', async () => {
  const ed = open(makePdf([LETTER])), was = top(ed, 'The second'), box = [302, 122, 348, 148];
  assert.ok(dark(ed, 0, box) > 0.9);
  await typeAt(ed, 'The first', '\nOne more line\nand another one');
  near(top(ed, 'The second'), was + 28, 'the second paragraph');
  near(top(ed, '1'), top(open(makePdf([LETTER])), '1'), 'the page number');
  assert.ok(dark(ed, 0, [302, 150, 348, 176]) > 0.9 && dark(ed, 0, [302, 122, 348, 146]) === 0, 'the red box went down too');
  assert.equal(ed.info().pages.length, 1);
  assert.match(wordsOf(ed.save()), /has two lines\. One more line and another one The second paragraph\./);
  ed.undo();
  near(top(ed, 'The second'), was, 'after Undo');
  assert.equal(ed.info().changed, false);
});

test('while typing it is shown at once, and taking lines away brings it back', async () => {
  const ed = open(makePdf([LETTER])), t = find(ed, 'The first'), c = t.corners;
  await ed.textOpen(pageId(ed), t.id, c[4] - 1, c[5] - 1);
  const ink = (): number => { const p = ed.textBase(2)!; let low = 0; for (let y = 0; y < 220; y++) for (let x = 80; x < 300; x++) if (p.data[(y * p.width + x) * 4] < 128) low = y / 2; return low; };
  const start = ink();
  const a = await ed.textRun([{ do: 'move', to: 'bottom', extend: false }, { do: 'insert', text: '\nMore' }], 1);
  assert.ok(a.below.step > 0);
  near(ink(), start + 14, 'one line more');
  await ed.textRun(Array.from({ length: 5 }, () => ({ do: 'delete', unit: 'back' }) as const), 1);
  near(ink(), start, 'and without it');
  ed.textClose(false);
});

test('it can be switched off', async () => {
  const ed = open(makePdf([LETTER])), was = top(ed, 'The second');
  await typeAt(ed, 'The first', '\nMore\nand more', false);
  near(top(ed, 'The second'), was, 'the second paragraph');
});

test('the other column of a page stays where it is', async () => {
  const lines = (n: number, w: string): string[] => Array.from({ length: n }, (_, i) => `${w} line ${i + 1} of running text`);
  const ed = open(makePdf([text(30, 270, lines(4, 'Left'), 9, 11) + text(30, 215, lines(5, 'Lower'), 9, 11) + text(220, 270, lines(6, 'Right'), 9, 11) + text(220, 192, lines(5, 'Other'), 9, 11)]));
  const lower = top(ed, 'Lower'), other = top(ed, 'Other');
  await typeAt(ed, 'Left', '\nNew\nNew');
  near(top(ed, 'Lower'), lower + 22, 'below it');
  near(top(ed, 'Other'), other, 'in the other column');
});

// Two columns and three rows, with lines around every cell.
const TABLE = `0.6 w ${[260, 235, 210, 185].map((y) => `40 ${y} m 340 ${y} l S`).join(' ')} ${[40, 140, 340].map((x) => `${x} 260 m ${x} 185 l S`).join(' ')}\n`
  + ['Apples', 'Pears', 'Plums'].map((w, i) => text(46, 244 - i * 25, [w], 10) + text(146, 244 - i * 25, [`${w} cost ${i + 2} each`], 10)).join('') + text(40, 160, ['Below the table'], 10);

test('a row of a table gets higher, and its rows stay together', async () => {
  const ed = open(makePdf([TABLE])), y = (l: string): number => top(ed, l), was = [y('Apples cost'), y('Pears'), y('Pears cost'), y('Plums cost'), y('Below')];
  await typeAt(ed, 'Apples', '\nand more\nand more');
  const by = y('Pears') - was[1];
  assert.ok(by > 15, `went down by ${by}`);
  near(y('Apples cost'), was[0], 'the cell next to it');
  near(y('Pears cost') - was[2], by, 'the next row'); near(y('Plums cost') - was[3], by, 'the last row'); near(y('Below') - was[4], by, 'below the table');
  // The line under the row went down, and the upright ones got longer.
  assert.ok(dark(ed, 0, [200, 64, 300, 66.5]) < 0.05 && dark(ed, 0, [200, 64 + by, 300, 66.5 + by]) > 0.15);
  assert.ok(dark(ed, 0, [139, 100, 141, 114 + by]) > 0.2);
});

test('long text wraps inside its cell', async () => {
  const ed = open(makePdf([TABLE]));
  await typeAt(ed, 'Pears', ' and a lot of other fruit from the garden');
  const c = find(ed, 'Pears').corners;
  assert.ok(Math.max(c[2], c[4]) <= 141, `ends at ${Math.max(c[2], c[4])}`);
  assert.ok(top(ed, 'Plums') > 85 + 20);
});

test('a box around the text gets longer', async () => {
  const ed = open(makePdf(['1 w 30 200 200 60 re S\n' + text(40, 240, ['In a box'], 12) + text(40, 170, ['Under the box'], 12)])), was = top(ed, 'Under'), edge = (y: number): number => dark(ed, 0, [100, y - 1, 200, y + 1]);
  assert.ok(edge(100) > 0.3);
  await typeAt(ed, 'In a box', '\none\ntwo\nthree\nfour');
  const by = top(ed, 'Under') - was;
  assert.ok(by > 20);
  assert.ok(edge(100) < 0.05 && edge(100 + by) > 0.3, 'its lower edge went along');
  assert.ok(edge(40) > 0.3, 'its upper edge did not');
});

const FORM = { catalog: '/AcroForm<</Fields[4 0 R]/DA(/F1 12 Tf 0 g)/DR<</Font<</F1 3 0 R>>>>>>', page: '/Annots[4 0 R 5 0 R]', objects: ['<</Type/Annot/Subtype/Widget/FT/Tx/T(name)/Rect[40 180 160 200]/F 4>>', '<</Type/Annot/Subtype/Link/Rect[38 206 160 224]/Border[0 0 0]/A<</S/URI/URI(https://example.com)>>>>'] };

test('boxes to fill in and links go along', async () => {
  const ed = open(makePdf([LETTER], FORM)), y = (): number => ed.fields(pageId(ed))[0].corners[1], was = y();
  await typeAt(ed, 'The first', '\nMore');
  near(y(), was + 14, 'the box');
  const { doc } = open(ed.save()), link = annotsOf(doc, doc.page(doc.state.pages[0].num)).find((a) => a.type === 'Link')!;
  assert.deepEqual(rectOf(doc, link.dict)!.map(Math.round), [38, 192, 160, 210]);
});

test('what does not fit goes onto a new page, and nothing gets lost', async () => {
  const words = Array.from({ length: 12 }, (_, i) => `Line number ${i + 1}`), ed = open(makePdf([text(40, 270, ['Start here']) + text(40, 240, words, 12, 17) + text(190, 14, ['1'], 9), HELLO])), before = wordsOf(ed.save());
  const done = await typeAt(ed, 'Start here', '\nNew one\nNew two\nNew three\nNew four');
  assert.equal(done.more, 1);
  assert.equal(ed.info().pages.length, 3);
  const saved = ed.save(), one = wordsOf(saved, 0), two = wordsOf(saved, 1);
  assert.match(one, /^Start here New one New two New three New four Line number 1 .* 1$/);
  assert.match(two, /^Line number \d+ .*Line number 12$/);
  assert.equal(`${one.replace(/ New \w+/g, '').replace(/ 1$/, '')} ${two} 1`, before);
  assert.match(wordsOf(saved, 2), /Hello/);
  ed.undo();
  assert.equal(ed.info().pages.length, 2);
  assert.equal(wordsOf(ed.save()), before);
});
const HELLO = text(40, 200, ['Hello']);

test('a text longer than the page runs on over new pages', async () => {
  const ed = open(makePdf([text(40, 270, ['Start here']) + text(190, 14, ['7'], 9)])), all = Array.from({ length: 50 }, (_, i) => `row${i + 1}`);
  const done = await typeAt(ed, 'Start here', `\n${all.join('\n')}`), saved = ed.save(), pages = Array.from({ length: 1 + done.more! }, (_, i) => wordsOf(saved, i));
  assert.ok(done.more! >= 2);
  assert.match(pages[0], / 7$/);
  assert.equal(pages.join(' ').replace(' 7 ', ' '), `Start here ${all.join(' ')}`);
});

test('typing where nothing has to move needs no new picture of the page', async () => {
  const ed = open(makePdf([LETTER])), t = find(ed, 'The second'), c = t.corners;
  await ed.textOpen(pageId(ed), t.id, c[4] - 1, c[5] - 1);
  const one = await ed.textRun([{ do: 'move', to: 'bottom', extend: false }, { do: 'insert', text: ' Hi' }], 1);
  assert.equal(one.below.step, 0);
  ed.textClose(false);
});

test('small print at the end of the page grows upwards when there is no room below it', async () => {
  const ed = open(makePdf([text(40, 260, ['The first paragraph']) + text(40, 12, ['www.example.com'], 8, 10)])), was = top(ed, 'www');
  const done = await typeAt(ed, 'www', '\nOne more\nand more');
  assert.ok(!done.more);
  const by = was - top(ed, 'www');
  assert.ok(by > 11 && by < 20, `went up by ${by}`);
  assert.match(wordsOf(ed.save()), /www\.example\.com One more and more/);
  assert.ok(Math.max(...find(ed, 'www').corners) < 300);
});

test('small print in a coloured band: the band stays, also when the text gets too long for it', async () => {
  const band = '0.1 0.5 0.4 rg 0 0 400 30 re f 1 g\n', ed = open(makePdf([text(40, 260, ['The first paragraph']) + band + text(40, 16, ['www.example.com'], 8, 10)]));
  assert.ok(dark(ed, 0, [250, 275, 390, 295]) > 0.9);
  const t = find(ed, 'www'), c = t.corners;
  await ed.textOpen(pageId(ed), t.id, c[4] - 1, c[5] - 1);
  const ui = (await ed.textRun([{ do: 'move', to: 'bottom', extend: false }, { do: 'insert', text: '\nOne\nTwo\nThree\nFour' }], 1))!, base = ed.textBase(1)!;
  assert.ok(ui.below.full);
  assert.ok(base.data[(285 * base.width + 300) * 4] < 60, 'the band is there while typing');
  const { more } = ed.textClose(), saved = ed.save();
  assert.equal(more, 1);
  assert.ok(dark(ed, 0, [250, 275, 390, 295]) > 0.9);
  assert.match(wordsOf(saved, 0), /www\.example\.com One/);
  assert.equal(`${wordsOf(saved, 0)} ${wordsOf(saved, 1)}`, 'The first paragraph www.example.com One Two Three Four');
});
