// The bar under the title: it always shows what can be done with what is selected.
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowDown, ArrowDownFromLine, ArrowUp, Bold, BringToFront, Check, Copy, FileDown, ImageUp, Italic, Pencil, RotateCcw, RotateCw, SendToBack, Strikethrough, Trash2, Underline } from 'lucide-react';
import type { Align } from '../engine/text/model.ts';
import type { FamilyId } from '../engine/fonts/library.ts';
import type { ShapeKind } from '../engine/content/add.ts';
import { pickFiles } from './files.ts';
import { boxOfCorners } from './hit.ts';
import { keys } from './Keys.tsx';
import { arrangePicked, copyPages, deletePages, duplicatePicked, endText, get, movePicked, pickedThings, recolorPicked, removePicked, replacePicture, savePages, set, setPush, shiftPages, startText, styleText, turnPages, type, useApp } from './store.ts';
import { ColorPick, MARKERS, Pick, Stepper, Tool } from './ui.tsx';

const OURS: [string, string][] = [['sans', 'Arial'], ['serif', 'Times New Roman'], ['humanist', 'Calibri'], ['book', 'Cambria'], ['mono', 'Courier New'], ['hand', 'Handwriting'], ['script', 'Elegant script'], ['pen', 'Pen']];
const SHAPES: [ShapeKind, string][] = [['rect', 'Box'], ['ellipse', 'Circle'], ['line', 'Line'], ['arrow', 'Arrow'], ['tick', 'Tick mark'], ['cross', 'Cross mark'], ['dot', 'Dot']];

export function Options() {
  const tool = useApp((s) => s.tool), text = useApp((s) => s.text), picked = useApp((s) => s.picked), readOnly = useApp((s) => s.readOnly), pages = useApp((s) => s.panel && s.pagesPicked.length > 0);
  const form = useApp((s) => !!s.doc && !!s.fields[s.doc.pages[s.current]?.rev]?.length);
  useApp((s) => s.things);
  if (readOnly) return <div className="options"><p className="hint">You can look at this file, but it is locked against changes.</p></div>;
  if (text) return <TextOptions />;
  if (picked) return <ThingOptions />;
  if (pages) return <PageOptions />;
  if (tool === 'draw') return <PenOptions />;
  if (tool === 'highlight') return <MarkerOptions />;
  if (tool === 'shape') return <ShapeOptions />;
  const hint = { edit: form ? 'Click a blue box to fill it in. Click any other words, picture or shape to change it.' : 'Click any words to change them. Click a picture or shape to move, resize or delete it.', text: 'Click where the new text should go, then type.', erase: 'Drag a box around what should disappear. It is really removed, not just covered.' }[tool];
  return <div className="options"><p className="hint">{hint}</p>{tool !== 'edit' && <Done />}</div>;
}

function FontPick({ value }: { value: string | null }) {
  const fonts = useApp((s) => s.fonts), names = OURS.map(([, n]) => n), own = fonts.filter((f) => !names.includes(f)), known = value && (names.includes(value) || own.includes(value));
  return (
    <span className="pick font">
      <select id="font" aria-label="Font" title="Font" value={value ?? ''} onChange={(e) => { const v = e.target.value, ours = OURS.find(([, n]) => n === v), inFile = own.includes(v); styleText({ family: ours && !inFile ? (ours[0] as FamilyId) : { name: v } }); keys.focus(); }}>
        {!known && <option value={value ?? ''}>{value ?? 'Mixed fonts'}</option>}
        {own.length > 0 && <optgroup label="Used in this file">{own.map((f) => <option key={f} value={f}>{f}</option>)}</optgroup>}
        <optgroup label="Other fonts">{OURS.map(([id, n]) => <option key={id} value={n}>{n}</option>)}</optgroup>
      </select>
    </span>
  );
}

