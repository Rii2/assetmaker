// 「直した写し」を作る: 決まりに合うように、置き直し・縮め・点の掃除・白敷きをする。元のファイルは変えない。DOM なし。docs/assetmaker/delivery-contract.md §5。
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { pixelFacts, withoutSpecks } from './facts.ts';
import type { Facts } from './facts.ts';
import { GROW_MAX, baseName, judge, marginPx } from './judge.ts';
import { suggestName } from './rule.ts';
import type { DeliveryRule } from './rule.ts';

const crop = (im: RGBAImage, x: number, y: number, w: number, h: number): RGBAImage => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let j = Math.max(0, -y); j < h && j + y < im.height; j++) {
    const a = Math.max(0, -x); const b = Math.min(w, im.width - x);
    if (b > a) data.set(im.data.subarray(((j + y) * im.width + a + x) * 4, ((j + y) * im.width + b + x) * 4), (j * w + a) * 4);
  }
  return { data, width: w, height: h };
};
const scaled = (im: RGBAImage, k: number): RGBAImage => { const w = Math.max(1, Math.round(im.width * k)); const h = Math.max(1, Math.round(im.height * k)); return w === im.width && h === im.height ? im : resize(im, w, h); };

/** 絵（sRGB・8bit）を決まりに合わせる。 */
export function fixImage(src: RGBAImage, r: DeliveryRule): RGBAImage {
  let im = r.specks ? withoutSpecks(src) : src; const { size: s } = r;
  const p = pixelFacts(im); const g = p.by === 'alpha' ? p.margins : null;
  const wantsMargin = r.margin.min !== null || r.margin.max !== null || r.margin.center;
  /** 中身だけ（余白の決まりがあるとき）。 */
  const body = g && wantsMargin ? crop(im, g.left, g.top, im.width - g.left - g.right, im.height - g.top - g.bottom) : null;
  const place = (part: RGBAImage, W: number, H: number, x: number, y: number): RGBAImage => crop(part, -Math.round(x), -Math.round(y), W, H);
  /** 絵ごと k 倍して W×H の真ん中に置いたときに、余白が決まりから外れるか。 */
  const marginBad = (W: number, H: number, k = 1): boolean => {
    if (!g) return false; const m = marginPx(r, W, H); const dx = (W - im.width * k) / 2; const dy = (H - im.height * k) / 2; const v = [g.left * k + dx, g.right * k + dx, g.top * k + dy, g.bottom * k + dy];
    return (m.min !== null && Math.min(...v) < m.min) || (m.max !== null && Math.min(...v) > m.max) || (r.margin.center && Math.abs(v[0] - v[1]) > Math.max(2, W * 0.02));
  };
  /** 中身を W×H の枠の、余白を除いた所に収めて置く。上下の寄りは、元の絵の割合を保つ。 */
  const fit = (part: RGBAImage, W: number, H: number): RGBAImage => {
    const m = marginPx(r, W, H); const pad = m.min ?? (m.max !== null ? Math.min(m.max, Math.min(g!.left, g!.right, g!.top, g!.bottom)) : 0);
    const k = Math.min((W - pad * 2) / part.width, (H - pad * 2) / part.height, m.max !== null && Math.min(g!.left, g!.right, g!.top, g!.bottom) > m.max ? GROW_MAX : Math.min(W / im.width, H / im.height, GROW_MAX)); const b = scaled(part, k);
    const v = g!.top + g!.bottom > 0 ? g!.top / (g!.top + g!.bottom) : 0.5;
    return place(b, W, H, (W - b.width) / 2, Math.min(H - pad - b.height, Math.max(pad, (H - b.height) * v)));
  };
  if (s.mode === 'exact') {
    const k = Math.min(s.w / im.width, s.h / im.height, GROW_MAX);
    if (im.width !== s.w || im.height !== s.h || marginBad(s.w, s.h)) {
      // 絵ごと縮めるだけで余白も合うなら、置き直さない（元の収まりを変えない）
      if (body && marginBad(s.w, s.h, k)) im = fit(body, s.w, s.h);
      else { const b = scaled(im, k); im = place(b, s.w, s.h, (s.w - b.width) / 2, (s.h - b.height) / 2); }
    }
  } else {
    if (body && marginBad(im.width, im.height)) {
      // 枠の大きさが決まっていなければ、絵は伸び縮みさせずに、枠の方を合わせる
      const k = r.margin.unit === '%' ? Math.max(0.02, 1 - (2 * Math.min(45, r.margin.min ?? r.margin.max ?? 0)) / 100) : 1; const short = Math.min(body.width, body.height);
      const pad = r.margin.unit === '%' ? Math.ceil((short / k - short) / 2) + 1 : r.margin.min ?? Math.min(r.margin.max ?? 0, Math.min(g!.left, g!.right, g!.top, g!.bottom));
      im = place(body, body.width + pad * 2, body.height + pad * 2, pad, pad);
    }
    if (s.mode === 'ratio' && Math.abs(im.width / im.height - s.w / s.h) > 0.005 * (s.w / s.h)) {
      const wide = im.width / im.height > s.w / s.h; const W = wide ? im.width : Math.round((im.height * s.w) / s.h); const H = wide ? Math.round((im.width * s.h) / s.w) : im.height;
      im = place(im, W, H, (W - im.width) / 2, (H - im.height) / 2);
    }
    if (s.mode === 'max' && (im.width > s.w || im.height > s.h)) im = scaled(im, Math.min(s.w / im.width, s.h / im.height));
  }
  if (r.alpha === 'none') {
    const d = new Uint8ClampedArray(im.data);
    for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] / 255; for (let k = 0; k < 3; k++) d[i + k] = d[i + k] * a + 255 * (1 - a); d[i + 3] = 255; }
    im = { data: d, width: im.width, height: im.height };
  }
  return im;
}

/** 直した写しの名前（拡張子は png）。フォルダは元のまま。 */
export function fixedName(name: string, r: DeliveryRule): string {
  const dir = /^.*[\\/]/.exec(name)?.[0].replaceAll('\\', '/') ?? ''; const base = baseName(name);
  return `${dir}${suggestName(base, r.pattern, r.asciiName) ?? base}.png`;
}
/** 直した写しを、もう一度同じ目で見る（残った直す所）。 */
export function recheck(f: Facts, fixed: RGBAImage, bytes: number, r: DeliveryRule): ReturnType<typeof judge> {
  return judge({
    name: fixedName(f.name, r), bytes, layers: null, pix: pixelFacts(fixed),
    info: { format: 'png', width: fixed.width, height: fixed.height, bits: 8, mode: 'RGB', alpha: r.alpha !== 'none', color: { kind: 'srgb', name: 'sRGB' }, dpi: r.dpi ?? f.info?.dpi ?? null, animated: false },
  }, r).filter((x) => x.level === 'ng');
}
