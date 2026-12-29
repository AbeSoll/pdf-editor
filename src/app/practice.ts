// The practice page: a small PDF made on the spot, so there is something to try straight away.
import { zlibSync } from 'fflate';

const W = 595, H = 842;
/** The boxes to fill in: name, guests, cake, parking. */
const FIELDS = [[90, 581, 280, 601], [350, 581, 410, 601], [56, 620, 70, 634], [206, 620, 220, 634]];
const bytes = (s: string): Uint8Array => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return b; };
const esc = (s: string): string => s.replace(/[\\()]/g, '\\$&');

/** A little picture: hills with a low sun. */
function hills(w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 3), mix = (a: number[], b: number[], t: number): number[] => a.map((v, i) => v + (b[i] - v) * t);
  const back = (x: number): number => 0.60 + 0.07 * Math.sin(x * 5 + 0.6) + 0.02 * Math.sin(x * 17), mid = (x: number): number => 0.72 + 0.06 * Math.sin(x * 4 + 2.4), front = (x: number): number => 0.86 + 0.05 * Math.sin(x * 3 + 4.6);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / w, v = y / h, d = Math.hypot((u - 0.68) * (w / h), v - 0.4), soft = (e: number): number => Math.max(0, Math.min(1, (v - e) * h * 0.8 + 0.5));
    let c = mix([104, 170, 205], [250, 224, 178], Math.min(1, v / 0.62));
    c = mix(c, [255, 246, 214], Math.max(0, 1 - d / 0.42) * 0.7);
    c = mix(c, [255, 252, 238], Math.max(0, Math.min(1, (0.115 - d) * h * 0.8 + 0.5)));
    c = mix(c, [120, 158, 150], soft(back(u))); c = mix(c, [74, 122, 104], soft(mid(u))); c = mix(c, [38, 84, 72], soft(front(u)));
    out.set(c, (y * w + x) * 3);
  }
  return out;
}

