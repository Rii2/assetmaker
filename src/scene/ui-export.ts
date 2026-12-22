// ⑤ 書き出し。
import { EXPORT_DEFAULT, EXPORT_KINDS, buildSrt, exportName, exportRange, exportSize, guessBytes } from './export/job.ts';
import type { SceneExportJob, SceneExportKind, SceneQuality } from './export/job.ts';
import { Form, h, sec } from './ui-form.ts';
import type { SceneCtx, Section } from './ui-form.ts';

const KEY = 'assetmaker.scene.export';
export const sizeText = (b: number): string => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`);
export function cleanJob(v: unknown): SceneExportJob {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Partial<SceneExportJob>; const d = EXPORT_DEFAULT;
  return {
    ...d, kind: EXPORT_KINDS.some((k) => k.id === o.kind) ? o.kind! : d.kind, scale: [1, 0.5, 0.25].includes(o.scale as number) ? o.scale! : 1,
    quality: ['high', 'standard', 'light'].includes(o.quality as string) ? o.quality! : d.quality, subtitles: o.subtitles !== false, sound: o.sound !== false, transparent: o.transparent === true,
  };
}

export function mountExport(root: HTMLElement, ctx: SceneCtx): Section {
  const { store } = ctx;
  const f = new Form(root);
  let job: SceneExportJob = EXPORT_DEFAULT; let only = false;
  try { job = cleanJob(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { /* 使えない環境 */ }
  const p = () => store.project;
  const full = (): SceneExportJob => ({ ...job, cutId: only ? store.view.cutId : null, frame: store.view.frame, transparent: job.transparent && p().cuts.some((c) => c.bg.kind === 'none') });
  const set = (patch: Partial<SceneExportJob>): void => { job = { ...job, ...patch }; try { localStorage.setItem(KEY, JSON.stringify(job)); } catch { /* 使えない環境 */ } self.render(); };

  const self: Section = {
    status: () => EXPORT_KINDS.find((k) => k.id === job.kind)!.name,
    render() {
      const none = p().cuts.some((c) => c.bg.kind === 'none');
      const pic = job.kind !== 'wav' && job.kind !== 'srt';
      f.build(JSON.stringify([job.kind, none]), () => {
        const list = f.add(h('div', 'se-kinds')); list.setAttribute('role', 'radiogroup'); list.setAttribute('aria-label', '書き出す物');
        for (const k of EXPORT_KINDS) {
          const b = h('button', 'se-kind'); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(k.id === job.kind)); b.dataset.kind = k.id;
          b.append(h('b', undefined, k.name), h('span', undefined, k.note));
          b.addEventListener('click', () => set({ kind: k.id as SceneExportKind }));
          list.append(b);
        }
        if (job.kind !== 'still') f.seg('範囲', [{ id: 'all', name: '全部' }, { id: 'cut', name: '今のカットだけ' }], () => (only ? 'cut' : 'all'), (x) => { only = x === 'cut'; self.render(); });
        if (pic) f.seg('大きさ', [1, 0.5, 0.25].map((s) => ({ id: String(s), name: s === 1 ? 'そのまま' : s === 0.5 ? '半分' : '1/4' })), () => String(job.scale), (x) => set({ scale: Number(x) }));
        if (job.kind === 'mp4' || job.kind === 'webm') f.seg('画質', [{ id: 'high', name: 'きれい' }, { id: 'standard', name: 'ふつう' }, { id: 'light', name: '軽い' }], () => job.quality, (x) => set({ quality: x as SceneQuality }));
        if (pic) f.toggle('字幕を絵に焼き込む', () => job.subtitles, (x) => set({ subtitles: x }));
        if (job.kind === 'mp4' || job.kind === 'webm' || job.kind === 'frames') f.toggle('音を入れる', () => job.sound, (x) => set({ sound: x }));
        if (none && pic && job.kind !== 'mp4') f.toggle('背景なしの所を透明にする', () => job.transparent, (x) => set({ transparent: x }));
        const sum = f.note('');
        f.on(() => {
          const j = full(); const r = exportRange(p(), j); const s = exportSize(p(), j.scale); const g = guessBytes(p(), j);
          const bits = [exportName(p(), j)];
          if (pic) bits.push(`${s.w}×${s.h}`);
          if (j.kind !== 'still') bits.push(sec((r.to - r.from) / p().fps));
          if (g !== null) bits.push(`およそ ${sizeText(g)}`);
          sum.textContent = bits.join('・');
        });
        f.row(f.button('書き出す', () => { void ctx.export(full()); }, { cls: 'btn-primary', disabled: () => ctx.busy || (job.kind === 'srt' && !buildSrt(p(), exportRange(p(), full()))) }));
        f.title('作品', 'キャラ・絵・音も入った 1 つのファイル（.amscene）です。続きから編集できます');
        f.row(f.button('作品を保存', () => { void ctx.saveProject(); }, { disabled: () => ctx.busy }));
      });
    },
  };
  return self;
}
