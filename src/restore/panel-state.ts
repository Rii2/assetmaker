import { MAX_SIDE_PX, fitsLimit, type RestoreParams } from './types.ts';

// 復元パネルの「どのボタンを出すか」「どの倍率を選べるか」を決める純粋な関数（DOM なし・Node で試験できる）。

export interface ActionInput {
  /** 結果（見えている復元後）があるか。 */
  hasCurrent: boolean;
  /** 何かを適用中か（見えている結果とは限らない）。 */
  appliedAny: boolean;
  /** 見えている結果が、適用中のものと同じか。 */
  appliedIsCurrent: boolean;
  /** 設定が結果と合っていない（AI を走らせ直す設定が変わった）。 */
  stale: boolean;
  /** AI を走らせ中（中止できる）。 */
  busy: boolean;
  /** ブラウザ内 AI が走っている（中止できない。終わるまで再実行を止める）。 */
  uncancelable: boolean;
  /** 設定が実行できない（倍率が上限を超える・サーバなし）。 */
  cannotRun: boolean;
}
export interface ActionView {
  go: { label: '復元する' | 'もう一度復元する' | '中止'; primary: boolean; disabled: boolean };
  /** 「この結果を使う」。見えている結果が適用中と違うとき（初めて・差し替え）。 */
  use: { show: boolean; primary: boolean };
  /** 「元画像に戻す」。何かを適用している間は常に。 */
  revert: { show: boolean };
  /** 「適用中」の札。見えている結果が適用中のものと同じときだけ。 */
  badge: boolean;
}

/**
 * 紫（primary）は常に 1 つ以下:
 *  結果なし・結果が古い → 「復元する」/「もう一度復元する」
 *  新しい結果があり未適用 → 「この結果を使う」
 *  適用中 → 紫なし
 */
export function actionView(i: ActionInput): ActionView {
  const showUse = i.hasCurrent && !i.appliedIsCurrent;
  const goPrimary = !i.busy && (!i.hasCurrent || i.stale);
  const usePrimary = showUse && !goPrimary && !i.busy;
  return {
    go: {
      label: i.busy ? '中止' : i.hasCurrent && i.stale ? 'もう一度復元する' : '復元する',
      primary: goPrimary,
      disabled: i.busy ? false : i.uncancelable || i.cannotRun,
    },
    use: { show: showUse, primary: usePrimary },
    revert: { show: i.appliedAny },
    badge: i.hasCurrent && i.appliedIsCurrent,
  };
}

export interface ScaleInput {
  w: number;
  h: number;
  scale: number;
  /** 出力の面積の上限（画素）。 */
  maxOut: number;
  /** エンジンが中で作る画素数の上限（health.limits.max_engine_px・無ければ null）。 */
  maxEngine: number | null;
  /** この倍率での内部倍率（health の native_scale・無ければ null）。 */
  native: number | null;
}

/** 倍率を選べない理由（選べるなら null）。 */
export function scaleLimitProblem(i: ScaleInput): string | null {
  const { w, h, scale: s } = i;
  if (w * s > MAX_SIDE_PX || h * s > MAX_SIDE_PX) return `出力の 1 辺が ${MAX_SIDE_PX.toLocaleString('ja-JP')}px の上限を超えます`;
  if (!fitsLimit(w, h, s, i.maxOut)) return `出力が ${Math.round(i.maxOut / 1e6).toLocaleString('ja-JP')}M 画素の上限を超えます`;
  if (i.maxEngine !== null) {
    const n = i.native ?? s;
    if (w * h * n * n > i.maxEngine) {
      return n > s ? `この AI は中で ${n} 倍にしてから縮めるため、この大きさでは使えません` : 'この大きさでは使えません';
    }
  }
  return null;
}

/** 結果の仕上げ（強さ・シャープ・色の固定）が、実行の開始時から変わったか。 */
export function finishChanged(a: { strength: number; colorLock: boolean; sharpen: number }, b: { strength: number; colorLock: boolean; sharpen: number }): boolean {
  return a.strength !== b.strength || a.colorLock !== b.colorLock || a.sharpen !== b.sharpen;
}

/**
 * 履歴に出す復元の行。適用中の結果と、パネルに出ている結果（プレビュー）が別の物なら 2 行に分ける
 * （1 行に混ぜると、名前と大きさは新しい結果なのに、保存されるのは適用中の絵になる）。
 */
export function restoreRows<T>(applied: T | null, preview: T | null): { result: T; applied: boolean }[] {
  const rows: { result: T; applied: boolean }[] = [];
  if (applied) rows.push({ result: applied, applied: true });
  if (preview && preview !== applied) rows.push({ result: preview, applied: false });
  return rows;
}

/**
 * AI サーバが落ちて「ブラウザ内」に寄せている間に、利用者が 1 か所を選び直した。戻ったときに返す設定（wanted）へ、その選んだ所だけを写す。
 * 寄せたせいで変わった所（実行先・選べない倍率・「控えめ」→「なし」）は写さない。モードを替えたら、ノイズ除去とモデルはそのモードの既定（now の値）。
 */
export function pickWhileDown(wanted: RestoreParams, now: RestoreParams, key: 'mode' | 'scale' | 'denoise'): RestoreParams {
  if (key === 'mode') return { ...now, device: wanted.device, scale: now.mode === 'pixel' ? now.scale : wanted.scale };
  return { ...wanted, [key]: now[key] };
}
