# Phase 9・10 の契約（10 アニメ: 骨・プリセットの動き・着せ替え・書き出し）

2026-12-19。考え方は `rig-design.md`、画面は `p9-ui-spec.md`、**型の正本は `src/rig/types.ts`**（主が持つ。担当は編集しない。直したい所は報告）。
この文書は「誰がどのファイルを持ち、どの関数をどの形で出すか」を決める。書いていない中の作りは担当に任せる。

## 0. 進め方

| 波 | 担当 | 持つファイル |
|---|---|---|
| 0 | **BASE** | `src/rig/math.ts`・`src/rig/family.ts`・`tests/rig-base.test.ts` |
| 0 | **SHELL** | `src/shell/workspaces.ts`・`src/shell/shortcuts.ts`・`src/shell/*.css`・`index.html`・`src/style.css`・`src/main.ts`（区画 `[P9] アニメ` と、ワークスペース名で分岐している所）・`src/parts/panel.ts`（§5.3 の 2 点だけ）・`src/rig/panel.ts`（仮の画面）・`tests/shell.test.ts`・`scripts/e2e-shell.mjs` と、タブの数に頼っている通しの試験・`docs/assetmaker/ui-spec.md` の表 |
| 1 | **ENGINE** | `src/rig/skeleton.ts`・`anim.ts`・`auto.ts`・`raster.ts`・`templates.ts`・`mannequin.ts`・`presets/index.ts`（待機の 2 つ）・`tests/rig-engine.test.ts` |
| 2 | **MOTION** | `src/rig/presets/*.ts`（残りの 14 種）・`tests/rig-motion.test.ts` |
| 1 | **IMPORT-A** | `src/rig/source.ts`・`assign.ts`・`fit.ts`・`split.ts`・`fill.ts`・`tests/rig-io.test.ts` |
| 1 | **IMPORT-B** | `src/rig/character.ts`・`store.ts`・`package.ts`・`psd-out.ts`・`src/util/unzip.ts`・`tests/rig-char.test.ts` |
| 1 | **EXPORT** | `src/rig/export/gif.ts`・`apng.ts`・`sheet.ts`・`run.ts`・`tests/rig-export.test.ts` |
| 2 | **UI-1** | `src/rig/panel.ts`（本物に差し替える）・`stage.ts`・`rig-worker.ts`・`handler.ts`・`ui-setup.ts`・`ui-bones.ts`・`rig.css`・`tests/rig-ui.test.ts`・`scripts/e2e-rig.mjs` |
| 2 | **UI-2** | `src/rig/ui-motion.ts`・`ui-export.ts`・`rig-motion.css`・`tests/rig-ui2.test.ts`・`scripts/e2e-rig-motion.mjs` |

`package.json`（`test:all` へ試験を足す）と統合は主が行う。ほかの担当のファイルは読むだけ。

## 1. BASE

```ts
// src/rig/math.ts — 行列は types.ts の Mat。全部 新しい値を返す
export const IDENTITY: Mat;
export function mul(a: Mat, b: Mat): Mat;                 // a·b（点には b が先に掛かる）
export function translate(x: number, y: number): Mat;
export function rotate(deg: number): Mat;                 // 正 = 画面で時計回り（y 下向き）
export function scale(sx: number, sy: number): Mat;
export function invert(m: Mat): Mat;                      // 潰れた行列は IDENTITY
export function applyMat(m: Mat, p: Vec2): Vec2;
export function angleOf(from: Vec2, to: Vec2): number;    // 度。右向き = 0・下向き = 90
export function normDeg(d: number): number;               // (−180, 180]
export function dist(a: Vec2, b: Vec2): number;

// src/rig/family.ts
export function familyOf(id: RigFamily): RigFamilyDef;
export function boneDef(id: string): BoneDef | null;
export function boneOrder(): readonly BoneDef[];          // 親が先
export function childrenOf(boneId: string): string[];
export function allSlots(c: Pick<RigCharacter, 'customSlots'> | null): SlotDef[];     // 標準 + 自由なパーツ
export function slotDef(c: Pick<RigCharacter, 'customSlots'> | null, slotId: string): SlotDef | null;
export function slotZ(c: RigCharacter, t: RigTemplate, slotId: string): number;       // c.z > t.z > 既定
export function slotsBackToFront(c: RigCharacter, t: RigTemplate): SlotDef[];         // 絵の有無は問わない。z が同じなら既定の順
export function labelFor(view: RigView, name: string): string;   // 横向きは「（左）」→「（奥）」・「（右）」→「（手前）」
export function slotLabel(t: RigTemplate, def: SlotDef): string; // t.slotNames が勝つ → labelFor
export function usedBones(c: RigCharacter): Set<string>;         // 絵が付いている骨と、その親すべて（root を含む）
export function variantTag(name: string): VariantTag | null;     // VARIANT_TAG_WORDS で読む（全角半角・大小をそろえて、語を含むか）
export function activeAttachment(content: SlotContent | undefined, tag?: VariantTag | null): Attachment | null;
// tag があればその印のバリエーションを優先。無ければ active。active が -1 なら tag があっても null
export function unitOf(joints: Readonly<Record<string, Vec2>>): number;   // 腰 → 首の長さ（1 未満は 1）
export function boneDir(joints: Readonly<Record<string, Vec2>>, boneId: string): number | null;  // aim が無ければ null
```

