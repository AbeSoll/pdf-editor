// Works out what a PDF colour looks like on screen (0xRRGGBB). Only used to show it in the toolbar.
import { asArray, asDict, asName, asNum, asNums, asStream, resolve, type Obj, type Resolver } from '../core/objects.ts';
import { decodeStream } from '../core/filters.ts';

const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
export const rgb = (r: number, g: number, b: number): number => (clamp(r) << 16) | (clamp(g) << 8) | clamp(b);
export const cmyk = (c: number, m: number, y: number, k: number): number => rgb((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));

export function colorOf(r: Resolver, space: Obj | undefined, v: number[], depth = 0): number {
  const s = resolve(r, space);
  const name = asName(r, s) ?? asName(r, asArray(r, s)?.[0]);
  const parts = asArray(r, s);
  switch (name) {
    case 'DeviceGray': case 'G': case 'CalGray': return rgb(v[0] ?? 0, v[0] ?? 0, v[0] ?? 0);
    case 'DeviceRGB': case 'RGB': case 'CalRGB': return rgb(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
    case 'DeviceCMYK': case 'CMYK': return cmyk(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0);
    case 'Lab': {
      const [L, a, b] = [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0], fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
      const f = (t: number): number => (t > 6 / 29 ? t ** 3 : (108 / 841) * (t - 4 / 29));
      const X = 0.9505 * f(fx), Y = f(fy), Z = 1.089 * f(fz);
      const g = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055);
      return rgb(g(3.2406 * X - 1.5372 * Y - 0.4986 * Z), g(-0.9689 * X + 1.8758 * Y + 0.0415 * Z), g(0.0557 * X - 0.204 * Y + 1.057 * Z));
    }
    case 'ICCBased': {
      const n = asNum(r, asDict(r, parts?.[1])?.get('N'), v.length);
      return n === 1 ? rgb(v[0] ?? 0, v[0] ?? 0, v[0] ?? 0) : n === 4 ? cmyk(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0) : rgb(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
    }
    case 'Separation': case 'DeviceN': {
      if (!parts || depth > 3) return 0;
      const out = evaluate(r, parts[3], v);
      if (out) return colorOf(r, parts[2], out, depth + 1);
      const t = 1 - (v[0] ?? 1);
      return rgb(t, t, t);
    }
    case 'Indexed': case 'I': {
      if (!parts || depth > 3) return 0;
      const base = parts[1], table = resolve(r, parts[3]);
      const stream = asStream(r, table);
      const data = stream ? decodeStream(r, stream).data : (table as { bytes?: Uint8Array } | null)?.bytes;
      const n = channels(r, base), i = Math.round(v[0] ?? 0) * n;
      return data ? colorOf(r, base, [...data.subarray(i, i + n)].map((x) => x / 255), depth + 1) : 0;
    }
    case 'Pattern': return 0x808080;
    default: return v.length === 1 ? rgb(v[0], v[0], v[0]) : v.length === 4 ? cmyk(v[0], v[1], v[2], v[3]) : v.length === 3 ? rgb(v[0], v[1], v[2]) : 0;
  }
}

export function channels(r: Resolver, space: Obj | undefined): number {
  const s = resolve(r, space), name = asName(r, s) ?? asName(r, asArray(r, s)?.[0]);
  if (name === 'ICCBased') return asNum(r, asDict(r, asArray(r, s)?.[1])?.get('N'), 3);
  if (name === 'DeviceN') return asArray(r, asArray(r, s)?.[1])?.length ?? 1;
  return name === 'DeviceCMYK' || name === 'CMYK' ? 4 : name === 'DeviceRGB' || name === 'RGB' || name === 'CalRGB' || name === 'Lab' ? 3 : 1;
}

/** Runs the simple kinds of PDF functions (sampled at whole points, exponential, stitched). */
export function evaluate(r: Resolver, fn: Obj | undefined, v: number[]): number[] | null {
  const list = asArray(r, fn);
  if (list) return list.map((f) => evaluate(r, f, v)?.[0] ?? 0);
  const d = asDict(r, fn);
  if (!d) return null;
  const type = asNum(r, d.get('FunctionType'), -1), domain = asNums(r, d.get('Domain')) ?? [0, 1];
  const x = Math.max(domain[0], Math.min(domain[1], v[0] ?? 0));
  if (type === 2) {
    const c0 = asNums(r, d.get('C0')) ?? [0], c1 = asNums(r, d.get('C1')) ?? [1], n = asNum(r, d.get('N'), 1);
    return c0.map((a, i) => a + x ** n * ((c1[i] ?? a) - a));
  }
  if (type === 3) {
    const bounds = asNums(r, d.get('Bounds')) ?? [], enc = asNums(r, d.get('Encode')) ?? [], fns = asArray(r, d.get('Functions')) ?? [];
    let i = 0;
    while (i < bounds.length && x >= bounds[i]) i++;
    const lo = i ? bounds[i - 1] : domain[0], hi = i < bounds.length ? bounds[i] : domain[1], a = enc[i * 2] ?? 0, b = enc[i * 2 + 1] ?? 1;
    return evaluate(r, fns[i], [hi === lo ? a : a + ((x - lo) / (hi - lo)) * (b - a)]);
  }
  if (type === 0) {
    const s = asStream(r, fn), size = asNums(r, d.get('Size')) ?? [], range = asNums(r, d.get('Range')) ?? [], bits = asNum(r, d.get('BitsPerSample'), 8);
    if (!s || !range.length || (bits !== 8 && bits !== 16)) return null;
    const data = decodeStream(r, s).data, outs = range.length / 2;
    let at = 0;
    for (let k = size.length - 1; k >= 0; k--) { const a = domain[k * 2] ?? 0, b = domain[k * 2 + 1] ?? 1; at = at * size[k] + Math.round(((Math.max(a, Math.min(b, v[k] ?? 0)) - a) / (b - a || 1)) * (size[k] - 1)); }
    return Array.from({ length: outs }, (_, o) => {
      const p = at * outs + o, raw = bits === 8 ? (data[p] ?? 0) / 255 : (((data[p * 2] ?? 0) << 8) | (data[p * 2 + 1] ?? 0)) / 65535;
      return range[o * 2] + raw * (range[o * 2 + 1] - range[o * 2]);
    });
  }
  return null;
}