function TextOptions() {
  const t = useApp((s) => s.text)!, push = useApp((s) => s.push), l = t.look, stay = { onMouseDown: (e: React.MouseEvent) => e.preventDefault() };
  const align = (a: Align): void => type({ do: 'align', align: a });
  return (
    <div className="options" role="toolbar" aria-label="Text">
      <FontPick value={l.family} />
      <Stepper label="Text size" value={l.size} least={2} most={400} onSet={(size) => { styleText({ size }); }} />
      <span className="group">
        <Tool icon={<Bold size={18} />} label="Bold" on={!!l.bold} {...stay} onClick={() => styleText({ bold: !l.bold })} />
        <Tool icon={<Italic size={18} />} label="Italic" on={!!l.italic} {...stay} onClick={() => styleText({ italic: !l.italic })} />
        <Tool icon={<Underline size={18} />} label="Underline" on={!!l.under} {...stay} onClick={() => styleText({ under: !l.under })} />
        <Tool icon={<Strikethrough size={18} />} label="Strike through" on={!!l.strike} {...stay} onClick={() => styleText({ strike: !l.strike })} />
      </span>
      <ColorPick label="Colour" value={l.color} onPick={(c) => { if (c !== null) styleText({ color: c }); }} />
      <span className="group">
        {([['left', AlignLeft, 'Left'], ['center', AlignCenter, 'Middle'], ['right', AlignRight, 'Right'], ['justify', AlignJustify, 'Both sides straight']] as const).map(([a, Icon, name]) => <Tool key={a} icon={<Icon size={18} />} label={name} on={l.align === a} {...stay} onClick={() => align(a)} />)}
      </span>
      <Pick label="Space between lines" value={Math.round(l.lead * 100) / 100} list={[[1, 'Lines 1.0'], [1.15, 'Lines 1.15'], [1.2, 'Lines 1.2'], [1.5, 'Lines 1.5'], [2, 'Lines 2.0']]} other={(v) => `Lines ${v}`} onPick={(lead) => { type({ do: 'spacing', lead }); keys.focus(); }} className="lines" />
      {t.thing && <Tool icon={<ArrowDownFromLine size={18} />} label="Things below move down by themselves" on={push} {...stay} onClick={() => setPush(!push)} />}
      <span className="end">
        <Tool icon={<Trash2 size={18} />} label="Delete this text" className="danger" {...stay} onClick={() => { type({ do: 'all' }, { do: 'delete', unit: 'back' }); void endText(); }} />
        <Tool text icon={<Check size={18} />} label="Done" className="strong" onClick={() => void endText()} />
      </span>
    </div>
  );
}

function ThingOptions() {
  const list = pickedThings(), kinds = new Set(list.map((t) => t.kind)), one = list.length === 1 ? list[0] : null, shapes = kinds.size === 1 && kinds.has('shape'), texts = kinds.size === 1 && kinds.has('text');
  const same = <T,>(f: (t: (typeof list)[number]) => T | null): T | null => (list.length && list.every((t) => f(t) === f(list[0])) ? f(list[0]) : null);
  const turn = (): void => { const b = list.map((t) => boxOfCorners(t.corners)), cx = (Math.min(...b.map((v) => v[0])) + Math.max(...b.map((v) => v[2]))) / 2, cy = (Math.min(...b.map((v) => v[1])) + Math.max(...b.map((v) => v[3]))) / 2; void movePicked([0, 1, -1, 0, cx + cy, cy - cx]); };
  return (
    <div className="options" role="toolbar" aria-label="Selected">
      <p className="what">{list.length === 0 ? '' : list.length > 1 ? `${list.length} things` : { text: 'Text', image: 'Picture', shape: 'Drawing' }[list[0].kind]}</p>
      {one?.editable && <Tool text icon={<Pencil size={18} />} label="Change words" onClick={() => { const b = boxOfCorners(one.corners), p = get().picked; if (p) { keys.focus(); void startText(p.page, one.id, b[2], b[3]); } }} />}
      {texts && <>
        <ColorPick label="Colour" value={same((t) => t.fill)} onPick={(c) => { if (c !== null) styleText({ color: c }); }} />
        <span className="group"><Tool icon={<span className="aa small">A</span>} label="Smaller text" onClick={() => styleText({ scale: 1 / 1.1 })} /><Tool icon={<span className="aa">A</span>} label="Bigger text" onClick={() => styleText({ scale: 1.1 })} /></span>
      </>}
      {shapes && <>
        {same((t) => (t.stroke === null ? null : 1)) && <><ColorPick label="Line" value={same((t) => t.stroke)} onPick={(c) => { if (c !== null) void recolorPicked({ stroke: c }); }} /><Stepper label="Line thickness" value={same((t) => (t.width === null ? null : Math.round(t.width * 10) / 10))} least={0.1} most={100} step={0.5} onSet={(width) => void recolorPicked({ width })} /></>}
        {same((t) => (t.fill === null ? null : 1)) && <ColorPick label="Inside" value={same((t) => t.fill)} onPick={(c) => { if (c !== null) void recolorPicked({ fill: c }); }} />}
      </>}
      {one?.kind === 'image' && <Tool text icon={<ImageUp size={18} />} label="Replace" onClick={() => void pickFiles('image/*').then(([f]) => { if (f) void replacePicture(f); })} />}
      <span className="group">
        <Tool icon={<RotateCw size={18} />} label="Turn a quarter" onClick={turn} />
        <Tool icon={<Copy size={18} />} label="Make a copy" onClick={() => void duplicatePicked()} />
        <Tool icon={<BringToFront size={18} />} label="Bring to front" onClick={() => void arrangePicked('front')} />
        <Tool icon={<SendToBack size={18} />} label="Send to back" onClick={() => void arrangePicked('back')} />
      </span>
      <span className="end"><Tool text icon={<Trash2 size={18} />} label="Delete" className="danger" onClick={() => void removePicked()} /></span>
    </div>
  );
}