試験: 行列の合成と逆行列・回転の向き（(1,0) を 90 度回すと (0,1)）・normDeg の端・骨の順（親が先）・slotZ の優先・labelFor・usedBones・variantTag・activeAttachment の 4 通り。

## 2. ENGINE

```ts
// src/rig/templates.ts
export const BUILTIN_TEMPLATES: readonly RigTemplate[];   // 'front-standard'（正面・約 6.5 頭身）・'front-sd'（正面・約 2.5 頭身）・'side-standard'（横向き・右向き・約 6.5 頭身）
// 全部の骨（29 本）の関節を持つ。横向きは z で「奥（L）の腕と脚を胴の後ろ・手前（R）を前」にする。

// src/rig/skeleton.ts
export function solve(c: RigCharacter, t: RigTemplate, pose: FramePose | null, opt?: { match?: number }): SolvedPose;
// pose = null: 基準の姿勢（全部の m が IDENTITY・姿勢の寄せは掛けない）。
// match の既定 = c.poseMatch。式は rig-design.md §2.1。items は奥 → 手前で、絵のあるスロットだけ（alpha 0 は入れない）。
// SlotPose.tag があれば、その印のバリエーションに差し替える（無ければ今の物）。

// src/rig/anim.ts
export function sampleAnimation(a: RigAnimation, t: number): FramePose;   // loop は duration で折り返す・loop でなければ端で止める
export function frameCount(a: RigAnimation, fps: number): number;         // max(1, round(duration × fps))
export function frameTime(a: RigAnimation, fps: number, i: number): number;
export function validateAnimation(a: RigAnimation): string[];             // 問題の文の一覧（空 = 良い）

// src/rig/auto.ts — 呼吸・まばたき・揺れ。乱数は種から（Math.random を使わない）
export interface AutoState { /* 中身は任せる */ }
export function createAuto(seed?: number): AutoState;
export function stepAuto(s: AutoState, c: RigCharacter, t: RigTemplate, base: FramePose, dt: number, m: AutoMotion): FramePose;   // base は書き換えない
export function bakeFrames(c: RigCharacter, t: RigTemplate, a: RigAnimation | null, fps: number, m: AutoMotion,
  opt?: { seed?: number; seconds?: number }): FramePose[];
// a = null は「基準の姿勢 + 自動の動き」を seconds 秒ぶん（既定 2）。同じ引数なら必ず同じ結果。
// loop のアニメーションは 1 周ぶん先に回してから記録する（最後のコマ → 最初のコマで揺れが飛ばない）。

// src/rig/raster.ts — 書き出し用のソフトウェア描画（DOM を使わない）
export function renderFrame(items: readonly DrawItem[], region: Rect,
  opt?: { scale?: number; flipX?: boolean; background?: [number, number, number] | null }): RGBAImage;
// 出力は round(region.w × scale) × round(region.h × scale)。バイリニア・乗算済みで合成して、戻すときに戻す。
export function itemsBounds(items: readonly DrawItem[]): Rect | null;     // 絵の四隅を動かした外接（整数に広げる）
export function alphaBounds(img: RGBAImage): Rect | null;                 // α > 0 の外接

// src/rig/mannequin.ts — サンプルの素体（コードで描く人形。単色 + 線）
export function buildMannequin(t: RigTemplate, opt?: { variants?: boolean }): RigCharacter;
// 全部の標準スロットのうち人形に要る物へ絵を入れる（関節 = テンプレートのまま・poseMatch 1）。
// variants（既定 true）: 目（基本・閉じ目）・口（基本・開き）・前髪（基本・ショート）・胴体（基本・色違い）と、スキン 2 つ（「基本」「色違い」）を入れる。
export function guideImage(t: RigTemplate): RGBAImage;                    // 人形を 1 枚にした薄い絵（テンプレート PSD のガイド）

// src/rig/presets/index.ts
export const PRESET_ANIMATIONS: readonly RigAnimation[];
export function animationsFor(view: RigView): RigAnimation[];
```

- プリセット（id）: 正面 = `idle` 待機・`walk` 歩き・`run` 走り・`jump` ジャンプ・`attack` 攻撃・`hit` 被ダメージ・`down` 倒れる・`joy` 喜ぶ・`wave` 手を振る・`nod` うなずく。横向き = `side-idle`・`side-walk`・`side-run`・`side-jump`・`side-attack`・`side-hit`（名前は同じ「待機」…）。
  繰り返す物（待機・歩き・走り・手を振る）は最初と最後のキーの値を同じにする。1 回きりの物は最後に基準へ戻る（倒れるは戻らない）。まばたき・口は `slotTracks` の tags で（喜ぶ = 口 open・被ダメージ = 目 closed）。
