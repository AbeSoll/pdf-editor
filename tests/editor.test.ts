import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Editor } from '../src/engine/editor.ts';
import { dark, makePdf, open, wordsOf } from './kit.ts';

const HELLO = 'BT /F1 20 Tf 40 240 Td (Hello garden) Tj ET\nBT /F1 12 Tf 40 200 Td (Bring a cake) Tj 0 -16 Td (and some lemonade) Tj ET\n0.8 0.2 0.1 rg 300 60 50 40 re f';
const first = (ed: Editor): number => ed.info().pages[0].id;
const labels = (ed: Editor, id = first(ed)): string[] => ed.things(id).filter((t) => t.kind === 'text').map((t) => t.label);

async function change(ed: Editor, label: string, words: string): Promise<void> {
  const id = first(ed), t = ed.things(id).find((x) => x.label.startsWith(label))!;
  await ed.textOpen(id, t.id, t.corners[0] + 1, t.corners[1] + 1);
  await ed.textRun([{ do: 'all' }, { do: 'insert', text: words }], 1);
  ed.textClose();
}

test('words can be changed, and other programs read the new ones', async () => {
  const ed = open(makePdf([HELLO]));
  await change(ed, 'Hello garden', 'Good morning');
  const words = wordsOf(ed.save());
  assert.match(words, /Good morning/);
  assert.doesNotMatch(words, /Hello garden/);
  assert.match(words, /Bring a cake and some lemonade/);
});

test('undo and redo go back and forth', async () => {
  const ed = open(makePdf([HELLO]));
  await change(ed, 'Hello garden', 'Good morning');
  assert.equal(ed.info().undo, 'Edit text');
  ed.undo();
  assert.ok(labels(ed).includes('Hello garden'));
  assert.equal(ed.info().changed, false);
  ed.redo();
  assert.ok(labels(ed).includes('Good morning'));
});

test('letters the font does not have come from another font', async () => {
  const ed = open(makePdf([HELLO]));
  await change(ed, 'Hello garden', 'Žluťoučký Привет ✓');
  assert.match(wordsOf(ed.save()), /Žluťoučký Привет ✓/);
});

test('a shape can be moved and deleted', () => {
  const ed = open(makePdf([HELLO])), id = first(ed), shape = ed.things(id).find((t) => t.kind === 'shape')!;
  assert.ok(dark(ed, 0, [305, 205, 345, 235]) > 0.95);
  const { picked } = ed.moveThings(id, [shape.id], [1, 0, 0, 1, -200, 0]);
  assert.ok(dark(ed, 0, [105, 205, 145, 235]) > 0.95);
  assert.equal(dark(ed, 0, [305, 205, 345, 235]), 0);
  ed.deleteThings(id, picked);
  assert.equal(dark(ed, 0, [105, 205, 145, 235]), 0);
});

test('a copy is a thing of its own', () => {
  const ed = open(makePdf([HELLO])), id = first(ed), shapes = () => ed.things(id).filter((t) => t.kind === 'shape');
  ed.copyThings(id, [shapes()[0].id]);
  const { picked } = ed.pasteThings(id);
  assert.equal(shapes().length, 2);
  ed.deleteThings(id, picked);
  assert.equal(shapes().length, 1);
  assert.ok(dark(ed, 0, [305, 205, 345, 235]) > 0.95);
});

test('a long word does not get broken in a narrow block', async () => {
  const ed = open(makePdf(['BT /F1 12 Tf 40 240 Td (Unit) Tj 0 -14 Td (price) Tj ET']));
  await change(ed, 'Unit', 'Quantity price');
  assert.match(wordsOf(ed.save()), /^Quantity price$/);
});

test('erased words are really gone from the file', async () => {
  const ed = open(makePdf([HELLO]));
  await ed.erase(first(ed), [30, 40, 220, 66]);
  assert.doesNotMatch(wordsOf(ed.save()), /Hello|garden/);
  assert.match(wordsOf(ed.save()), /Bring a cake/);
});