export function practicePdf(): Uint8Array {
  const t: string[] = [];
  const text = (font: string, size: number, x: number, y: number, s: string, color = '0 g'): void => { t.push(`BT ${color} /${font} ${size} Tf 1 0 0 1 ${x} ${H - y} Tm (${esc(s)}) Tj ET`); };
  const lines = (font: string, size: number, x: number, y: number, step: number, list: string[], color = '0 g'): void => { t.push(`BT ${color} /${font} ${size} Tf ${step} TL 1 0 0 1 ${x} ${H - y} Tm ${list.map((s, i) => `(${esc(s)}) ${i ? "'" : 'Tj'}`).join(' ')} ET`); };
  const ink = '0.07 0.13 0.17 rg', soft = '0.36 0.44 0.48 rg';

  text('F2', 30, 56, 92, 'Summer garden party', ink);
  lines('F1', 12, 56, 126, 17, [
    'This is a practice page, so you can change anything on it. Click on this sentence and',
    'type something else. The words around it make room by themselves, the way they do in',
    'a letter.',
  ], ink);
  // Picture with a caption next to it
  t.push(`q 226 0 0 141 56 ${H - 340} cm /Im1 Do Q`);
  text('F2', 16, 306, 216, 'Move the picture', ink);
  lines('F1', 11, 306, 236, 15.5, ['Drag it to another place. Pull a corner to', 'make it bigger or smaller, or press the', 'Delete key to take it away.'], ink);
  t.push(`q 0.96 0.72 0.2 rg 0.86 0.52 0.1 RG 2 w ${star(334, H - 312, 21, 9.5)} b Q`);
  lines('F1', 11, 366, 309, 15, ['Shapes work the same way,', 'and you can change their colour.'], ink);

  // Price list
  text('F2', 16, 56, 392, 'Price list', ink);
  const rows = [['Lemonade', '1.50'], ['Strawberry cake', '2.75'], ['Tomato plants, small', '3.00'], ['Garden tour with lunch', '12.50']];
  t.push(`q 0.87 0.945 0.97 rg 56 ${H - 424} 483 22 re f Q q 0.7 0.78 0.82 RG 0.75 w`);
  for (let i = 0; i <= rows.length; i++) t.push(`56 ${H - 424 - i * 24} m 539 ${H - 424 - i * 24} l S`);
  t.push('Q');
  text('F3', 11, 64, 417, 'What', ink); text('F3', 11, 498, 417, 'Price', ink);
  rows.forEach(([a, b], i) => { const y = 440 + i * 24; text('F1', 11, 64, y, a, ink); text('F1', 11, 531 - b.length * 6.118 + (b.includes('.') ? 3.06 : 0), y, b, ink); });

  // Form and signature
  text('F2', 16, 56, 566, 'Fill in and sign', ink);
  text('F1', 11, 56, 595, 'Name', ink); text('F1', 11, 306, 595, 'Guests', ink);
  text('F1', 11, 78, 631, 'I will bring a cake', ink); text('F1', 11, 228, 631, 'I need a parking space', ink);
  for (const [x0, y0, x1, y1] of FIELDS) t.push(`q 0.45 0.56 0.62 RG 0.75 w ${x0} ${H - y1} ${x1 - x0} ${y1 - y0} re S Q`);
  t.push(`q 0.36 0.44 0.48 RG 0.75 w 56 ${H - 700} m 280 ${H - 700} l S Q`);
  text('F1', 10, 56, 714, 'Sign here: press "Sign" and draw your name', soft);
  text('F1', 9, 56, 790, 'Your own files never leave your device. Everything happens right here.', soft);

  const w = 452, h = 282, photo = zlibSync(hills(w, h), { level: 9 });
  const objs: (string | [string, Uint8Array])[] = [
    '<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[9 0 R 10 0 R 11 0 R 12 0 R]/DA(/Helv 11 Tf 0 g)/DR<</Font<</Helv 4 0 R/ZaDb 8 0 R>>>>>>>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Resources<</Font<</F1 4 0 R/F2 5 0 R/F3 6 0 R>>/XObject<</Im1 7 0 R>>>>/Contents 13 0 R/Annots[9 0 R 10 0 R 11 0 R 12 0 R]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Times-Bold/Encoding/WinAnsiEncoding>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>',
    [`<</Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/Length ${photo.length}>>`, photo],
    '<</Type/Font/Subtype/Type1/BaseFont/ZapfDingbats>>',
    field('Name', FIELDS[0]), field('Guests', FIELDS[1]), tick('Cake', FIELDS[2]), tick('Parking', FIELDS[3]),
  ];
  const body = bytes(t.join('\n'));
  objs.push([`<</Length ${body.length}>>`, body]);

  const out: Uint8Array[] = [bytes('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')], at: number[] = [];
  let pos = out[0].length;
  const put = (b: Uint8Array): void => { out.push(b); pos += b.length; };
  objs.forEach((o, i) => {
    at.push(pos);
    if (typeof o === 'string') put(bytes(`${i + 1} 0 obj\n${o}\nendobj\n`));
    else { put(bytes(`${i + 1} 0 obj\n${o[0]}\nstream\n`)); put(o[1]); put(bytes('\nendstream\nendobj\n')); }
  });
  const start = pos;
  put(bytes(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`));
  const all = new Uint8Array(pos);
  let k = 0;
  for (const b of out) { all.set(b, k); k += b.length; }
  return all;
}

const rect = ([x0, y0, x1, y1]: number[]): string => `/Rect[${x0} ${H - y1} ${x1} ${H - y0}]`;
const field = (name: string, box: number[]): string => `<</Type/Annot/Subtype/Widget/FT/Tx/T(${name})${rect(box)}/F 4/P 3 0 R/DA(/Helv 11 Tf 0 g)>>`;
const tick = (name: string, box: number[]): string => `<</Type/Annot/Subtype/Widget/FT/Btn/T(${name})${rect(box)}/F 4/P 3 0 R/DA(/ZaDb 0 Tf 0 g)/MK<</CA(4)>>/V/Off/AS/Off>>`;

function star(cx: number, cy: number, r: number, inner: number): string {
  let s = '';
  for (let i = 0; i < 10; i++) { const a = (Math.PI * i) / 5 + Math.PI / 2, d = i % 2 ? inner : r; s += `${(cx + Math.cos(a) * d).toFixed(2)} ${(cy + Math.sin(a) * d).toFixed(2)} ${i ? 'l' : 'm'} `; }
  return s;
}