/** Pages picked in the list at the side. */
function PageOptions() {
  const ids = useApp((s) => s.pagesPicked), all = useApp((s) => s.doc!.pages), at = all.map((p, i) => (ids.includes(p.id) ? i : -1)).filter((i) => i >= 0);
  return (
    <div className="options" role="toolbar" aria-label="Pages">
      <p className="what">{ids.length > 1 ? `${ids.length} pages` : `Page ${at[0] + 1}`}</p>
      <span className="group">
        <Tool icon={<RotateCcw size={18} />} label="Turn left" onClick={() => void turnPages(ids, -90)} />
        <Tool icon={<RotateCw size={18} />} label="Turn right" onClick={() => void turnPages(ids, 90)} />
      </span>
      <span className="group">
        <Tool icon={<ArrowUp size={18} />} label="Move up" disabled={at[0] === 0} onClick={() => void shiftPages(ids, -1)} />
        <Tool icon={<ArrowDown size={18} />} label="Move down" disabled={at.at(-1) === all.length - 1} onClick={() => void shiftPages(ids, 1)} />
      </span>
      <Tool text icon={<Copy size={18} />} label="Make a copy" onClick={() => void copyPages(ids)} />
      <Tool text icon={<FileDown size={18} />} label="Save as a new file" onClick={() => void savePages(ids)} />
      <span className="end"><Tool text icon={<Trash2 size={18} />} label="Delete" className="danger" disabled={ids.length >= all.length} onClick={() => void deletePages(ids)} /></span>
    </div>
  );
}

const Done = () => <span className="end"><Tool text icon={<Check size={18} />} label="Done" className="strong" onClick={() => set({ tool: 'edit' })} /></span>;

function PenOptions() {
  const pen = useApp((s) => s.pen);
  return <div className="options"><p className="hint short">Draw on the page.</p><ColorPick label="Colour" value={pen.color} onPick={(c) => { if (c !== null) set({ pen: { ...pen, color: c } }); }} /><Pick label="Pen thickness" value={pen.width} list={[[1, 'Fine'], [2, 'Normal'], [4, 'Thick'], [8, 'Very thick']]} onPick={(width) => set({ pen: { ...pen, width } })} /><Done /></div>;
}
function MarkerOptions() {
  const c = useApp((s) => s.marker);
  return <div className="options"><p className="hint short">Drag over words to mark them.</p><ColorPick label="Colour" value={c} list={MARKERS} onPick={(marker) => { if (marker !== null) set({ marker }); }} /><Done /></div>;
}
function ShapeOptions() {
  const s = useApp((x) => x.shape), put = (p: Partial<typeof s>): void => set({ shape: { ...s, ...p } }), filled = s.kind === 'rect' || s.kind === 'ellipse', mark = s.kind === 'tick' || s.kind === 'cross' || s.kind === 'dot';
  return (
    <div className="options">
      <Pick label="Shape" value={s.kind} list={SHAPES} onPick={(kind) => put({ kind })} />
      <ColorPick label={filled ? 'Line' : 'Colour'} value={s.color} onPick={(color) => { if (color !== null) put({ color }); }} />
      {filled && <ColorPick label="Inside" none="Empty" value={s.fill} onPick={(fill) => put({ fill })} />}
      {!mark && <Pick label="Line thickness" value={s.width} list={[[1, 'Fine'], [2, 'Normal'], [4, 'Thick'], [8, 'Very thick']]} onPick={(width) => put({ width })} />}
      <p className="hint short">{mark ? 'Click where it should go.' : 'Drag on the page to draw it.'}</p>
      <Done />
    </div>
  );
}