- 人形で見て破綻しないこと（手足が体から離れない・回りすぎない）。試験では角度の範囲と、歩きの左右対称（半周ずらすと左右が入れ替わる）を数で確かめる。
- 揺れ: `BoneDef.sway` のばね。細かい刻み（1/120 秒）で進め、振れ幅を max で止める。揺れの元は「その骨の親の、画面上の動き（位置と角度の変わり方）」。

試験（`tests/rig-engine.test.ts`）: 基準の姿勢で全部 IDENTITY・1 本回すと子も回る（数で）・tx/ty が unit に比例・姿勢の寄せ（腕の関節を 30 度ずらしたキャラクターで、match 1 なら動かした後の腕の向きがテンプレートと同じ・match 0 なら 30 度ずれたまま）・タグの差し替え・sampleAnimation（端・折り返し・ease 5 種）・frameCount・validateAnimation が 16 種とも空・bakeFrames が同じ引数で同じ結果・繰り返しのつなぎ目（最後 → 最初の差が、隣のコマどうしの差の 2 倍以内）・renderFrame（単位行列で元の絵と一致・回転 90 度・scale・flipX・background）・人形（3 テンプレートとも全スロットの絵が空でない・スキン 2 つ）・3 テンプレート × 全プリセットを 12 コマ／秒で描いて、どのコマも空でない。確認用の PNG を `tests/out/rig/` に出す（歩きのコマ並びなど）。

## 3. IMPORT

```ts
// src/rig/source.ts
export function sourceFromPsd(bytes: Uint8Array, name: string): RigSource;      // ag-psd。PSD でなければ RigError('bad_file')。絵の無いレイヤー・調整レイヤーは skipped に数える
export function limitSource(s: RigSource, maxSide?: number): RigSource;         // 長辺が RIG_MAX_SIDE を超えたら縮める（位置も）。超えなければ同じ物を返す

// src/rig/assign.ts
export function normalizeName(s: string): string;                                // 全角半角・大小・空白と記号をそろえる
export function isIgnoredName(name: string): boolean;                            // ガイド・guide・メモ・memo・# 始まり
export function matchSlotName(name: string, view: RigView): { slot: string; variant: string | null } | null;
export function buildCharacter(source: RigSource, t: RigTemplate, o: BuildOptions): { character: RigCharacter; notes: string[] };
export function addVariants(c: RigCharacter, t: RigTemplate, source: RigSource, label: string): { character: RigCharacter; added: number; notes: string[] };

// src/rig/fit.ts
export function fitGlobal(t: RigTemplate, bounds: Rect): Record<string, Vec2>;   // テンプレートの人の外接（関節の外接を少し広げた物）を bounds へ（縦横同じ倍率・足もとと中心を合わせる）
export function fitJoints(c: RigCharacter, t: RigTemplate): Record<string, Vec2>;

// src/rig/split.ts
export function splitLimbs(c: RigCharacter, t: RigTemplate): { character: RigCharacter; count: number };

// src/rig/fill.ts
export function fillHidden(c: RigCharacter, t: RigTemplate, opt?: { reach?: number }): { character: RigCharacter; filled: number };

// src/rig/character.ts — どれも新しい RigCharacter を返す（引数は書き換えない。変わらない画像は同じ物を共有する）
export function emptyCharacter(t: RigTemplate, name: string, width: number, height: number): RigCharacter;
export function assignLoose(c: RigCharacter, attachmentId: string, slotId: string, variantName?: string): RigCharacter;
export function unassign(c: RigCharacter, slotId: string, attachmentId: string): RigCharacter;       // 未割り当てへ戻す
export function moveVariant(c: RigCharacter, fromSlot: string, attachmentId: string, toSlot: string): RigCharacter;
export function removeAttachment(c: RigCharacter, attachmentId: string): RigCharacter;
export function addVariant(c: RigCharacter, slotId: string, name: string, image: RGBAImage, x: number, y: number): RigCharacter;
export function renameVariant(c: RigCharacter, slotId: string, attachmentId: string, name: string): RigCharacter;
export function setActive(c: RigCharacter, slotId: string, index: number): RigCharacter;             // -1 = 出さない
export function setJoint(c: RigCharacter, boneId: string, p: Vec2, opt?: { withChildren?: boolean }): RigCharacter;
export function setJoints(c: RigCharacter, joints: Readonly<Record<string, Vec2>>): RigCharacter;
export function shiftZ(c: RigCharacter, t: RigTemplate, slotId: string, dir: 'front' | 'back'): RigCharacter;   // 絵のある隣のスロットと入れ替える
export function addCustomSlot(c: RigCharacter, name: string, bone: string): { character: RigCharacter; slotId: string };
export function removeCustomSlot(c: RigCharacter, slotId: string): RigCharacter;                     // 中の絵は未割り当てへ
export function addSkin(c: RigCharacter, name: string): RigCharacter;                                // 今の見た目（全スロットの active）を写す
export function applySkin(c: RigCharacter, skinId: string): RigCharacter;
export function renameSkin(c: RigCharacter, skinId: string, name: string): RigCharacter;
export function removeSkin(c: RigCharacter, skinId: string): RigCharacter;
export function setPoseMatch(c: RigCharacter, v: number): RigCharacter;
export function renameCharacter(c: RigCharacter, name: string): RigCharacter;
export function characterBytes(c: RigCharacter): number;                                              // 画像の合計（同じ画像は 1 回）
export function contentBounds(c: RigCharacter): Rect | null;                                          // 出している絵の外接

// src/rig/store.ts
export function createRigStore(opt: { templates: readonly RigTemplate[]; storage?: Pick<Storage, 'getItem' | 'setItem'> | null; maxSteps?: number; maxBytes?: number }): RigStore;

// src/rig/package.ts
export function packCharacter(c: RigCharacter, t: RigTemplate, png: PngCodec): Promise<Uint8Array>;   // .amchar（ZIP・無圧縮）
export function unpackCharacter(bytes: Uint8Array, png: PngCodec): Promise<{ character: RigCharacter; template: RigTemplate | null }>;
export function templateFromCharacter(c: RigCharacter, name: string): RigTemplate;                    // id は 'user-' + 時刻由来でなく、名前と関節から作る短い印（同じ物は同じ id）
export function serializeTemplate(t: RigTemplate): string;
export function parseTemplate(json: string): RigTemplate;                                             // 形を確かめる。足りなければ RigError('bad_file')

// src/rig/psd-out.ts
export function buildRigPsd(c: RigCharacter, t: RigTemplate, opt?: { guide?: RGBAImage | null; empty?: boolean }): Uint8Array;

// src/util/unzip.ts
export function unzip(bytes: Uint8Array): Promise<{ name: string; data: Uint8Array }[]>;              // 無圧縮と deflate（DecompressionStream('deflate-raw')）。壊れていれば Error
```

