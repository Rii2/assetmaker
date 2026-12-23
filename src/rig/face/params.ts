// 顔の表情の値（向き・視線・まぶた・まゆ）。DOM も絵も見ない。契約は docs/assetmaker/face-contract.md。
import { unitOf } from '../family.ts';
import { REST_BONE } from '../types.ts';
import type { BonePose, FramePose, RigCharacter, RigFace } from '../types.ts';

export type FaceKey = keyof RigFace;
export const FACE_KEYS: readonly FaceKey[] = ['turnX', 'turnY', 'gazeX', 'gazeY', 'lidL', 'lidR', 'browL', 'browR', 'browTilt'];
export type FaceState = Record<FaceKey, number>;
export const FACE_REST: Readonly<FaceState> = { turnX: 0, turnY: 0, gazeX: 0, gazeY: 0, lidL: 0, lidR: 0, browL: 0, browR: 0, browTilt: 0 };

/** 頭の高さの半分に対する、まゆの動く幅。傾きの上限（度）。 */
export const BROW_RISE = 0.1;
export const BROW_TILT = 16;

/** まぶたがこの値から先は「閉じた目」。閉じた目の絵があれば、それを出す。 */
export const LID_SHUT = 0.85;

const unit1 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(-1, v)) : 0);
/** 1/1000 に丸める（保存したときに長い数を残さない）。 */
const tidy = (v: number): number => Math.round(unit1(v) * 1000) / 1000 || 0;

/** 読み込んだ物を正す。描いたままなら undefined。 */
export function faceFromUnknown(v: unknown): RigFace | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const out: Partial<Record<FaceKey, number>> = {};
  for (const k of FACE_KEYS) { const x = tidy(unit1(o[k])); if (x !== 0) out[k] = x; }
  return Object.keys(out).length ? out : undefined;
}
export const fullFace = (f: RigFace | undefined): FaceState => Object.fromEntries(FACE_KEYS.map((k) => [k, unit1(f?.[k])])) as FaceState;

/** いつもの顔を変えた新しいキャラクター（変わらなければ同じ物。全部 0 なら項目ごと外す）。 */
export function setFace(c: RigCharacter, patch: Partial<FaceState> | null): RigCharacter {
  const next = patch === null ? undefined : faceFromUnknown({ ...c.face, ...patch });
  if (JSON.stringify(fullFace(next)) === JSON.stringify(fullFace(c.face))) return c;
  const { face: _old, ...rest } = c;
  return next ? { ...rest, face: next } : rest;
}

/** そのコマの顔。いつもの顔に、動きのつまみのキーを足す。まゆの高さと傾きの動きは、まゆの骨がそのまま受け持つ。 */
export function faceAt(c: Pick<RigCharacter, 'face'>, pose: FramePose | null): FaceState {
  const f = fullFace(c.face);
  const turn = pose?.bones.faceTurn; const gaze = pose?.bones.gaze;
  return {
    ...f,
    turnX: unit1(f.turnX + (turn?.tx ?? 0)), turnY: unit1(f.turnY + (turn?.ty ?? 0)),
    gazeX: unit1(f.gazeX + (gaze?.tx ?? 0)), gazeY: unit1(f.gazeY + (gaze?.ty ?? 0)),
    lidL: unit1(f.lidL + (pose?.bones.lidL?.ty ?? 0)), lidR: unit1(f.lidR + (pose?.bones.lidR?.ty ?? 0)),
  };
}
export const isRestFace = (f: Readonly<FaceState>): boolean => FACE_KEYS.every((k) => Math.abs(f[k]) < 1e-4);

// ---- スタジオ（動きのキー）との行き来 -------------------------------------------------------------