test('words are found across lines and replaced everywhere', async () => {
  const ed = open(makePdf([HELLO, HELLO])), ids = ed.info().pages.map((p) => p.id);
  assert.equal(ed.findOn(ids[0], 'CAKE AND', false).length, 1);
  assert.equal(ed.findOn(ids[0], 'CAKE AND', true).length, 0);
  assert.equal(ed.findOn(ids[0], 'cake and', false)[0].areas.length, 2);
  const r = await ed.replaceFound(ids, 'lemonade', 'fresh orange juice', false, null);
  assert.equal(r.done, 2);
  const file = ed.save();
  for (const page of [0, 1]) { assert.match(wordsOf(file, page), /fresh orange juice/); assert.doesNotMatch(wordsOf(file, page), /lemonade/); }
  ed.undo();
  assert.match(wordsOf(ed.save(), 1), /lemonade/);
});

test('pages can be moved, copied, turned, deleted and added', () => {
  const page = (n: number): string => `BT /F1 20 Tf 40 240 Td (Page ${n}) Tj ET`, ed = open(makePdf([page(1), page(2), page(3)])), [a, b, c] = ed.info().pages.map((p) => p.id);
  const order = (): string[] => { const f = ed.save(); return ed.info().pages.map((_, i) => wordsOf(f, i)); };
  ed.movePages([c], a);
  assert.deepEqual(order(), ['Page 3', 'Page 1', 'Page 2']);
  ed.copyPages([a]);
  assert.deepEqual(order(), ['Page 3', 'Page 1', 'Page 1', 'Page 2']);
  ed.deletePages([b, c]);
  assert.deepEqual(order(), ['Page 1', 'Page 1']);
  ed.turnPages([a], 90);
  assert.deepEqual(ed.info().pages.map((p) => [p.width, p.height]), [[300, 400], [400, 300]]);
  ed.addBlank(a);
  assert.deepEqual(order(), ['Page 1', '', 'Page 1']);
  const added = ed.addPdf(makePdf([page(9)]), '', ed.info().pages[2].id);
  assert.ok(added.ok);
  assert.deepEqual(order(), ['Page 1', '', 'Page 1', 'Page 9']);
});

const FORM = {
  catalog: '/AcroForm<</Fields[4 0 R 5 0 R 6 0 R]/DA(/Helv 0 Tf 0 g)/DR<</Font<</Helv 3 0 R>>>>>>', page: '/Annots[4 0 R 5 0 R 6 0 R]',
  objects: [
    '<</Type/Annot/Subtype/Widget/FT/Tx/T(name)/Rect[40 100 200 120]/F 4>>',
    '<</Type/Annot/Subtype/Widget/FT/Btn/T(cake)/Rect[220 100 240 120]/F 4>>',
    '<</Type/Annot/Subtype/Widget/FT/Ch/Ff 131072/T(size)/Opt[[(s) (Small)][(b) (Very big)]]/Rect[260 100 380 120]/F 4>>',
  ],
};
test('forms can be filled in', async () => {
  const ed = open(makePdf([HELLO], FORM)), id = first(ed), [name, cake, size] = ed.fields(id);
  assert.deepEqual([name.kind, cake.kind, size.kind], ['text', 'tick', 'choice']);
  assert.deepEqual(name.corners, [40, 180, 200, 180, 200, 200, 40, 200]);
  assert.equal(dark(ed, 0, [40, 180, 200, 200]), 0);
  await ed.fill(id, name.id, 'Maria Lopez');
  await ed.fill(id, cake.id, true);
  await ed.fill(id, size.id, 'b');
  for (const box of [[40, 180, 200, 200], [220, 180, 240, 200], [260, 180, 380, 200]]) assert.ok(dark(ed, 0, box) > 0.02);
  const again = open(ed.save());
  assert.deepEqual(again.fields(first(again)).map((f) => (f.kind === 'tick' ? f.on : f.value)), ['Maria Lopez', true, 'b']);
  await ed.fill(id, cake.id, false);
  assert.equal(dark(ed, 0, [220, 180, 240, 200]), 0);
});

test('a damaged file is repaired, and rubbish is refused', () => {
  const good = makePdf([HELLO]), text = Buffer.from(good).toString('latin1'), ed = open(Uint8Array.from(text.replace(/xref[\s\S]*$/, ''), (c) => c.charCodeAt(0)));
  assert.ok(labels(ed).includes('Hello garden'));
  assert.throws(() => open(new Uint8Array([1, 2, 3])), /damaged/);
});