決まり:

- **名前の読み方**（`matchSlotName`）: `normalizeName` したうえで、①標準スロットの名前そのもの（「目（左）」）②左右を前後に付けた形（「左目」「目左」「目_l」「eye_l」「l_eye」「left eye」）③英語（下の表）④横向きは 手前 = R・奥 = L（「腕（手前）」「手前の腕」「arm_near」「arm_far」）。左右の無い名前（「目」「腕」「脚」「耳」「眉」「横髪」「手」「足」）は slot を対の L 側で返さず、**`buildCharacter` が位置で決める**（そのために `matchSlotName` は `slot` に対の基準名、たとえば `'eye?'` を返してよい。形は任せるが、試験で「左右なしの 2 枚が、位置で左と右に分かれる」ことを確かめる）。`名前/バリエーション`（`/`・`／`）は variant に後ろを入れる。
  英語: head・face・eye・brow / eyebrow・mouth・nose・ear・hair_front / bangs・hair_back・hair_side・neck・body / torso・hips / waist・skirt・arm_upper / upperarm・arm_lower / forearm・hand・leg_upper / thigh・leg_lower / shin・foot・tail・cape・item / weapon・hat / head_acc。
  日本語の別名: 顔・頭・前髪・後ろ髪 / 後髪・横髪・もみあげ・首・胴 / 胴体 / 体 / 上半身・腰 / 下半身・スカート・上腕 / 二の腕・前腕・腕（= 上腕）・手・太もも / もも・すね / ふくらはぎ・脚 / 足（「足」は、すね・太ももが別にあれば足先、無ければ脚 = 太もも）・しっぽ / 尻尾・マント・持ち物 / 武器・帽子 / 頭の飾り・体の飾り。
- **`buildCharacter`**: ①`limitSource` はしない（呼ぶ側が済ませる）②グループ名がスロット → 子がバリエーション（表示中の最初が active。全部非表示なら 0）③レイヤー名がスロット → 1 枚④ 08 の種類（`kind`）と `SlotDef.kinds` ⑤どれでもない物は `loose` ⑥関節: `o.joints` が template（auto で、キャンバスの縦横比がテンプレートと 1% 以内）なら、テンプレートの関節にキャンバスの幅の比を掛けた物。fit なら `fitGlobal`（絵全体の外接へ）→ `fitJoints` ⑦`o.splitLimbs` なら `splitLimbs` ⑧`o.fillHidden` なら `fillHidden`。notes に「割り当てた数・未割り当ての数・分けた数・埋めた数・読み飛ばした数」を日本語の短い文で入れる。
  同じスロットに 2 枚以上来たら、2 枚目からはバリエーション。上限（`RIG_MAX_VARIANTS`・`RIG_MAX_SLOTS`）を超えた分は loose。