/** 動きのキーに書く骨とつまみ。 */
export const FACE_BONES: Record<FaceKey, readonly string[]> = {
  turnX: ['faceTurn'], turnY: ['faceTurn'], gazeX: ['gaze'], gazeY: ['gaze'], lidL: ['lidL'], lidR: ['lidR'], browL: ['browL'], browR: ['browR'], browTilt: ['browL', 'browR'],
};
/** 姿勢の中の顔（いつもの顔は足さない）。rise = まゆの高さ 1 の動き（unit の比）。 */
export function faceOfPose(pose: FramePose, rise: number): FaceState {
  const b = (id: string): Readonly<BonePose> => pose.bones[id] ?? REST_BONE;
  const k = rise > 0 ? 1 / rise : 0;
  return {
    turnX: unit1(b('faceTurn').tx), turnY: unit1(b('faceTurn').ty), gazeX: unit1(b('gaze').tx), gazeY: unit1(b('gaze').ty),
    lidL: unit1(b('lidL').ty), lidR: unit1(b('lidR').ty), browL: unit1(-b('browL').ty * k), browR: unit1(-b('browR').ty * k),
    browTilt: unit1((b('browL').rot - b('browR').rot) / 2 / BROW_TILT),
  };
}
/** 姿勢に顔の値を書いた新しい姿勢。 */
export function withFace(pose: FramePose, patch: Partial<FaceState>, rise: number): FramePose {
  const bones = { ...pose.bones };
  const put = (id: string, p: Partial<BonePose>): void => { bones[id] = { ...(bones[id] ?? REST_BONE), ...p }; };
  for (const k of FACE_KEYS) {
    if (patch[k] === undefined) continue;
    const v = tidy(patch[k]);
    if (k === 'turnX') put('faceTurn', { tx: v }); else if (k === 'turnY') put('faceTurn', { ty: v });
    else if (k === 'gazeX') put('gaze', { tx: v }); else if (k === 'gazeY') put('gaze', { ty: v });
    else if (k === 'lidL' || k === 'lidR') put(k, { ty: v });
    else if (k === 'browL' || k === 'browR') put(k, { ty: v === 0 ? 0 : -v * rise });
    else { put('browL', { rot: v * BROW_TILT }); put('browR', { rot: v === 0 ? 0 : -v * BROW_TILT }); }
  }
  return { ...pose, bones };
}
/** まゆの高さ 1 の動き（unit の比）。ry = 頭の高さの半分（画素）。 */
export const browRise = (c: Pick<RigCharacter, 'joints'>, ry: number): number => (BROW_RISE * ry) / unitOf(c.joints);

// ---- 表情の見本 ----------------------------------------------------------------------------------

export interface FacePreset { id: string; name: string; face: RigFace }
/** 押すと、向き以外（視線・まぶた・まゆ）をこの値にする。 */
export const FACE_PRESETS: readonly FacePreset[] = [
  { id: 'plain', name: 'ふつう', face: {} },
  { id: 'half', name: '半目', face: { lidL: 0.45, lidR: 0.45 } },
  { id: 'jito', name: 'ジト目', face: { lidL: 0.5, lidR: 0.5, gazeX: 0.7, browL: -0.35, browR: -0.35 } },
  { id: 'sleepy', name: '眠そう', face: { lidL: 0.7, lidR: 0.7, gazeY: 0.4, browL: 0.3, browR: 0.3, browTilt: -0.4 } },
  { id: 'wide', name: '見開く', face: { lidL: -1, lidR: -1, browL: 1, browR: 1 } },
  { id: 'angry', name: '怒り', face: { lidL: 0.22, lidR: 0.22, browL: -0.7, browR: -0.7, browTilt: 1 } },
  { id: 'worry', name: '困り', face: { lidL: 0.1, lidR: 0.1, browL: 0.35, browR: 0.35, browTilt: -1 } },
  { id: 'doubt', name: '疑い', face: { lidL: 0.4, lidR: 0.15, gazeX: -0.5, browL: -0.6, browR: 0.8 } },
  { id: 'up', name: '見上げる', face: { gazeY: -0.9, browL: 0.4, browR: 0.4 } },
  { id: 'aside', name: '横目', face: { gazeX: 1, lidL: 0.12, lidR: 0.12 } },
];
/** 見本を当てた値（向きは今のまま）。 */
export function presetPatch(p: FacePreset): Partial<FaceState> {
  const { turnX: _x, turnY: _y, ...f } = fullFace(p.face);
  return f;
}
/** 今の顔と同じ見本の id（無ければ null）。 */
export function presetOf(f: Readonly<FaceState>): string | null {
  return FACE_PRESETS.find((p) => { const g = fullFace(p.face); return FACE_KEYS.every((k) => k === 'turnX' || k === 'turnY' || Math.abs(g[k] - f[k]) < 5e-3); })?.id ?? null;
}