- **`fitJoints`**: 絵のある骨だけ直す（無い骨は `fitGlobal` のまま）。関節 = 親側のパーツ（その骨の親の骨に付く絵。無ければさらに親）と、この骨の絵が重なる（3 px 広げて接する）所の重心。重なりが無ければ、この絵の長い軸の両端のうち、親側の絵の中心に近い方（端から長さの 8% 内側）。頭の骨（目・眉・口・髪）は絵の中心（髪は絵の上端の中央）。root = 両足の絵の下端の中央（無ければ全体の下端の中央）。
- **`splitLimbs`**: `armUpper*` に絵があり `armLower*` が空のとき、ひじ（`armLower*` の関節）で 2 枚に切る。脚も同じ（ひざ）。切る線は骨の向きに直角。**両方に、関節を中心とした円（半径 = その場所の絵の幅の半分）を残す**。全部のバリエーションを同じ線で切る。
- **`fillHidden`**: スロットごとに、ほかのスロットの絵（手前にある物）に隠れている範囲のうち、自分の絵の縁から `reach`（既定 = 自分の絵の長辺の 12%・最大 48 px）以内を、縁の色を広げて埋める（α は端で薄くする）。自分の絵の画素は変えない。絵の大きさが広がるので x・y も直す。
- **store**: `commit` で履歴に積む（既定 50 手・画像の合計 256 MB。古い方から捨てる）。`preview` は積まない。`load` は履歴を空にする。自分のテンプレートは `storage`（キー `assetmaker.rig.templates`）へ JSON で残す（壊れていたら無視）。`view` の一部（`speed`・`auto`・`bg`・`showBones`）も `assetmaker.rig.view` へ残す。
  キャラクターが居るときの `template` = その `templateId` の物（無ければ `view` が同じ組み込みの最初）。
- **包み**（`.amchar`）: `character.json`（画像の代わりに `parts/<id>.png` の名前）・`template.json`・`parts/*.png`。`version` を見て、知らない版は RigError('unsupported')。
- **`buildRigPsd`**: 上（手前）→ 下（奥）の順。スロットごとにグループ（名前 = `slotLabel`）、中にバリエーション（名前 = バリエーションの名前・active 以外は非表示）。バリエーションが 1 枚でもグループにする（描く人が足しやすい）。`empty: true` は絵の代わりに空のレイヤー「基本」を入れる。`guide` があれば一番下に「ガイド」（不透明度 40%）。自由なパーツも出す。**この PSD を `sourceFromPsd` → `buildCharacter` で読むと、同じスロットに同じ数のバリエーションが入る**（往復の試験）。

試験（`tests/rig-io.test.ts`）: 試験の中で小さなテンプレート（関節は試験に直書き）と、スロットごとの四角・楕円の絵を作って使う（ENGINE の物は import しない）。
名前の読み方の表（日本語・英語・左右・横向き・`/`・読み飛ばし）40 例以上／buildCharacter（グループ = バリエーション・左右なしを位置で分ける・08 の種類・loose・上限）／fitGlobal（倍率と足もと）／fitJoints（絵を 1.3 倍・ずらした物で、ひじ・ひざ・首が真の位置から絵の長辺の 5% 以内）／splitLimbs（2 枚の和が元の絵を覆う・関節の円が両方にある・45 度曲げても隙間の画素が無い）／fillHidden（隠れていた範囲が埋まる・自分の画素は変わらない・見えていた範囲へはみ出さない）／character.ts の全関数（引数が変わらない・画像を共有する）／store（commit・preview・undo・redo・上限・保存と読み戻し・壊れた保存）／包みの往復（PNG は sharp を PngCodec に）／知らない版／unzip（無圧縮・deflate・壊れた物）／buildRigPsd の往復と empty・guide。

## 4. EXPORT

```ts
// src/rig/export/gif.ts
export function encodeGif(frames: readonly RGBAImage[], opt: { delayMs: number; loop: boolean }): Uint8Array;
// 全コマ共通の 255 色 + 透明 1。α < 128 は透明。コマは毎回描き直す（disposal 2）。遅れは 1/100 秒に丸める（最小 2）。

// src/rig/export/apng.ts
export function assembleApng(pngs: readonly Uint8Array[], opt: { delayMs: number; loop: boolean }): Uint8Array;
// 同じ大きさ・同じ色の型の PNG を、acTL・fcTL・fdAT に組み直す。違う型が混じっていれば Error。

// src/rig/export/sheet.ts
export function layoutSheet(count: number, cellW: number, cellH: number, maxSide: number): { cols: number; rows: number; w: number; h: number } | null;   // 正方形に近い並び。入らなければ null
export function packSheet(frames: readonly RGBAImage[], cellW: number, cellH: number, cols: number): RGBAImage;
export interface SheetTag { name: string; from: number; to: number; loop: boolean }
export function sheetJson(o: { image: string; w: number; h: number; cellW: number; cellH: number; cols: number; count: number; fps: number;
  tags: SheetTag[]; names: string[]; origin: Vec2; character: string; skin: string | null; scale: number }): string;

// src/rig/export/run.ts
/** 本物は ENGINE と IMPORT の関数。試験では偽物を渡す。 */
export interface ExportEngine {
  bake(c: RigCharacter, t: RigTemplate, a: RigAnimation, fps: number, m: AutoMotion): FramePose[];
  solve(c: RigCharacter, t: RigTemplate, pose: FramePose): SolvedPose;
  itemsBounds(items: readonly DrawItem[]): Rect | null;
  render(items: readonly DrawItem[], region: Rect, opt: { scale: number; flipX: boolean; background: [number, number, number] | null }): RGBAImage;
  applySkin(c: RigCharacter, skinId: string): RigCharacter;
}
export function measureExport(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine): RigExportMeasure;
export function runExport(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], e: ExportEngine, png: PngCodec,
  hooks?: { onProgress?(done: number, total: number, label: string): void; signal?: AbortSignal }): Promise<RigExportFile[]>;
```

決まり:

- 扱う種類は `sheet`・`frames`・`gif`・`apng`（`package`・`psd`・`template-psd` は handler が IMPORT の関数で作る）。
- **コマの枠**: 選んだアニメーション全部（スキンを選んでいれば全スキン）の全コマの `itemsBounds` の和 → その範囲で描く → 実際の α の和まで詰める → `padding` を足す。**全コマ同じ大きさ**。`origin` = 枠の中の足もと（root の関節）の位置（scale 後）。
- `measureExport` は描かない（`itemsBounds` の和だけで見積もる）。`tooBig` = シートが `maxSheet` に入らない、または 1 コマが 4096 を超える、またはコマの合計が 6 億画素を超える（GIF は 1 つの動きで 1 億画素も。描いたコマは 1 枚ずつ手放す）。`tooBig` のまま `runExport` を呼んだら RigError('too_large')。
- 名前（ファイル名に使えない字は `_` に）: 基 = `<キャラクター名>` + スキンがあれば `_<スキン名>`。
  sheet（per-anim）= `<基>_<アニメ id>.png` と `.json`／sheet（all-in-one）= `<基>.png` と `.json`（tags にアニメーションごとの範囲）／frames = `<基>/<アニメ id>/<アニメ id>_0001.png`…／gif = `<基>_<アニメ id>.gif`／apng = `<基>_<アニメ id>_apng.png`。
- **sheet の JSON**: `frames`（配列。`filename`・`frame {x,y,w,h}`・`rotated: false`・`trimmed: false`・`spriteSourceSize`・`sourceSize`・`duration`〔ミリ秒〕）と `meta`（`app: "AssetMaker"`・`image`・`format: "RGBA8888"`・`size {w,h}`・`scale`・`frameTags [{ name, from, to, direction: "forward" }]`・`assetmaker { fps, cell, origin, loops, character, skin }`）。
- 進み（`onProgress`）はコマごと。`signal` で止めたら RigError('cancelled')。1 コマ描くごとに待ち（`await`）を入れて、止められるようにする。

試験（`tests/rig-export.test.ts`）: 偽の ExportEngine（四角が動く）で。GIF（ヘッダ・大きさ・コマ数・繰り返しの印・**自前の小さな復号で画素を読み戻して色と透明を確かめる**・256 色を超える絵）／APNG（チャンクの順・CRC・コマ数・sharp で 1 コマ目が読める）／layoutSheet（入る・入らない・1 コマ）／packSheet の画素／sheetJson（JSON として読めて、項目と範囲が合う）／measure と run の枠が同じ・全コマ同じ大きさ・origin／名前の付け方（スキンあり・なし・使えない字）／スキン 2 × アニメーション 2 = 4 組／中止／too_large／進みの回数。

## 5. SHELL

### 5.1 ワークスペースを足す

`p67-contract.md` §6 と同じ手順で、**10 番目 `rig`（名前「アニメ」）** を足す。

1. `WorkspaceId`・`WORKSPACE_IDS`（…, parts, batch, **rig**）・`NAMES`。タブ `<button id="tab-rig" data-ws="rig" data-tip="アニメ (Alt+0)">`（番号 `10`）。**Alt+0**（`Digit0`）。ショートカットの一覧（`shortcuts.ts`）の表記も「Alt+1〜9・0」に。
2. `data-ws-panel="rig"` の欄と `<div id="rig-panel">`。中央に `<section id="rig-stage" hidden>`。`rig` を見ている間は 09 と同じく、ビューアの代わりにこれを出す（戻ればビューアは元の拡大率・位置のまま）。
3. **画像を開いていなくても使える**（`import`・`batch`・`rig`）。`rig` を見ている間はベクター化を走らせない（09 と同じ `deferRun`）。ファイルを開く操作（Ctrl+O・ドロップ）は今までどおり 01 の絵として開く（10 の中のファイル選びは 10 の画面が自分で持つ）。**ただし `#rig-stage`・`#rig-panel` の上へのドロップは、既存のドロップ処理が横取りしない**（10 の画面が受ける）。
4. **タブ 10 個で見切れさせない**: 幅 1440・1280・1145・1000 px で、ファイルを開いた状態（名前 30 文字）でも `#ws-tabs` の `scrollWidth <= clientWidth`。縮める順は今の作り（札 → 番号 → 余白）のまま、しきい値を測って直す。760 px 以下は今の作り（その場で横スクロール・選んだタブが見える）。測った数を報告する。
5. `src/main.ts` に区画 `// ==== [P9] アニメ ====` 〜 `// ==== [P9] アニメ ここまで ====`。09 と同じ遅延読み込みで `src/rig/panel.ts` の `createRigPanel` を呼ぶ（型は §5.2）。`?e2e=1` の `window.__am` に `rig`（読み込んだ後の RigPanel）を足す。
6. `tests/shell.test.ts` を 10 個に。`scripts/e2e-shell.mjs` に: タブ 10 個・Alt+0・4 つの幅で欠けない・375 px でページが横スクロールしない・10 で中央が差し替わり、戻るとビューアの拡大率が保たれる・画像なしで 10 を開ける。ほかの通しの試験でタブの数（9）に頼っている所があれば直す（`data-ws` で選ぶ形はそのまま）。
7. `docs/assetmaker/ui-spec.md` のワークスペースの表を 10 個に。

### 5.2 画面との口（`src/rig/panel.ts`）

```ts
export interface RigHost {
  /** #rig-panel（右の欄）。 */
  root: HTMLElement;
  /** #rig-stage（中央）。表示・非表示は枠が受け持つ。 */
  stage: HTMLElement;
  shell: Shell;
  /** 08 にパーツが 1 つでもあるか。 */
  hasParts(): boolean;
  /** 08 のパーツを取り込みの元にして返す（無ければ null）。 */
  getPartsSource(): Promise<RigSource | null>;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
  save(blob: Blob, filename: string): void;
}
export interface RigPanel {
  setActive(on: boolean): void;
  /** 08 のパーツを取り込む（08 の「10 アニメで動かす」から）。 */
  importFromParts(): Promise<void>;
  isBusy(): boolean;
  /** 通しの試験用（store など）。 */
  readonly debug: unknown;
}
export function createRigPanel(host: RigHost): RigPanel;
```

SHELL は**仮の画面**（`#rig-stage` と `#rig-panel` に「準備中」と出すだけ・`importFromParts` は何もしない）を `src/rig/panel.ts` に置く。UI-1 が本物に差し替える。

### 5.3 08 パーツ側（`src/parts/panel.ts`）

- `PartsPanel` に `getRigSource(): Promise<RigSource | null>` を足す。パーツが無ければ null。書き出しと同じ切り方（重なりは「分ける」= 手前が勝つ・非表示のパーツも含めて `hidden: true`）で、パーツごとに切り詰めた絵と位置・名前・種類（`kind`）を、上（手前）から順に返す。`name` = 作業画像の名前から拡張子を除いた物・`scale: 1`・`skipped: 0`。
- 書き出しの段に「10 アニメで動かす」（副のボタン・`data-tip`「パーツに骨を入れて動かします」）。押すと `PartsHost.sendToRig?.()` を呼ぶ（main.ts が `shell.set('rig')` → 読み込みを待って `rigPanel.importFromParts()`）。パーツが 0 個のときは押せない。
- 08 のほかの動きは変えない。`tests/parts-ui.test.ts`・`e2e-parts.mjs` が通ること（ボタンが 1 つ増えた分の検査を足す）。

## 6. UI-1・UI-2

画面の作りは `p9-ui-spec.md`。ここは部品の分け方だけ。

> **担当の分け方を更新（統合の途中で決めた）**: UI-1・UI-2 の 2 人ではなく、下の 5 人に分ける。画面どうしの口は **`src/rig/ui-types.ts`**（主が持つ。下の `RigSectionCtx` の書き方より、このファイルが正しい）。
>
> | 担当 | 持ち物 |
> |---|---|
> | WORKER | `src/rig/handler.ts`・`src/rig/rig-worker.ts`・`tests/rig-ui.test.ts` |
> | PANEL | `src/rig/panel.ts`（枠・worker とのやりとり・キャラクターの出し入れ = `RigActions`）・`src/rig/rig.css`・`src/shell/shortcuts.ts` の行・`tests/rig-panel.test.ts`・`scripts/e2e-rig.mjs`（§9 の手順 1・2・8・9・11・12） |
> | STAGE | `src/rig/stage.ts`（+ `stage-*.ts`）・`src/rig/rig-stage.css`・`tests/rig-stage.test.ts`・`scripts/e2e-rig-stage.mjs`（手順 3・4 と拡大・下の帯・空のとき） |
> | SECT-A | `src/rig/ui-setup.ts`・`src/rig/ui-bones.ts`（+ `ui-setup-*.ts`・`ui-bones-*.ts`）・`src/rig/rig-setup.css`・`tests/rig-ui-a.test.ts`・`scripts/e2e-rig-parts.mjs`（手順 5・6・7・10） |
> | SECT-B | `src/rig/ui-motion.ts`・`src/rig/ui-export.ts`（+ `ui-motion-*.ts`・`ui-export-*.ts`）・`src/rig/rig-motion.css`・`tests/rig-ui2.test.ts`・`scripts/e2e-rig-motion.mjs` |
>
> 土台（`assetmaker/p9`）には、`stage.ts`・`ui-*.ts`・`rig-worker.ts` の**仮の物**が入っている。持ち主だけが本物に差し替える（ほかの人は触らない）。Node の試験で読む純粋な関数は、CSS を import しないファイル（`ui-export-model.ts` のような名前）に分ける。

- **状態は全部 `RigStore`**（IMPORT の `createRigStore`）。画面どうしは store を通して話す（UI-1 と UI-2 は互いの関数を呼ばない）。再生の時刻だけはステージが持つ。
- **UI-1**: `panel.ts`（4 段の枠・段の開け閉め・元に戻す・worker とのやりとり・`RigPanel`）・`stage.ts`（中央: 絵の再生・骨と関節の表示とドラッグ・拡大と移動・再生の帯）・`rig-worker.ts` と `handler.ts`（`RigRequest` を全部さばく。`createRigHandler(deps)` にして Node で試験する）・`ui-setup.ts`（① 素体）・`ui-bones.ts`（② パーツと骨）。
  `panel.ts` は UI-2 の 2 つを `import('./ui-motion.ts')`・`import('./ui-export.ts')` で入れる。**UI-2 が出す形**:
  ```ts
  // ui-motion.ts / ui-export.ts
  export interface RigSectionCtx {
    root: HTMLElement;                       // その段の中身を入れる要素
    store: RigStore;
    animations(): RigAnimation[];            // 今の向きで使えるプリセット
    request<T extends RigReply['type']>(req: DistributiveOmit<RigRequest, 'id'>, onProgress?: (done: number, total: number, label: string) => void):
      { promise: Promise<Extract<RigReply, { type: T }>>; cancel(): void };
    pickFile(accept: string): Promise<File | null>;
    toast: RigHost['toast'];
    save: RigHost['save'];
    png: PngCodec;
  }
  export function mountMotion(ctx: RigSectionCtx): { dispose(): void };
  export function mountExport(ctx: RigSectionCtx): { dispose(): void };
  ```
  （`DistributiveOmit` は UI-1 が `panel.ts` に書いて export する。）UI-1 は、UI-2 のファイルがまだ無い間、同じ形の仮の物を自分の worktree に置いてよい（統合で UI-2 の物に替わる）。
- **handler**: `psd` = `sourceFromPsd` → `limitSource`／`build` = `limitSource` → `buildCharacter`／`add-variants`／`fit`（関節だけ直した character を返す）／`split`／`fill`／`measure`・`export`（`sheet`・`frames`・`gif`・`apng` は `runExport`。`package` = `packCharacter`・`psd` = `buildRigPsd`・`template-psd` = 人形をガイドにした空の PSD。ファイルが 2 つ以上なら `zipStore` で 1 つにして `<基>-<種類>.zip`）／`unpack`／`cancel`。
  画像は構造化複製で渡る。大きなキャラクターを毎回送り直さない工夫（worker 側で id ごとに覚える等）は任せるが、**長辺 4096・パーツ 40 枚で、書き出しを 3 回続けてもメモリが増え続けない**こと。
- 試験: `tests/rig-ui.test.ts`（handler を Node で: 人形 → 包み → 開き直す・PSD の往復・build・書き出し 4 種が本物のエンジンで通る・中止・エラーの code／画面の純粋な関数）。`tests/rig-ui2.test.ts`（UI-2 の純粋な関数: 見積もりの文・ファイル名・スキンの名前の重複の避け方など）。
- 通し: `scripts/e2e-rig.mjs`（UI-1）と `scripts/e2e-rig-motion.mjs`（UI-2）。手順は `p9-ui-spec.md` §9。既存の通し（`e2e-shell.mjs` など）の形（`--url --out-dir`・Edge を CDP で・結果を数で出す）に合わせる。

## 7. 決まり

- 作業は自分の worktree だけ。`git stash`・`git clean`・`git reset --hard`・枝の切り替え・push は禁止。**依存は足さない**（npm も Python も）。AI サーバには触れない。
- 既存の機能を変えない。自分の持ち物でないファイルは編集しない（要るときは報告）。`src/rig/types.ts` は編集しない。
- 試験は `node --experimental-strip-types --no-warnings tests/<名前>.test.ts`（型の注釈だけを使う。enum・parameter property は使えない）。既存の試験の検査を弱めない。
- 終わる前に: `npx tsc --noEmit` が 0・自分の試験が全部 PASS・`npm run build` が通る・`npm run test:all` が通る（数を報告）。
- コミットは自分の枝へ。`git commit` は**それだけの Bash 呼び出し**で行う（同じ呼び出しに `-n` の付く別のコマンドを混ぜるとフックに止められる）。
- 本番（`D:\AI\tools\vectorize\repo`・ポート 5180・5181）には触れない。サーバを立てるなら自分で決めた空きポートで、終わったら自分が立てた物だけ止める。
- 文言は日本語。短く。説明は `data-tip` か `?` に畳む。数（寸法・件数）で報告する。
- 報告の形: ①作った物（ファイルと行数）②試験の結果（数）③契約から外れた所・決めたこと ④確かめられなかった所。
