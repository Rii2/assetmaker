# 契約書: プロ向けの強化（口・演じる・スタジオ・PSD・動画）

2026-12-23。全体の計画は `plan-v3.md`。型の正本は `src/rig/types.ts`・`src/rig/pose-types.ts`・`src/rig/ui-types.ts`・`src/rig/live/types.ts`・`src/voice/types.ts`・`src/scene/types.ts`。
この 6 本と `docs/assetmaker/pro-*.md`・`plan-v3.md` は**主（設計）だけが編集する**。足りない・合わない所は、直さずに報告する。

## 0. みんなに共通の決まり

- **今の物を変えない**: 新しい項目（`shape`・`level`・`pick`・`curve`・`faces`・`skinKeys`・`markers`・`beat`・`lips`・`guess`・`order`・`trim`・`sounds` など）が無いデータは、画素も音も書き出しのバイトも今と同じ。これを試験で固定する。
- 検査を弱めない。数や並びが設計で変わる所だけ、新しい正しい値へ書き換える（理由を報告に書く）。
- 依存もモデルも増やさない。ダウンロードしない。外へ送らない。
- 純粋な計算と画面を分ける。計算のファイルは DOM を触らない・引数を書き換えない・Node で試験できる。
- 1 ファイルは 400 行を目安に分ける。`src/main.ts` は割らない・触らない。
- 読み込む物（JSON・PSD・返事）は信じない: 型・範囲・数の上限を確かめ、壊れていたら落とすか直す。落ちない。
- 時刻は秒。動きの格子は `KEY_SNAP`（1/24 秒）。角度は度・画面で時計回りが正。左右は「画面で見た左右」。
- 画面に出る文は日本語で、何が起きたか・次に何をすればよいかを書く。専門語は言い換える。

## 1. 口の形・絵の選び方・自由な補間（BASE）

### 1.1 絵の名前から形を読む（`src/rig/family.ts`）

```ts
/** 口の絵の名前 → 形。読めなければ null。half = 半分だけ開いた絵。 */
export function mouthName(name: string): { shape: MouthShape | null; half: boolean };
export function pickAttachment(slotId: string, content: SlotContent | undefined, want: SlotWant | null | undefined, owned?: readonly string[]): Attachment | null;
```

- `mouthName`: NFKC・小文字にそろえ、空白と記号（`_ - / （） ( ) ・ 、`）で語に分け、`口`・`mouth`・`kuchi`・`の` を外す。**残った最初の語**が下の表と完全に同じなら、その形。`half` は、どの語かが `半`・`半分`・`半開き`・`中`・`小`・`half`・`small`・`mid` のとき（形が読めなくても返す）。

| 形 | 語 |
|---|---|
| a | a・aa・ah・あ・ア・ぁ |
| i | i・ih・い・イ |
| u | u・ou・う・ウ |
| e | e・ee・eh・え・エ |
| o | o・oh・お・オ |
| n | n・m・mbp・rest・sil・ん・ン・閉・shut、または `variantTag(name) === 'closed'` |

  - ここまでで読めない時だけ、`.` `:` `[ ]` `【 】` でも切ってもう一度読む（`mouth.a`・`口:あ`・`口【あ】`）。1 語まるごとが「形の語＋番号」なら番号を外す（`あ1`）。前から読める名前の結果は変えない。Web の再生プログラムも同じ決まり。
- 同じスロットに同じ名前の絵は作らない: 足す・移す・名前を変える時、同じ名前（全角半角・大小の違いは同じと見る）が在れば、後から来た方を「笑い目 2」「笑い目 3」にする（40 字を超える時は頭を詰める）。元の絵の名前を変えたら、その色違いの写しの頭も同じ名前に変える。ファイルから開いた名前は変えない。
- 名指し（`want.pick`）は、色違いを着ている間、今出ている絵も写しの 1 つに数える（名前が「元の名前＋空白＋色の名前」で、印・場所・大きさが元と同じ物だけ）。印の絵が 1 枚も無いスロットでも同じ。
- `pickAttachment` の決まる順（上で見つからなければ下へ）。`owned` は今の `activeAttachment` と同じ意味（色違いの写しを先に選ぶ）。
  1. `content` が無い・`active === -1` → null。
  2. `want.pick === null` → null。文字列なら、名前が同じ絵（まず完全一致、次に NFKC・小文字・空白抜きで一致）。`owned` があれば「`pick` の名前そのもの、または `pick` ＋（空白か `（`）で始まる名前」の写しを先に。
  3. `want.shape`（**`slotId === 'mouth'` の時だけ**）: 同じ形の絵。無ければ近い形へ: `a → o, e`／`i → e, a`／`u → o, a`／`e → a, i`／`o → u, a`。`n` は閉じた絵。同じ形に「半分」と「全部」があれば、`level < 0.5` の時は半分を先、それ以外は全部を先。どの形も無ければ `open` の印の絵（`level < 0.5` か形が i・u の時は、半分の絵を先に。無ければ全部の絵）。
  4. `want.tag`: 今の `activeAttachment` とまったく同じ。口のスロットだけは、`open` の絵が無くて母音の絵があれば `a` の順で選び、`closed` の絵が無くて `n` の絵があればそれ。
  5. `variants[active]`。
- `activeAttachment(content, tag, owned)` は残す（結果も同じ）。`skeleton.ts` の `solve` は `pickAttachment` を使う。
- `auto.ts` のまばたき: その目に `pick` のキーが効いている間は、絵もまぶたも自動では閉じない。

### 1.2 自由な補間（新 `src/rig/curve.ts`）

```ts
export function bezierEase(c: EaseCurve, u: number): number;          // u・返り値とも 0〜1 の外へ出る y を許す。x(t) = u を解く（ニュートン 8 回 → 二分法）。同じ引数なら必ず同じ値
export function cleanCurve(v: unknown): EaseCurve | null;             // x は 0〜1・y は -1〜2 に収める。4 つの有限な数でなければ null。1/1000 に丸める
export function curveOfEase(e: Ease): EaseCurve | null;               // in = [1/3,0,2/3,1/3]・out = [1/3,2/3,2/3,1]・inOut = [1/3,0,2/3,1]・linear = [1/3,1/3,2/3,2/3]・step = null
export const CURVE_PRESETS: readonly { id: string; name: string; curve: EaseCurve }[]; // ゆっくり出る・ゆっくり止まる・強いため・行き過ぎて戻る・一気に
```

- `sampleKeys` は `a.curve` があればそれ、無ければ今の `ease`。`curve` が付いたキーの `ease` は、古い読み手のための近い値として残す。
- 倍率（`sx`・`sy`）だけは、両端のキーがどちらも 0 より大きい区間では 0.01 より下げない（行き過ぎる曲線で絵が裏返らないように）。どちらかの端が 0 以下なら、書いてあるとおり。再生・書き出し・Web の再生プログラムで同じ。
- `validateAnimation`・`motion-edit.ts` の読み込み（`cleanKeys`・`cleanSlotTracks`）・`setEase`（第 4 引数 `curve?`。普通の ease を選んだら `curve` を消す）・`setDuration`・`trimKeys`・`ui-motion-model.ts` の指紋が、`curve`・`shape`・`level`・`pick`・`events` を落とさず・取り違えない。
  - `cleanSlotTracks`: `shape` は `mouth` だけ・知らない形は落とす（印は残す）。`level` は 0〜1。`pick` は 40 字までの文字列か null。`tag` が無い・知らない時は null にして残す（`pick` か `shape` があれば）。
- `setDuration`: `events` も同じ割合で動かす（詰める時は、長さの外へ出た物を落とす）。`events` の空の列は、空のまま残す（「合図は無い」と決めた印）。
- **自分で足したパーツの絵の行**: `SlotTrack.slot` に `'@' + パーツの名前` を書けるようにする（涙・汗・効果の絵を、動きの中で出し入れするため。名前が同じパーツを持つキャラクターにだけ効く）。`family.ts` に `slotKey(def: SlotDef): string`（組み込みは id・足した物は `'@' + name`）・`isSlotKey(id: string): boolean`（組み込みの id か、`@` ＋ 1〜40 字）・`slotPoseOf(pose: FramePose | null, def: SlotDef): SlotPose | undefined`（id → 鍵 の順に探す）を足し、`solve`（絵・透明度・描く順の並べ直し）・`validateAnimation`・`cleanSlotTracks` がこれを使う。
- `store.ts`: `view.range` は、`animId` が替わったら null に戻す。`range`・`finish` は覚えない（保存しない）。
- `panel.ts` の `getCurrent()` は `views.includes` でなく `motionFits` を使う。

### 1.3 口パクの動き（`src/rig/lipsync.ts`）

```ts
export function mouthShapes(c: RigCharacter | null | undefined): MouthShape[];      // 口のスロットに在る形（MOUTH_SHAPES の順）。n = 閉じの絵
export function mouthStretch(shape: MouthShape | undefined, level: number): { sx: number; sy: number }; // 口の絵が 1 枚だけのキャラの、口の骨の伸ばし方
```

- `mouthStretch`: 形なし = 今の `0.92 / 1.7`。a `0.95/1.9`・i `1.15/1.15`・u `0.7/1.25`・e `1.1/1.5`・o `0.8/1.6`・n `1/1`。`level` で 1 との間を直線で混ぜる。
- `mouthReadiness`: 母音の絵が 1 枚でもあれば `open` があると見なす。
- `lipSyncMotion(view, o)` に `character?` を足す。`MouthKey` の `shape`・`level` を `tags` へそのまま写す。下あごの開きは `level`（無ければ 1）を掛ける。`character` を渡され、`mouthReadiness` が `no-open` の時は、口の骨の `sx`・`sy` のトラックを足す（立ち上がり 0.05 秒・`linear`）。`shape` の無い `mouth` では、今と 1 バイトも変わらない。
- `recolor.ts`: 口のスロットは、今の印の 2 枚に加えて、在る形の絵も色の写しを作り `Skin.alts` に入れる。写しの名前は、元と同じ形・同じ印に読める物を選ぶ（`copyName`）。

### 1.4 キーの間引き（新 `src/rig/key-reduce.ts`）

```ts
/** 等間隔でなくてよい標本の列 → 少ないキー。どの標本でも、読み直した値との差が tol 以下。 */
export function reduceKeys(samples: readonly { t: number; v: number }[], tol: number, o?: { curve?: boolean }): Key[];
```

- `curve: false`（既定）は直線でつなぐ（`ease: 'linear'`）。`curve: true` は、区間ごとに x を 1/3・2/3 に固定した 3 次の曲線（y1・y2 は最小二乗で解ける）で、できるだけ長い区間を 1 本にする。山と谷は必ずキーにする。
- 始めと終わりは必ずキー。ずっと同じ値なら 1 個。NaN・時刻の逆転は飛ばす。2,000 個の列で 50 ms 以内。

**触るファイル**: `src/rig/family.ts`・`curve.ts`(新)・`key-reduce.ts`(新)・`anim.ts`・`auto.ts`・`skeleton.ts`・`lipsync.ts`・`motion-edit.ts`・`recolor.ts`・`store.ts`・`ui-motion-model.ts`・`panel.ts`（1 行）。試験 `tests/pro-mouth.test.ts`・`tests/pro-curve.test.ts`。

## 2. 声から口（VOICE・SERVER）

### 2.1 `src/voice/`（VOICE）

入口は `src/voice/index.ts`。`scene` や `rig` の実装を import しない（型だけ可）。

```ts
export function toMono(channels: readonly Float32Array[]): Float32Array;
export function mouthFromVoice(pcm: Float32Array, rate: number, o?: Partial<MouthOptions>, profiles?: readonly VowelProfile[]): MouthKey[]; // 台本の無い声
export function mouthFromPhones(phones: readonly Phone[], duration: number, o?: Partial<MouthOptions>): MouthKey[];                       // 時刻の分かる音素
export function alignReading(reading: Reading, pcm: Float32Array, rate: number, profiles?: readonly VowelProfile[]): Phone[];               // 並びだけ → 声の音へ当てる
export function mouthFromReading(reading: Reading, pcm: Float32Array, rate: number, o?: Partial<MouthOptions>, profiles?: readonly VowelProfile[]): MouthKey[];
export function mouthFromText(text: string, duration: number, o?: Partial<MouthOptions>): MouthKey[];                                      // 声の無いセリフ
export function thinMouth(frames: readonly { t: number; shape: MouthShape; level: number }[], duration: number, o?: Partial<MouthOptions>): MouthKey[];
export function speechSpans(pcm: Float32Array, rate: number, o?: { gap?: number; pad?: number; most?: number }): SpeechSpan[];               // しゃべっている所
export function createVowelStream(o?: { profiles?: readonly VowelProfile[] }): VowelStream;
export function makeProfile(takes: ProfileTakes, rate: number, name: string): VowelProfile | string;                                        // 文字列 = 作れない理由
export function profileFromUnknown(v: unknown): VowelProfile | null;
export function cleanMouthOptions(v: unknown): MouthOptions;
export const BUILTIN_PROFILES: readonly VowelProfile[];
```

- **分析**: 16 kHz・モノラルに直す（折り返しの雑音を防ぐ）→ プリエンファシス 0.97 → 窓 1024・刻み 160（実時間は 256 まで）→ ハミング窓 → FFT → ならす（`smear`。高い声の倍音の山で母音を間違えないため）→ メル 30 本 → 対数 → DCT → c1〜c12。
- **標準の見本**: 日本語の長い母音の F1・F2 の公表値（男 a 656/1345・i 305/2101・u 350/1653・e 447/1871・o 422/1102、女 a 763/1568・i 329/2472・u 388/1817・e 472/2232・o 458/1187）と、よくある F3・F4・帯域から、声道のスペクトルの山を計算で作り、同じ MFCC にかけて平均にする。男・女・高い声（女の値を約 1.15 倍）の 3 本。距離はばらつきで割った 2 乗和。3 本のうち、その声の全体に合う 1 本を選んでから判定する（実時間は直近 2 秒で選び直す）。
- **声の有無**: 雑音の床（下から 10% の大きさ）の 3 倍と、最大（99% の点で代用）の 8% の大きい方を超えたら声。ただし、しきいは最大の 1/4 を超えない。戻りは 0.7 倍（行ったり来たりしない）。見本の `noise` は、しきいの下限にだけ使う。長い録音（8 秒より長い）で声が全体の 1% より短い時は、いちばん大きい所に声帯の震えが聞こえれば、そこから測り直す。マイクでは、直近 1 秒の大きさが 3% も揺れない音（うなり・笛）は声としない。
- **開き具合** `level`: `log10(RMS)` の、その声の下と上（10%・95% の点）を 0〜1 に。母音の形は、直近 5 枠の多数決。
- **読みの割り当て** `alignReading`: 母音・ん・っ・間・子音の並びを左から右へ動的計画法で当てる（刻み 10 ms・母音の最短 40 ms・子音 20〜150 ms・`pau` は声の無い所だけ・頭と終わりの無音は自由・ん と っ は 250／350 ms × ゆっくり度まで長くてよい）。読みに書いていない間は、母音・ん・っ の後ろにだけ置く（子音とその母音の間には入れない）。局所の費用 = 見本との距離＋声の有無。当てた結果の時刻は必ず昇順で、全体が声の長さに収まる。
- **口の決まり** `mouthFromPhones`:
  - 母音はその形。同じ母音が続く時（ああ・長音）は、1 つおきに `level 0.6` にして動きを残す。無声の母音（大文字）は `level 0.35`。`mouthFromReading` では、その母音の実際の大きさで `level` を 0.6〜1 に。
  - `m`・`b`・`p`（`my`・`by`・`py` も）は `n`（`o.lips` が false なら飛ばす）。`w`・`f`（`v`・`kw`・`gw`・`fy` も）は `u` の小さい口（`level 0.35`）。ほかの子音は口を閉じず、次の母音の形を `level 0.45` で先に作る（`0.75 × hold ÷ fps` 秒より短い子音は、次の母音の `level` のまま始める）。
  - `N` = `n`（前後が母音で 60 ms より短ければ飛ばす）。`cl`（っ）は直前の形を `level 0.3` に。`pau` は `n`。
  - 台本の無い声（`mouthFromVoice`）でも、`o.lips` なら、こもった音（ま・ば・ぱ行）で閉じる。`level` の下限は 0.15。
- **間引き** `thinMouth`（全部の入口がここを通る）: `o.fps` のコマの頭へそろえる（同じコマに複数あれば長い物が勝つ。`n` は `m/b/p` と間の物を優先）→ 1 つの口は最短 `o.hold` コマ（足りない物は、前後の長い方へ吸わせる。`m/b/p` は `max(1, hold − 1)` コマを守る）→ `o.lead` コマ早める（0 より前へは出さない）→ 頭は必ず `t: 0`・終わりは必ず閉じる → `level` は 0.05 刻み → 同じ物が続けば 1 つに。`o.shapes === false` なら `shape`・`level` を付けず、開きと閉じだけ（`level` 0.5 未満は閉じ・母音の変わり目で小さく閉じる）。どの口を残すかは、順番の処理でなく動的計画法で決める（端から順に吸わせると、後ろほどずれるため）。
- 印は必ず `shape === 'n' ⇔ tag === 'closed'`。1 本の上限は 4,000 個。
- `mouthFromText`: かなは読めるとおりの母音（拗音・促音・長音・「は／へ」はそのまま字の母音）。漢字・英数字は、字の番号から決まる 1〜2 個の母音（同じ文なら必ず同じ）。句読点で閉じる。今の `guessMouth` と同じ長さの割り振り。
- `speechSpans`: `gap`（既定 0.35 秒）より長い静けさで切り、前後に `pad`（既定 0.08 秒）を足す。`most` は区間の数の上限。
- **試験**: 音源フィルターで作った母音（男・女・高い声 × 5 母音）で、標準の見本が 90% 以上。5 母音の並びを当てた境目の誤差の中央値が 30 ms 以下。`thinMouth` の決まりを全部。乱数の列 1,000 本で「昇順・最短のコマ・終わりは閉じ」が崩れない。60 秒の声の `mouthFromVoice` が 3 秒以内。

**触るファイル**: `src/voice/*`（`types.ts` 以外）。試験 `tests/voice.test.ts`（大きければ `tests/voice-*.test.ts`）。

### 2.2 AI サーバ（SERVER・`ai-server/`）

- `POST /api/voice` の返事に `phones: [{p,t,d}]` と `timed: bool` を足す。`p` は `src/voice/types.ts` の `Phone.p` の決まり。エンジンの moras に長さがあれば（VOICEVOX）、`round(秒 / speed × 93.75) / 93.75` を足し合わせて時刻にする（頭の `prePhonemeLength` も数える）。長さが全部 0（AivisSpeech）なら `t = d = 0`・`timed: false`。`mouth`・`wav`・`duration` は今のまま残す。
- `POST /api/voice/reading`（JSON `{text, speaker?}`）→ `{phones: [{p,t:0,d:0}…], timed: false}`。声は作らず、エンジンの `/audio_query` だけを呼ぶ。`speaker` が無ければ先頭の話者。文字数の上限は `/api/voice` と同じ。
- **顔**（新 `face.py`・`face_runner.py`）: `GET /api/face/status` → `{available, running, reason}`／`POST /api/face/frame`（本体 = JPEG・`image/jpeg`・2 MB まで）→ `{face: FaceRaw | null, ms}`／`POST /api/face/stop` → `{stopped}`。
  - 設定 `face_python`・`face_model`（`config.py`・環境変数 `ASSETMAKER_AI_FACE_PYTHON`・`…_FACE_MODEL`）。空・ファイルが無い時は `available: false` と理由の文。
  - 読む係は**別の Python の子プロセス**（MediaPipe の FaceLandmarker・`running_mode=VIDEO`・顔 1 つ・表情の値と行列あり）。親と子は標準入出力で、長さ（4 バイト）＋JPEG を送り、1 行の JSON を受ける。ログは標準エラーへ。起動は最初の 1 枚の時（起動の待ちは 20 秒まで）。60 秒使わなければ自分で終わる。親が終わったら必ず終わる。
  - 同時に 1 枚だけ。処理中に来た物は 429 `{"code":"face_busy"}`。子が落ちたら次の 1 枚で起こし直す（1 分に 3 回まで。超えたら理由を返す）。
  - 1 枚は長辺 1,280 画素まで（超えたら 400）。JPEG でない物・壊れた物は 400。**絵は保存しない・ログにも出さない**。
  - 顔が無い時は `face: null`。`FaceRaw.matrix` は行ごとに 16 個、`shapes` は 52 個の名前つき、`box` は点の外接（絵の比）。
  - 守り（Host・Origin・大きさ・Content-Length）は、今の口と同じ仕組みを通す。
- **画面側**: `src/ai/voice-client.ts` の `VoiceResult` に `phones: Phone[]`・`timed: boolean`（古いサーバなら `[]`・false。中身は検査して正す）と、`readText(text, o?): Promise<Reading>`。新 `src/ai/face-client.ts` の `createFaceLink(o?: {baseUrl?: () => string; fetch?: typeof fetch; timeoutMs?: number}): FaceLink` と `FaceError`（code: `ai_offline`・`unavailable`・`bad_image`・`failed`・`cancelled`）。
- `ai-server/README.md` に、設定と「映像は PC の外へ出ない・保存しない」を書く。
- **試験**: 偽の係（台本どおりの JSON を返す Python）で、起動・1 枚・顔なし・忙しい・落ちて起き直す・止める・使えない理由。偽のエンジンで、長さあり／なしの `phones`。`tests/face-client.test.ts`・`tests/voice-client.test.ts`（偽の fetch）。本物の係の試験は `real` の印を付け、既定では流さない。

**触るファイル**: `ai-server/*`・`src/ai/voice-client.ts`・`src/ai/face-client.ts`(新)・上の試験。`config.local.toml` は触らない（主が書く）。

## 3. スタジオの部品（KEYS）

全部 DOM なし。`AnyRef`・`KeyClip`・`ComposeOptions` ほかは `pose-types.ts`。

```ts
// src/rig/slot-keys.ts — 絵の差し替え・透明度・描く順
export function setSwap(a: RigAnimation, slot: string, t: number, want: SlotWant): RigAnimation;   // 同じ時刻なら上書き。直前と同じ中身のキーは作らない
export function setAlpha(a: RigAnimation, slot: string, t: number, v: number): RigAnimation;        // 繰り返す動きは、最初と最後の値をそろえる
export function setZ(a: RigAnimation, slot: string, t: number, z: number): RigAnimation;            // -400〜400（組み込みの動きが 400 まで使う）
export function swapAt(a: RigAnimation, slot: string, t: number): SwapKey | null;
export function swapLabel(k: SlotWant): string;                                                    // 「閉じ」「あ」「い（小）」「笑い目」「出さない」「そのまま」
// src/rig/event-keys.ts — 合図
export const EVENT_MAX = 200; export const EVENT_CHOICES: readonly { name: string; label: string }[]; // step 足音・land 着地・hit 当たり・voice 声・effect 効果
export function addEvent(a: RigAnimation, t: number, name: string, seed?: readonly { t: number; name: string }[]): RigAnimation; // events が無い動きは、seed（自動の合図）を写してから足す
export type EventRef = Extract<AnyRef, { kind: 'event' }>;
export function renameEvent(a: RigAnimation, ref: EventRef, name: string): RigAnimation; export function removeEvents(a: RigAnimation, refs: readonly EventRef[]): RigAnimation; export function cleanEventName(s: string): string;
// src/rig/key-ops.ts — どのキーもまとめて
export function refId(r: AnyRef): string; export function parseRef(id: string): AnyRef | null;   // 骨 = `骨|種類|時刻`・絵 = `@スロット|種類|時刻`・合図 = `!名前|時刻|番号`（時刻は小数 6 桁）。名前の中の `|` と `%` は %7C・%25 にする
export function listRefs(a: RigAnimation): AnyRef[]; export function refExists(a: RigAnimation, r: AnyRef): boolean;
export function moveRefs(a: RigAnimation, refs: readonly AnyRef[], dt: number): { anim: RigAnimation; refs: AnyRef[]; dt: number };
export function scaleRefs(a: RigAnimation, refs: readonly AnyRef[], pivot: number, factor: number): { anim: RigAnimation; refs: AnyRef[] };
export function deleteRefs(a: RigAnimation, refs: readonly AnyRef[]): RigAnimation;
export function copyRefs(a: RigAnimation, refs: readonly AnyRef[]): KeyClip | null;
export function pasteClip(a: RigAnimation, clip: KeyClip, at: number, o?: { mirror?: boolean }): { anim: RigAnimation; refs: AnyRef[]; dropped: number } | string; // 文字列 = 貼れない理由
export function setEaseRefs(a: RigAnimation, refs: readonly AnyRef[], ease: Ease, curve?: EaseCurve | null): RigAnimation;
export function mirrorMotion(a: RigAnimation): RigAnimation;                                       // 左右を入れ替える（骨・スロットの L/R と、角度・横の向き）。2 回で元に戻る
export function shiftMotion(a: RigAnimation, dt: number): RigAnimation;                             // 繰り返す動きは輪のまま回す（始まりの姿勢が変わる）。1 回きりは端で止める
// src/rig/compose.ts — 重ね合わせ
export function maskBones(m: ComposeMask, f: RigFamily): ReadonlySet<string>; export function maskSlots(m: ComposeMask): ReadonlySet<string>;
export function composeMotion(base: RigAnimation, over: RigAnimation, o?: Partial<ComposeOptions>): RigAnimation;
export function extendMotion(a: RigAnimation, duration: number): RigAnimation;                    // 繰り返す動きを輪のまま並べて、duration 以上の長さにする（回数は切り上げ・20 秒まで）。1 回きりの動きは、終わりの姿勢のまま伸ばす。元の方が長ければ、そのまま返す
// src/rig/contact.ts — 足の固定
export function findContacts(c: RigCharacter, t: RigTemplate, a: RigAnimation): ContactRange[];
export function pinContacts(c: RigCharacter, t: RigTemplate, a: RigAnimation, ranges: readonly ContactRange[]): RigAnimation;
// src/rig/pose-store.ts — 自分のポーズ集（localStorage `assetmaker.rig.poses`）
export function createPoseStore(storage?: Pick<Storage, 'getItem' | 'setItem'>): { list(): readonly SavedPose[]; add(p: Omit<SavedPose, 'id'>): SavedPose | null; rename(id: string, name: string): void; remove(id: string): void; subscribe(cb: () => void): () => void };
```

- どの操作の後も `validateAnimation` が空。繰り返す動きの 0 秒と終わりのキーは、今の `moveKeys`・`deleteKeys` と同じ扱い（骨のキーは、今の関数を中で使う）。絵の差し替え・描く順・合図は、終わりのキーを持たなくてよい。
- 上限（1 トラック `MOTION_MAX_KEYS`・合図 200）を超える分は入れず、数を返す。
- 貼り付け: 骨格の型が違えば断る。向きは違ってもよい（貼った後に確かめるのは人）。`mirror` は左右を入れ替えて貼る。同じ時刻のキーは上書き。長さをはみ出す分は、1 回きりの動きなら長さを伸ばし、繰り返す動きなら落とす（`dropped`）。
- `mirrorMotion`: 角度の符号と L/R の決まりは `pose-edit.ts` の `mirrorPose` と同じ表を使う（写さず import する）。横向き（`side`）は L と R が奥と手前なので、入れ替えだけにして角度は変えない。口の形・印は変えない。
- `composeMotion`: `replace` は、覆う骨とスロットを、区間 `[start, 終わり)` の間だけ `over` の物にする。前後 `fade` 秒は 2 つの間を混ぜる。`add` は角度と位置は足し算・倍率は掛け算。混ざる所だけを 1/24 秒で標本にし、`reduceKeys`（角度 0.25 度・位置 0.002・倍率 0.004）で間引く。混ざらない所のキーは、元のキーのまま（時刻だけずらす）。長さと繰り返しは `base` のまま。`amount` は混ぜる割合。`over` の `events` は区間の分を足す。
- `findContacts`: 骨の先（足・四足は前足も）の位置が、動きの中で体の大きさの 3% より動かない間を返す。`pinContacts`: その間、先の位置を区間の始めの位置に、2 本の骨の逆算（`pose-edit.ts` の物を使う）で合わせて焼き込む。届かない時は伸び切る所まで。
- `extendMotion`: 1 周ぶんのキー（骨・絵・透明度・描く順・合図）を、周の数だけ時刻をずらして並べる。つなぎ目の「終わりのキー」と「次の頭のキー」は 1 つにまとめ、どの時刻でも元の動きの同じ位相の姿勢と一致する。1 トラックの上限を超える時は、入る周の数まで。
- **試験**: 組み込みの動き全部で、`mirrorMotion` 2 回・コピーして貼る・`shiftMotion` を行って戻す、が元と 24 時刻で一致。`composeMotion` は、覆わない骨が 1 つも変わらない・区間の外が同じ・`amount: 0` で同じ。`pinContacts` の足のずれが 0.75 画素以下。

**触るファイル**: 上の新しいファイルだけ（既存は読むだけ。要る関数が export されていなければ報告）。試験 `tests/key-ops.test.ts`・`tests/compose.test.ts`・`tests/contact.test.ts`。

## 4. 演じる（LIVE・`src/rig/live/`）

型は `src/rig/live/types.ts`。絵の顔は `RigFace`（向き・視線・まぶた・まゆ）と骨だけで動かす。新しい骨は作らない。

```ts
// map.ts
export function headAngles(matrix: readonly number[]): { yaw: number; pitch: number; roll: number };   // 度。向きの符号は「写っている人から見て、右を向く・上を向く・右へかしげる」が正
export function calibrate(samples: readonly FaceRaw[]): FaceCalib | string;                              // 15 枚以上の中央値。ばらつきが大きければ理由の文
export function calibFromUnknown(v: unknown): FaceCalib | null;
export function faceToLive(raw: FaceRaw, calib: FaceCalib | null, o: LiveOptions): LiveParams;
// filter.ts
export function createLiveFilter(): { step(p: LiveParams, dt: number, smooth: number): LiveParams; reset(): void }; // One-Euro。まばたきと口は速く通す
export function createLiveTracker(): { push(p: LiveParams | null, now: number): void; at(now: number): { params: LiveParams; seen: boolean } }; // 見失い: 0.3 秒は最後の値・そこから 0.5 秒で正面へ。seen = false の間は自動のまばたき
// pose.ts
export function livePose(c: RigCharacter, t: RigTemplate, p: LiveParams, o: LiveOptions, rise: number): FramePose;
export const liveRise: (c: RigCharacter, t: RigTemplate) => number;                                      // browRise(c, headShape(c, t).ry)
// record.ts
export function createRecorder(o: RecordOptions): { push(t: number, pose: FramePose): void; readonly seconds: number; finish(to: { view: RigView; family: RigFamily; mouth?: Partial<MouthOptions> }): RigAnimation | null };
// manual.ts — 道具なしで演じる盤（マウスの位置 = 顔の向き・押している間 = まばたき・キー A I U E O = 口）
export function manualParams(s: { x: number; y: number; blink: boolean; mouth: MouthShape | null; tilt: number }): LiveParams;
// source.ts — 全部をまとめて RigLiveSource にする
export function createLiveSource(d: { character(): RigCharacter; template(): RigTemplate; options(): LiveOptions; now?(): number }): LiveRig;
export interface LiveRig extends RigLiveSource {
  setFace(p: LiveParams | null, at: number): void; /* 見失いは、写した時刻 at でなく届いた時刻で数える（遅い PC で「見えない」に落ちないため） */ setMouth(m: LiveMouth | null): void; setManual(p: LiveParams | null): void;   // 口は マイク → 手 → カメラ の順に強い
  startRecord(o: RecordOptions): void; stopRecord(): RigAnimation | null; readonly recording: boolean; readonly seconds: number;
}
// mic.ts・camera.ts — ブラウザだけの薄い所（getUserMedia・AudioContext・canvas → JPEG）。計算は持たない
export function openMic(o: { deviceId?: string; profiles?: readonly VowelProfile[] | null; onFrame(f: VowelFrame, loudness: number): void; onError(text: string): void }): Promise<MicLive>; // MicLive・CameraLive・LiveDevice の形は types.ts。音は 48 kHz で録る（録り始めは startRecord）
export function listDevices(kind: 'camera' | 'mic'): Promise<LiveDevice[]>;
export function openCamera(o: { deviceId?: string; link: FaceLink; onFace(raw: FaceRaw | null, at: number): void; onError(text: string): void }): Promise<CameraLive>;
export function readVideoFaces(file: Blob, link: FaceLink, o: { fps: number; onProgress(p: number): void; signal: AbortSignal }): Promise<{ t: number; raw: FaceRaw | null }[]>;
```

- **鏡**（`mirror: true`）: 写っている人の右 = 画面の右。L（画面の左の目・まゆ）= その人の左の目。`mirror: false` は逆で、向かい合った相手のように動く。符号は、同じ写真と、その左右を返した写真の両方で確かめる。
- 効き: 向き = 較正からの差 ÷（yaw 28 度・pitch 20 度）を -1〜1 に。`roll` はそのまま度（±25 まで）。視線は `eyeLook*` の差。まぶたは `eyeBlink*` を、較正の値〜0.75 で 0〜1 に伸ばす（0.85 以上で 1・いったん閉じたら 0.75 を下回るまで開かない）。見開きは `eyeWide*`。まゆは `browInnerUp`・`browOuterUp*`・`browDown*`、傾きは `browDown` − `browInnerUp`。
- 口（カメラ）: `jawOpen` と口の開きで `level`。すぼめ（`mouthPucker`・`mouthFunnel`）が強ければ、開きが小さい時 u・大きい時 o。横へ引く（`mouthStretch*`・`mouthSmile*`）が強ければ、開きが小さい時 i・大きい時 e。ほかは a。`level < 0.12` は n。
- `livePose`: `withFace` で顔を入れ、`head.rot = roll`・`neck.rot` と `chest.rot` に少し分け（0.3・0.12）、`turnX/Y` を `head.tx/ty` にも少し（体の大きさの 1.2%）、`shiftX/Y` は `chest.tx/ty`。口は `slots.mouth = {tag, shape, level}`。切った所（`parts`）は 0。`gain` を掛けた後で上限に収める。
- **録り**: `push` は自動の動き（息・揺れ）を掛ける前の姿勢を受ける。`finish` は `RecordOptions.fps` の格子にそろえ、骨ごとに `reduceKeys(…, {curve: true})`（許す差 = 角度 0.35 度・つまみ 0.02・位置 0.0015 × `thin`）、口は `thinMouth`。動かなかった骨は入れない。コマが 0.25 秒より長く来なければ「穴」とみなし、その間は口を閉じ、まぶたは両端の開いている方にする（首や体は直線でつなぐ）。長さは `KEY_SNAP` に切り上げ・0.25〜20 秒。20 秒で録りを止める（`seconds` で分かる）。
- 録った物を今の動きへ重ねるのは、`composeMotion`（§3）の役目。ここではしない。`RigLiveSource.over` は画面が決める（`createLiveSource` は付けない）。
- **音と動きの頭をそろえる**: `startRecord` は、その時からの秒で `push` を受ける。マイクの音は `MicLive.startRecord` を同じ瞬間に呼んで録る（画面の仕事）。
- **ブラウザの所**: 映像は 480×360 くらいに縮めて JPEG 0.8。`send` が `'busy'` なら、その 1 枚は捨てる。絵が替わっていなければ送らない（`getVideoPlaybackQuality().totalVideoFrames` で見る）。1 秒に 30 枚まで。止めたら `MediaStreamTrack.stop()` と `AudioContext.close()` を必ず呼ぶ（赤い印が消える）。許しが出ない・機械が無い時は、次に何をすればよいかの文。`readVideoFaces` は、コマの頭へ送って 1 枚ずつ読む（`'busy'` は待って出し直す）。
- **試験**: `faceToLive` の符号を鏡あり／なしで。較正の後、同じ顔を渡すと全部ほぼ 0。まぶたの行ったり来たりが無い。見失いの時刻。録り → `sampleAnimation` で読み直した差が許す差以内・20 秒の震える列（1 秒 12 個を超えるキーが要る = およそ 4 Hz より速い）は、口込みで 600 個以下。元気な演技（1〜3 Hz）は、数より動きを残す方を取る（許す差を広げるのは 6 倍まで。1,000〜1,700 個になる事がある）。`livePose` が `validateAnimation` に通る動きになる。

**触るファイル**: `src/rig/live/*`（`types.ts` 以外）。試験 `tests/live.test.ts`。

## 5. 画面（第 2 波）

`pro-ui-spec.md` に書いた。配線（WIRE・同 §1）とステージ（STAGE・同 §2）は第 2 波、残りは第 3 波。

## 6. PSD の取り込み（PSD）

ねらい: **レイヤーの名前が整っていない PSD を、そのまま開いても、元の絵と同じ見た目で骨が入り、口とまばたきが動く**。

### 6.1 読み方（`src/rig/source.ts`・新 `src/rig/psd-read.ts`）
- `readPsd(…, { useRawData: true })` で構造だけを読み、レイヤーを 1 枚ずつ `getLayerImageData` で展開 → 切り詰め → 色・マスク・不透明度 → 次へ。**全部を同時に持たない**。長辺が 4,096 を超える PSD は、1 枚ごとに縮めてから持つ。
- 上限: 切り詰めた後の合計 4 億画素（今の数のまま。数える物を「宣言」から「中身」に変える）・レイヤー 2,000 枚・1 枚の宣言 2.7 億画素。
- **マスク**: ラスターのマスク（既定の色・無効・位置）を α に掛ける。**クリッピング**: 下のレイヤーの α の中だけに出す。クリッピングされた絵は、その名前が別のスロットと読めない限り、**下のレイヤーに合成して 1 枚にする**（影・ハイライト。合成モードは `src/export/psd-composite.ts` の計算を使う）。
- **役割だけの名前**（線・線画・主線・塗り・下塗り・ベース・影・陰・ハイライト・光・line・lineart・color・fill・base・shadow・shade・highlight・light・multiply）の子が 2 枚以上で、子の過半がそうなら、そのグループは 1 枚に合成する。
- `source.notes`: 縮めた（元の大きさ → 今）・マスクを反映した枚数・クリッピングを合成した枚数・合成した線と塗りのグループ数・消したはぐれ点の数・背景を外した。
- **背景**: 名前が 背景・background・bg・用紙・紙・paper で、画面の 98% 以上を 1 色の不透明で覆う絵は読み飛ばす。
- **はぐれ点**: 1 枚の絵の中で、いちばん大きな塊の面積の 0.05% より小さく、ほかの塊から画面の長辺の 6% より離れた塊と、画面の縁に張り付いた厚さ 2 画素以下の線を消す。近くの点（ほくろ・飛沫）は残す。

### 6.2 名前（新 `src/rig/slot-names.ts` へ辞書を移してよい）
- 足す: 肩 → 上腕（同じ側に 腕・前腕 があれば、腕 → 前腕。無ければ 肩 も 腕 も上腕の扱い）／髪・頭髪・頭の髪 → 前髪が別に在れば頭に付く自分のパーツ、無ければ前髪／額当て・ひたいあて・額あて・鉢巻・はちまき・バンダナ・カチューシャ → `headAcc`／ズボン・パンツ・ボトムス → `hips`（胴と別に在る時）／両目・左目・右目・両眉 も今の決まりで読めることを確かめる。
- **付ける骨が名前で分かる物**は、その骨に付けた自分のパーツにする: 眼鏡・メガネ・ゴーグル・頬・ほほ・チーク・ほくろ・そばかす・傷・ひげ・涙・汗・角・リボン・アホ毛 → head／マフラー・スカーフ・首輪 → neck／ネクタイ・羽・翼・リュック → chest／ベルト・刀・剣・鞘・ポーチ → hip。
- **目の部品**（白目・黒目・瞳・虹彩・瞳孔・まつ毛・まつげ・アイライン・二重・目のハイライト・eyewhite・iris・irides・pupil・eyelash・eyeline）は、左右ごとに重ねて 1 枚の目にする（替えの絵が在る「目」のグループとは混ぜない）。
- グループの名前が当たっても、**子の名前が別のスロットに当たれば子の名前を優先**する（「顔」の中の「目」「口」）。
- 口のグループの子の名前は `mouthName` で読める形のまま残す（「a」「I」「O」）。名前に意味の無い子は「基本」（最初に見えている物）・「絵 2」「絵 3」…にする（`guess` の時だけ）。

### 6.3 左右 1 組の 1 枚（新 `src/rig/pair-split.ts`）
```ts
export function splitPairImage(layers: readonly RigSourceLayer[], center: number): { left: RigSourceLayer; right: RigSourceLayer }[] | null; // 全部の替え絵を同じ線で切る。片方しか無ければ null
export function splitPair(c: RigCharacter, t: RigTemplate, slotId: string): { character: RigCharacter; count: number } | string;
```
- 正面と斜めで、左右の印の無い対の名前（目・眉・耳・もみあげ・手・足 など）の絵が、縦のすき間をはさんだ 2 つのまとまりに分かれていれば、左と右のスロットへ分ける。替え絵（開き・閉じ）は、全部を合わせて決めた 1 本の線で切る。

### 6.4 当てる（新 `src/rig/guess.ts`・`BuildOptions.guess`）
```ts
export function isPlainName(name: string): boolean; // 「レイヤー 12」「Layer 3 copy」「選択部分から」「選択範囲」「挿入されたイメージ」「無題」「名称未設定」「グループ 1」「画像 2」、数字だけ、空
export function guessSlots(layers: readonly RigSourceLayer[], t: RigTemplate, taken: ReadonlySet<string>, box: Rect): { index: number; slot: string | null; bone: string; score: number }[];
```
- 相手は、見えている物だけ（見えていない物は未割り当てのまま）で、次の 2 通り。
  1. 名前に意味が無い物（`isPlainName`）。
  2. **名前は在るが読めない物**（12-24 に足した）: スロット・付ける骨の分かる物・目の部品・役割だけの名前・背景・無視する名前の、どれでもない名前（「服」「うで装備」「tops_new」など）。描く人ごとに名前は違うので、読めないだけで絵が見た目から消えてはいけない。スロットに入れるのは点が 0.55 以上の時だけにして、それ未満は、重なりがいちばん大きい骨の自分のパーツにする（名前はレイヤーの名前のまま）。`guess` を渡さない時は、今までどおり未割り当て。
- 比べる形は、素体の人形（`mannequin.ts` の `buildMannequin`）のスロットごとの絵を、`fitGlobal` と同じ写し方で絵の外接に合わせた物。長辺 192 くらいの格子で、重なりの割合・重心の近さ・大きさの比から点を付け、点の高い順に 1 つずつ決める。手首・足首の先まで 1 枚の絵は、前腕＋手・すね＋足先を合わせた形とも比べる。後ろ髪は、頭より大きく、頭の絵より奥に在る物だけ。
- 決め手の弱い物（点が 0.35 未満）はスロットに入れず、**重なりがいちばん大きい骨に付けた自分のパーツ**にする（見た目が欠けない）。
- 名前で決まった物を動かさない。1 つのスロットに 2 枚を当てない。
- 名前の後ろの番号・コピー（「前髪 2」「左目のコピー」「brow_L copy 3」）は外して読む。同時に見えている 2 枚目は、今の決まり（目・まゆ・口は 1 枚に重ねる・ほかは同じ骨の自分のパーツ）。替え絵の名前だけの時（「口_あ」「口-あ」「目 閉じ」「mouth_a」= スロットの名前 + 形や印の名前）は、`口/あ` と同じに読む。
- `notes`: 「名前の無いレイヤー 7 枚を、形と場所から当てました」「2 枚は、近い骨に付けた自分のパーツにしました」「名前を読めないレイヤー 3 枚（服・胸・うで装備）は、近い骨に付けた自分のパーツにしました」（名前は 3 つまで・あとは「ほか n 枚」）。

### 6.5 重なりの順（`BuildOptions.order`）
- `psd` は `zFromOrder` で描いた順に。`auto` は、見えている絵どうしが 24 画素以上重なる組のうち、素体の順と描いた順が逆の組が 1 つでもあれば `psd`、無ければ `template`。`keepOrder` の元は、今までどおり描いた順。関節の下を埋めるかどうかは、順とは関係なく `fillHidden` に従う。`auto` が `psd` を選んだ時は `notes` に出す（「重なりの順は、PSD のままにしました」）。

### 6.6 絵だけ差し替える（新 `src/rig/replace-art.ts`）
```ts
export function replaceArt(c: RigCharacter, t: RigTemplate, given: RigSource): { character: RigCharacter; replaced: number; added: number; notes: string[] };
```
- 割り当ては `addVariants` と同じ読み方。スロットと、バリエーションの名前（NFKC・小文字・空白抜き）で合わせ、合った物は **id を保って**絵と位置だけを替える。合わない新しい絵は足す。PSD に無い物は残す。関節・スキン・重なり順・自分の動き・いつもの顔・変形の設定は触らない。
- 色違いの写し（`Skin.alts`・写しの絵）は前の絵のまま残し、「色違い N 枚は前の絵です。もう一度作り直してください」と出す。

### 6.7 そのほか
- `handler.ts`: `replace-art`・`split-pair` を受ける。`template-psd` は `job.psdSide`（長辺）で大きな PSD を出す（人形のガイドも同じ倍率・縦横比は素体と同じ）。`sanitizeJob` は `psdSide`・`trim` を正す（`trim` は §9 の担当が使う）。`export` の `sounds` は `runExport` の `hooks.sounds` へそのまま渡す。

### 6.8 試験 `tests/psd-import.test.ts`
- 利用者の絵は使わない。**同じ作りの PSD を試験の中で描く**: 斜めの SD の体を、「背景」「挿入されたイメージ」（奥の棒）「右肩」「右腕」「右手」「選択部分から」（後ろ髪・すね＋靴 2 枚・太もも 2 枚・胴）「顔」・グループ「目」（「閉じる」「選択部分から」・どちらも両目で 1 枚）・グループ「口」（「O」「E」「U」「I」「a」は非表示・「挿入されたイメージ」）「眉」（両方で 1 枚）「髪」「左もみあげ」「右もみあげ」「前髪」「ひたいあて」「左肩」「左腕」「左手」の名前と並びで作る。
- 合格: `quarter-sd` で `guess: true, order: 'auto'` → 手足 12・胴・頭・後ろ髪・前髪・もみあげ 2・目 2・まゆ 2・口が正しいスロットに入る。奥の棒は自分のパーツ。基準の姿勢の絵と、PSD を重ねた絵（背景抜き）の差が 2 を超える画素が 0.5% 以下。口の形が 6 つ（`mouthShapes`）。まばたきで閉じた目が出る。
- 大きいキャンバス: 全レイヤーが画面いっぱい（宣言の合計が 4 億画素を超える）で中身は小さい PSD が開ける。同時に展開しているのは 1 枚だけ（展開の関数を差し込めるようにして、数で確かめる）。33 枚 × 4,988 × 5,044 の本物の PSD での確かめ（メモリ 1.5 GB 以内・20 秒以内）は主が行う。
- マスク・クリッピング・合成モード・線と塗りのグループ・目の部品・左右の分け・絵の差し替え（id が同じ・関節が同じ）・はぐれ点・背景。

**触るファイル**: `src/rig/source.ts`・`assign.ts`・`handler.ts`・`psd-out.ts`・`layer-image.ts`・新しいファイル（`psd-read`・`slot-names`・`pair-split`・`guess`・`replace-art`）・必要なら `src/export/psd-composite.ts`（計算を export するだけ）。試験 `tests/psd-import.test.ts`・既存の `rig-io` への追記。

### 6.9 合う素体を選ぶ（SUGGEST・PSD の後）
ねらい: **最初の画面から PSD を開くだけで、その絵に合う素体（斜めの SD など）で骨が入る**。素体は取り込んだ後では替えられないので、組み立てる前に決める。
```ts
// types.ts（主が足す）
export interface TemplateRank { id: string; score: number }                  // 0〜1。高いほど合う
export interface TemplatePick { templates: RigTemplate[]; mode: 'auto' | 'hint' }
//   auto = 今の素体（req.template）よりはっきり合う物があれば、それで組み立てる。hint = 組み立ては req.template のまま、点だけ返す
RigRequest 'build' に  pick?: TemplatePick                                    // 省略 = 今までどおり
RigReply 'character' に  ranks?: TemplateRank[]                               // pick を渡した時だけ。点の高い順。選んだ素体は character.templateId で分かる
// 新 src/rig/suggest.ts
export function rankTemplates(source: RigSource, templates: readonly RigTemplate[], o: BuildOptions): TemplateRank[];
export function chooseTemplate(ranks: readonly TemplateRank[], currentId: string): string;   // currentId のままか、替える先
```
- **比べ方**: 絵を長辺 512 くらいに縮めた写しを 1 度だけ作り、素体ごとに小さいまま組み立てて（名前と `guess`）、スロットごとに「絵の形」と「素体の人形の形」（`fitGlobal` と同じ写し方）の重なり ÷ 合わせた広さを出す。頭・胴・腰・手足 12・目・口の平均（広さでは重み付けしない。髪・服・飾り・自分のパーツは数えない）。読めたスロットの割合も点に入れる（1 つしか当たらない素体が高い点にならない）。
- 向き（正面・斜め・横）と頭身が分かれるように、左右の手足の位置の差・目の位置・頭と体の高さの比が点に効くことを試験で確かめる。効かない時は、その 3 つを別の点として足してよい。
- **四足**の素体は、前足・後足・しっぽ・マズルのような四足だけの名前が 2 つ以上ある時だけ比べる相手に入れる。反対に、前足か後ろ足の名前が在って人の腕の名前が無い時は、人型を外す（しっぽとマズルだけなら獣人かもしれないので、人型も残す）。四足の名前は種類で数える（左右や、しっぽの 3 分割は 1 つ）。自分で読み込んだ素体（組み込みでない物）も、ふつうに比べる。
- `chooseTemplate`: いちばん高い点が 0.3 未満、または今の素体との差が 0.05 未満なら、今のまま（迷う時は勝手に替えない）。同じ点なら並びの早い方。
- 選んだ時の `notes`（先頭）: 「素体は、絵の形から「斜めの SD」にしました」。
- 速さ: 33 枚 × 4,988 × 5,044 の PSD（中身だけ持った後）で、11 種ぜんぶ比べて 1.5 秒以内。
- 試験 `tests/pro-suggest.test.ts`: 組み込みの素体 11 種それぞれの人形を、大きさ・位置・線の太さを変えて PSD の元（`RigSource`）にし、名前つき／名前なしの両方で、その素体が 1 位になる（名前なしの四足は除く）。髪と服の大きな塊を足しても替わらない。空・1 枚だけ・全部非表示・名前だけ合って形がまるで違う絵で落ちない。`pick` を渡さない `build` の返事は、今とバイトまで同じ。

**触るファイル**: 新 `src/rig/suggest.ts`・`tests/pro-suggest.test.ts`・`src/rig/handler.ts`（`build` の所だけ）。

### 6.10 分けて描いた手足・隠した絵・大きな PSD・紙を広げた差し替え（12-25 の洗い出しの直し）
- **番号で分けた手足**: 同じ側の同じ手足の名前（番号・「コピー」を外すと同じになる物。`左足1・2・3`・`arm_L_1〜3`・`左脚・左脚 のコピー`）が 2〜3 枚とも見えていて、互いにほとんど重ならず、付け根から先へ順に並んでいれば、番号ではなく**場所の順**（体に近い方から）で、3 枚なら 上腕→前腕→手・太もも→すね→足先、2 枚なら今の「左足」2 枚と同じ分け方で入れる。
  - 順に並んでいると言えない時（離れすぎ・2 枚が横に並ぶ・4 枚以上）は、同じ骨に固めず、**未割り当て**へ出す（② で開いて、手で入れられる）。黙って手足が体から外れた姿で動かさない。
  - 変えない物: 同じ所に重なる組（`左腕_線`・`左腕_塗り`）は 1 枚に重ねる・手足の名前のグループの中の 1・2・3・試験 `psd-names` が決めている形。
- **「足」がすねの時**: 同じ側に太もも（もも・thigh）が在り、すねが空いていて、足先に別の見えている絵（靴・足首・foot）が離れて在り、「足」がその間に在る時は、「足」はすね（legLower）。「太もも・すね・足・靴」の 4 枚と、足に靴を重ねて描いた物は、今のまま足先。腕の「二の腕・手・手袋」は変えない。
- **隠した絵だけが残った時**: 未割り当てが、PSD で隠してあった絵だけなら ③ で開く（見えていた絵が 1 枚でも残れば ②）。隠した絵の一覧は ② に残す。取り込んだ知らせに「隠してあった絵 1 枚は、② の未割り当てに在ります」を足す。
- **レイヤーの画面で開けない PSD**: 最初の画面などに落とした PSD がレイヤーで開けない時の知らせは、英語の理由を出さず「この PSD はレイヤーが大きすぎて、レイヤーの画面では開けません」（ほかの理由なら「この PSD は、レイヤーのままでは開けませんでした」）とし、〔アニメで開く〕を付ける（「キャラを動かす」と同じ入口へ同じファイルを渡す。押したら、1 枚の絵としての読み込みはやめる）。押さなければ、今までどおり 1 枚の絵で続ける。
- **紙の大きさが違う PSD で差し替える時**: 縦横の比が違う時は、名前で合った絵どうしの外接の四角から、倍率 1 つと横・縦のずれを求めて合わせてから入れる（合った絵が 3 枚以上で、合わせた後の残りのずれの中央値が長辺の 2% 以下の時だけ。そうでなければ今のまま）。合わせた時も合わせられなかった時も、下の知らせの 1 件目で言う（「紙の大きさが違うので、前の絵に合わせて置きました」／今の注意の文）。比が同じ PSD でも、紙の幅だけで合わせた時のずれ（合った絵の外接の差の中央値）が長辺の 2% を超え、合わせれば 2% 以下になる時（全周を広げた紙・絵を丸ごと動かした物）は、**全身の絵が 1 つの塊のままずれている時だけ**（見えている新しい絵が、今出している絵のスロットの 8 割以上の枚数在り、名前で合う物が半分以上で、合わせなくても元の所に在る絵〔0.5% 以下〕が 2 割より少なく、合わせた後に 7 割以上が 1% 以下）、同じように合わせて「絵の位置が前とずれていたので、前の絵に合わせて置きました」と言う。首を伸ばした・腕を動かした・一部だけを描き直した PSD は、描いた所に置く。大きさだけ違う PSD（ずれ 2% 以下）の結果は 1 画素も変えない。

## 7. 11 動画（SCENE）

### 7.1 直す不具合
1. `castMotions`: `motionFits` を使う（斜めのキャラで、正面で作った自分の動きが使える）。
2. `takeFromRig`: 絵が同じでも、動きが変わっていれば入れ替える（同じ物なら「変わっていません」と出す）。
3. `.ammotion` を落とす・開くと、選んでいるキャラ（居なければ、最初に合うキャラ）の動きに足す。合わない・壊れた時は理由。
4. `replaceCast`: 無くなった動きを待機に替えた時、名前を返す（新 `replaceCastReport(p, id, m): { p: SceneProject; lost: string[]; faces: string[]; skins: string[] }`。`replaceCast` は中でこれを呼ぶ）。`faces` = 表情の段が使っていたのに無くなった口の絵の名前。名前だけが変わった絵（id も絵も同じ）は、段の名前を付け替えて `faces` に入れない（付け替えると、着ている色違いの絵が変わる時は、付け替えずに `faces` へ）。`skins` = 着替えのキーが使っていたのに無くなった衣装の名前（そのキーは今の見た目になる）。
5. 同じキャラのセリフが重なった時は、後から始まった方の口にする。

### 7.2 口の形
- `package.ts` の読み込み・`pose-track.ts` の 15 秒ごとの区切り・`blendPose` が、`shape`・`level`・`pick` を落とさない。口の絵が 1 枚のキャラは `mouthStretch(shape, level)`（形が無ければ今と同じ）。
- `Line.mouthByHand`: `setLineVoice` は、手で直した口が在って長さの差が 0.05 秒以内なら、口を残す。違えば新しい口にして印を消す。`setLineMouth(p, cutId, lineId, mouth, byHand)` を足す。

### 7.3 表情の段・衣装の切り替え（新 `src/scene/faces.ts`）
```ts
export function addFace(p: SceneProject, cutId: string, itemId: string, t: number, o: Partial<Omit<FaceClip, 'id'>>): Added;   // Added = edit.ts の足した物の返し方と同じ
export function setFaceClip(p: SceneProject, cutId: string, itemId: string, id: string, patch: Partial<Omit<FaceClip, 'id'>>): SceneProject;
export function removeFace(p: SceneProject, cutId: string, itemId: string, id: string): SceneProject;
export function faceAtTime(faces: readonly FaceClip[] | undefined, t: number): { face: FaceState; mouth: string | null | undefined } | null; // 入りと終わりは fade でなじむ
export function setSkinKey(p: SceneProject, cutId: string, itemId: string, t: number, skinId: string | null): SceneProject;
export function moveSkinKey(p: SceneProject, cutId: string, itemId: string, from: number, to: number): SceneProject;
export function removeSkinKey(p: SceneProject, cutId: string, itemId: string, t: number): SceneProject;
export function skinAtTime(item: ActorItem, t: number): string | null;
```
- 顔の値は、動きの顔に足して -1〜1 に収める。重なった区間は、後ろの物へ `fade` で移る。`mouth`（口の絵の名前）は、セリフが口を動かしている間は使わない。
- 衣装のキーは補間しない。`PoseTrack` は、そのコマの衣装のキャラで解く（`characterAt(frame)`）。
- 新しい項目は、カットの複製・分割・id の振り直し・`matches`／`sameUntil`・保存と読み込み（上限と検査つき）の全部に通す。分割では、またがる段を両側に残す（後ろ側は負の `start`）。

### 7.4 目印と拍（新 `src/scene/markers.ts`）
- `addMarker`・`moveMarker`・`renameMarker`・`removeMarker`（全体の時刻）・`setBeat`・`beatTimes(beat, from, to)`。`timeline-model.ts` の吸着の相手に、目印と拍を足す。カットを足す・消す・長さを変える時、目印は全体の時刻のまま（動かさない）。

### 7.5 収録の声をまとめて割り当てる（新 `src/scene/voices-bulk.ts`）
```ts
export function matchRecordings(lines: readonly { cutId: string; id: string; text: string; speaker: string }[], files: readonly { name: string; duration: number }[]): { line: number; file: number; why: 'text' | 'number' | 'order' }[];
export function matchSpans(lines: number, spans: readonly SpeechSpan[], walls?: readonly SpeechSpan[]): { line: number; span: SpeechSpan }[]; // walls = またいでつながない所（もう決めた区間）。 1 本の長い録音を、間で切って順に
```
- ファイル名に入っているセリフの文（VOICEVOX の `001_名前（スタイル）_文….wav`・途中で切れた文も）→ 番号 → 並びの順に合わせる。1 つのセリフに 1 つだけ。
- 長い録音: 画面は、手で決めた区間と捨てた区間を `walls` で渡す。またいではつながない（つなぐと後ろの区間が余って、その後の行が 1 つずつずれる）。つなげずに余った区間は「使っていない音」になる。

### 7.6 そのほか
- `SceneProject.lips`（口の作り方）・`markers`・`beat` の保存と読み込み。無いファイルは、読んで保存し直しても項目が増えない。
- **試験** `tests/scene-pro.test.ts`: 新しい項目の無い動画は、姿勢・絵の指示・保存したバイトが今と同じ。表情の段のなじみ・衣装の切り替え・分割・複製・往復。`matchRecordings` は、VOICEVOX の名前・番号だけ・でたらめな順の 3 通り。

**触るファイル**: `src/scene/pose-track.ts`・`edit.ts`・`package.ts`・`media.ts`・`timeline-model.ts`（吸着だけ）・`panel.ts`（7.1 だけ）・`text.ts`（要れば）・新しいファイル。`src/scene/export/encode.ts` は §9 の担当。

## 8. 組み込みの素体「斜めの SD」（TEMPLATE）

`src/rig/templates.ts` に `QUARTER_SD` を足し、`BUILTIN_TEMPLATES` の `quarter-standard` のすぐ後ろへ入れる（先頭 3 つの順は変えない）。

```ts
{ version: 1, id: 'quarter-sd', name: '斜めの SD', family: 'humanoid', view: 'quarter', width: 640, height: 648, builtin: true, z: QUARTER_Z,
  joints: joints({
    root: [321, 623], hip: [336, 445], chest: [338, 391], neck: [339, 339], head: [336, 319],
    eyeL: [317, 248], eyeR: [398, 248], browL: [318, 220], browR: [404, 225], mouth: [356, 297],
    hairBack: [326, 192], hairSideL: [278, 194], hairSideR: [429, 212], hairFront: [352, 144],
    armUpperL: [296, 353], armLowerL: [277, 407], handL: [259, 449],
    armUpperR: [362, 356], armLowerR: [382, 410], handR: [399, 451],
    legUpperL: [309, 461], legLowerL: [298, 518], footL: [287, 590],
    legUpperR: [363, 452], legLowerR: [355, 506], footR: [352, 580],
    skirt: [336, 449], tail: [318, 457], cape: [334, 346],
  }) }
```

- 人形（`mannequin.ts`）が SD の形（大きい頭・小さい体）で、斜め（右向き）に破綻なく描かれること。おかしければ人形の側を直す（ほかの素体の絵は 1 画素も変えない。前後の PNG を比べて確かめる）。
- 組み込みの動き全部が、この素体で動く（可動域・接地・`validateAnimation`・手足が抜けない）。
- 数を固定している試験（10 → 11）と一覧の文書（`animal-contract.md` §6・`rig-design.md` §2）を直す。「動物」の判定で数える所は、人の素体が増えても正しい式にする。`src/scene/sample.ts` は、向きが同じ最初の素体を拾うので、見本の絵が変わらないことを確かめる。

**触るファイル**: `src/rig/templates.ts`・`src/rig/mannequin*.ts`（要る時だけ）・数を固定している試験と通し・上の 2 つの文書。試験 `tests/rig-quarter-sd.test.ts`。

## 9. 書き出し（EXPORT）

- **絵の集め方** `look.ts`: `collectLook(c, t, job, anims?)`。見た目ごとに、今の絵・閉じ・開きに加えて、選んだ動きの `tags`（`shape`・`pick`）で出る絵を全部入れる。選び方は `pickAttachment` だけを使う。
- **Web**（`web.ts`・`web/amrig-player.js`・`.d.ts`）: 絵に `shape`・`half`（在る時だけ）。`tag` の列は `[t, tag, shape, level, pick]`（後ろの省略できる物は省く。`pick` は 名前／`false` = 出さない／無し = 決めない）。キーは、`curve` が在れば `[t, v, [x1, y1, x2, y2]]`。player は `pickAttachment`・`bezierEase` と同じ決まり（同じ値になることを、組み合わせを総当たりで確かめる）。古い player は開き・閉じで動く。版の番号は上げない。
- **DragonBones**: 表示の番号 0〜2 は変えない。形・名前で選ぶ絵は 3 以降。曲線は今までどおり焼き込む。
- **合図**: `motionEvents` は、`a.events` が在れば（空でも）それだけ。無ければ自動（`attack` かどうかは `baseId` も見る）。シートの JSON に `meta.events: [{anim, t, frame, name}]`、Godot の `.tscn` の節に `metadata/events`（動きの名前 → `[{"frame": n, "name": "…"}]`）。合図の無い書き出しは、バイトが今と同じ。
- **音つきの動画**: 音の符号化を `src/scene/export/encode.ts` から新 `src/rig/export/audio.ts` へ移し（動画の側は import し直すだけ・動きは同じ）、`VideoOptions.audio?: { l: Float32Array; r: Float32Array }` を受ける。`runExport` の `hooks.sounds`（`RigExportSound[]`）から、その動きの長さ分を切り出し、音量を掛け、終わり 10 ms を下げて渡す。音を入れられない環境では、音なしで作り、注記。
- **詰めたシート** `job.trim`: コマごとに透明な縁を切って詰める。JSON は、`frame`・`trimmed: true`・`spriteSourceSize`・`sourceSize`・`duration` を持つ配列（TexturePacker と Aseprite が共通で読む形）。同じ絵のコマは 1 つの場所を指す。`trim` 無しは今と同じバイト。
- **60 コマ**: `RIG_FPS_CHOICES` に 60 を足した。GIF は 1/100 秒の格子なので、60 を選んだ時は 50 で作り、注記。画面の選択肢を固定している試験は直す。
- **09 一括** `src/batch/rig-model.ts`: `pickMotions` は `motionFits`。`RIG_BATCH_VERSION` を 1 つ上げる。取り込みの設定に `guess: true`・`order: 'auto'` を渡す。
- **試験** `tests/rig-export-pro.test.ts`: player と本体の一致・見た目の漏れ（どの形のキーも絵が在る）・合図・音つき（偽の符号化器で、頭のずれと長さ）・詰めたシートを広げ直すと元のコマと同じ画素。

**触るファイル**: `src/rig/export/*`・`src/rig/web/*`・`src/batch/*`・`src/scene/export/encode.ts`（移すだけ）・`src/rig/rig-worker.ts`（音を渡すだけ）。`handler.ts` は §6 の担当（`hooks.sounds` を渡す 1 行は向こうが入れる）。`runExport` の受け口の `hooks.sounds?` は、もう `run.ts` に在る（使う中身を書くのがこの担当）。

## 10. 進め方

| 順 | 担当 | 節 | 始められる時 |
|---|---|---|---|
| 1 | BASE | §1 | すぐ |
| 1 | VOICE | §2.1 | すぐ |
| 1 | SERVER | §2.2 | すぐ |
| 1 | TEMPLATE | §8 | すぐ |
| 2 | PSD | §6 | TEMPLATE と BASE の後 |
| 2 | EXPORT | §9 | BASE の後 |
| 2 | KEYS | §3 | BASE の後 |
| 2 | SCENE | §7 | BASE の後 |
| 2 | STAGE | `pro-ui-spec.md` §2 | BASE の後 |
| 2 | WIRE | `pro-ui-spec.md` §1 | BASE と VOICE の後 |
| 2 | LIVE | §4 | BASE と VOICE の後 |
| 3 | 画面 7 人 | `pro-ui-spec.md` §3〜§11 | 第 2 波が全部入った後 |

- 作業フォルダは担当ごとに分ける（`am-<担当>`）・枝は `assetmaker/pro-<担当>`（元は `assetmaker/pro`）。前の担当の分は、主が `assetmaker/pro` に統合してから、次の作業フォルダを作る。
- **2 人が同じファイルを触らない**。担当の外の不具合は、直さずに報告する。
- `git stash`・`clean`・`reset --hard`・枝の切り替え・push・依存の追加をしない。`git commit` は単独の呼び出しで。
- 終わる前に: `npx tsc --noEmit` が 0・自分の試験と、触ったファイルに関わる既存の試験（1 回）・自分の枝にコミット。全部の試験は主が統合の後に流す。
- 報告: 作った物・決めた事（この文書に無い判断）・流した検査と結果・できなかった事・見つけた担当外の不具合。

## 11. アニメで見ている動きと声を、そのまま動画へ（CARRY）

今は、10 アニメでしゃべらせた後に「動画に入れる」を押しても、11 動画では「待機」で置かれ、声も付いて来ない（12-24 に、本物の PSD で通して分かった）。見ている物を、そのまま渡す。

**渡す物** `src/rig/panel.ts` の `getCurrent()`（11 動画の `RigSnapshot`）に 1 つ足す:

```ts
/** 見ている動きと、それに敷いた音。動きなし・このキャラに使えない動き（motionFits が false）なら null。 */
showing?: { motionId: string; guide: RigGuide | null } | null
```

**計算** 新 `src/scene/carry.ts`（DOM・乱数・時計なし。音の符号化も中でしない）:

```ts
export interface Carry { motionId: string; /** 敷いた音。bytes = encodeWav した物。 */ sound: { name: string; bytes: Uint8Array; seconds: number; offset: number; volume: number; text: string } | null }
export interface Carried { p: SceneProject; itemId: string | null; lineId: string | null; /** 入らなかった物（音がいっぱい・カットの上限）。 */ left: 'sound' | 'time' | null }
export function carryInto(p: SceneProject, cutId: string, castId: string, c: Carry): Carried;
/** この動きを、作品のどこかで使っているか。 */
export function usesMotion(p: SceneProject, castId: string, motionId: string): boolean;
```

- **動き**: `addActor` で置いた人の動きを、見ていた動きに替える（頭からカットの終わりまで）。その出演者の一覧に無い動きなら、今までどおり「待機」。
- **カットの長さ**: 置く前に人・絵・セリフ・効果音が 1 つも無いカットなら、繰り返さない動きか音が在る時だけ、長さ = 動きの終わりと音の終わりの遅い方（コマに切り上げ・0.5〜120 秒）。繰り返す動きで音が無ければ今のまま。何か在るカットは縮めず、足りない時だけ伸ばす。
- **音に文が在る**（セリフから作った）: セリフにする。文（400 文字まで）・話す人 = 置いた人・始まり = ずれ・声 = その音・音量・字幕あり。口は、動きに口の行が在ればその行をセリフの頭からの秒に直した物（形・開き具合はそのまま。名前で指す絵は、いつも出している絵（`variants[active]` と、その色違いの元）なら閉じ、そうでなければ名前から読んだ形、読めなければ開き。「出さない」は閉じ）、無ければ文から。`mouthByHand` は付けない。
- **音に文が無い**: 効果音にする（始まり = ずれ・音量そのまま）。口は、動きの口の行がそのまま動く。
- ずれが負の音は、頭を切って 0 秒から（切るのは呼ぶ側 = 画面。計算には 0 以上で渡す）。
- 音がいっぱい（`addSound` が null）なら、動きだけ置いて `left: 'sound'`。

**画面** `src/scene/panel.ts` の `takeFromRig()`（下の帯の「動画に入れる」・① の「＋ アニメから」が通る道）:

- まだ居ないキャラ: 足して、今のカットに上の決まりで置く。知らせは「「演じた動き 1」で置きました」、音が在れば「声は「セリフ」に入れました」か「音は「効果音」に入れました」を続ける。
- 「重ねる」「始まりをずらす」の見本は、決めるまで渡さない（決める前に「動画に入れる」を押したら、元の動きを渡す）。
- もう居るキャラ: 今までどおり姿を入れ替える。見ていた動きが自分の動きで、まだ作品で使っていない時**と、使っていても、敷いた音が作品のどこにも無い時**（後からしゃべらせた・声を録り直した。中身のバイト列で比べる）は聞く:「「演じた動き 1」を、新しいカットにしますか」〔新しいカットにする〕〔姿だけ新しくする〕（姿が変わっていなければ〔やめる〕）。新しいカットは今のカットの次（背景は `addCut` の決まりのまま）。
- どちらも 1 手（元に戻す 1 回で、姿も・カットも・音も前のまま）。置いた後は、その人を選んで頭へ送る。
- 入れ替えの知らせに `replaceCastReport` の `faces` と `skins` をつなぐ:「無くなった口の絵（笑い口）の所は、ふつうの口にしました」「無くなった衣装（色違い）の所は、今の見た目にしました」。
- 口の絵が 1 枚だけのキャラは、動きが口の骨を伸ばして話す。セリフに口が在る間は、動きの側の口の骨の伸びを使わず、セリフの口の伸びに**置き換える**（掛け合わせない。`src/scene/pose-track.ts`）。だから、置く時もセリフの口をふつうに入れてよい。

**試験**: 新 `tests/scene-carry.test.ts`（動き・長さ・文の在る音・無い音・負のずれ・いっぱい・古い作品）。通し 新 `scripts/e2e-pro-carry.mjs`: サンプルのキャラで、声のファイル＋文の口パクを作る → 「動画に入れる」→ その動き・セリフ・声・口・カットの長さ → 書き出した MP4 に音の道が在る → アニメへ戻って別の動きを作る → もう一度入れる → 聞かれて新しいカット → 元に戻す 1 回。`e2e-all.mjs` の組（`['pro-scene-tl', 'pro-scene-voice']`）に足す。

**触るファイル**: 新 `src/scene/carry.ts`・`src/scene/panel.ts`（`RigSnapshot`・`putCast`・`takeFromRig`・`swapCast`）・`src/rig/panel.ts`（`getCurrent` の 1 行と型）・`docs` 以外の上の試験と通し。

---

## 12. アニメと動画の行き来・話す人（12-24 の洗い出しの直し）

### 12.1 口をセリフへ写した印（`MotionClip.spoken`）
- 付ける所は `carryInto` だけ: 文の在る音をセリフにし、**動きの口の行をセリフへ写した時**に、置いた動きへ `spoken = { from: ずれ, to: ずれ + セリフの長さ, volume: 音量 }` を付ける（動きの時刻・秒）。動きに口の行が無い時・文の無い音（効果音）の時は付けない。
- `pose-track.ts` は、印の在る動きの区間の中では、動きの側の口を使わない: 口のスロットの `tag`・`shape`・`level`・`pick` を外し（`alpha` と `z` は残す）、口に「開き」の絵が無いキャラでは口の骨の伸び（`sx`・`sy`）を 1 に戻す。見る時刻は**動きの時刻**（速さを掛け、繰り返す動きは折り返した後。区間が 1 周より長ければ、いつも）。
- だから、セリフをずらす・消す・別のカットへ移すと、元の所の口は、いつもの口になる。区間の外に手で付けた口は、今までどおり動く。印の無い動き・前に保存した作品は、1 画素も変わらない。
- 前の動きから移る途中（`blend`）と、分けたカット（始まりが負）でも同じ。`matches` と `sameUntil` は印も比べる。

### 12.2 アニメで直した物を、もう一度入れる
同じ動きのまま「動画に入れる」か、① の「アニメの今のキャラに入れ替える」を押したら、姿の入れ替えと**同じ 1 手の中で**、前に入れた声のセリフも、今の動きに合わせる（計算は `carry.ts` の純粋関数）。
- 相手: その出演者の、印（`spoken`）の在る動きを持つ人が話す、声つきのセリフ。
- **口**: 新しい動きの口の行から作り直した口に替える。`mouthByHand`（動画で手で直した口）は残し、「手で直した口 2 個は、そのままです」と言う。
- **始まりと音量**: 入れた時のまま（始まり = 動きの始まり + `from` ÷ 速さ・音量 = `volume`）なら、新しいずれと音量に付いてくる。動画で動かした・変えた物は残す。`spoken` は新しい値に。
- 見ている動きのほかの動きは、ずれと音量は `spoken` の値のまま、口だけ合わせる。
- 「同じ音か」（`hasSound`）は、音の一覧に在るかではなく、**その人のセリフか、その人の居るカットの効果音が使っているか**で見る。使っていなければ、声が変わった時と同じに聞く。
- 声が変わっていて、前に入れたセリフ（印の在る動きを持つ人の、声つきのセリフ）が在る時は、選び方を 1 つ足す:〔今のセリフの声を入れ替える〕〔新しいカットにする〕〔姿だけ新しくする〕（姿が変わっていなければ〔やめる〕）。入れ替えたら、声・文・長さ・口を新しい物にし、始まりと音量は上の決まり。使わなくなった前の声の扱いは、動画で声を作り直した時と同じ。
- 「もうアニメの今の姿です。変わっていません」は、姿も、口・始まり・音量も、1 つも変わらない時だけ。変わった物を知らせで言う（例「動画の「ユイ」の口を、今の動きに合わせました」）。

### 12.3 カットをまたぐ声の口
声は、カットを越えて終わりまで鳴る（`mix.ts`）。口も付いていく: カットに居る人の口の計算に、**前のカットからはみ出している、同じ出演者の声つきのセリフ**を足す（始まりは負。カットの間隔は `layoutOf` の始まりの差 = 切り替えで重なる分も入る）。
- 純粋関数 `spillLines(p: SceneProject, cutId: string, castId: string): Line[]`（`timeline.ts`）。2 つより前のカットからはみ出す長い声も拾う。声の無いセリフは足さない（字幕といっしょに、カットの終わりで止まる）。短くしたカットの終わりより後ろに始まるセリフは鳴らない（`mixPlan` と同じ決まり）ので、足さない。
- 同じ出演者が 2 人居るカットでは、並びの 1 人目だけ。そのカットの自分のセリフが始まったら、そちらが勝つ（今の `lipAt` の決まり）。
- 字幕・音・保存の形・「プレビューと書き出しが同じ計算を使う」は変えない。分けた時の知らせ（字幕は前のカットの終わりで消えます）も今のまま。

### 12.4 もう居る人の見分け
- 「もう居る人」= 素体が同じで、**出演者の名前か、入れた時のキャラの名前（`member.character.name`）**が、アニメのキャラの名前と同じ人（出演者の名前が同じ人を先に）。動画で付けた名前は残す。
- 名前では見つからないが、素体が同じで、見ている自分の動きの id を持つ出演者が居る時は聞く:「前に入れた「ユイ」を、今の姿に入れ替えますか」〔入れ替える〕〔新しい人として足す〕。
- 入れた時のキャラの名前だけで見つかった時（動画で名前を変えてある時）は、その人が、見ている自分の動きの id を前から持つか、同じ自分の動きを使っていれば聞かずに入れ替え、そうでなければ同じ窓で聞く（台本で作った人形「アキ」に、アニメのサンプルの人形を黙って重ねない）。

### 12.5 話す人の控え（`Line.away`）
- `moveLineToCut`: 移った先に同じ出演者が居なければ、`actorId` を null にして `away` にその出演者の id を入れる。`away` の在るセリフを、その人の居るカットへ移したら、その人に戻して `away` を消す。
- `addActor`: そのカットに、`away` が足した人のセリフが在れば、その人に戻す（先に別の同じ出演者が居ても、居ない間の控えなので、足した人でよい）。
- `setLine` で `actorId` を渡した時（ナレーションを選んだ時も）・`removeCast` でその出演者を消した時は、`away` を消す。`speaker`（出す名前）は、どの時も触らない。
- 画面: 外れた時は「このカットに「アキ」が居ないので、口は動きません。「アキ」を置くと、また話します」と知らせる。初めからナレーションのセリフ・人が居たまま移した時は、何も言わない。
- `removeItem` で話す人をカットから消した時も、同じ形で控える。知らせは「「アキ」のセリフ 3 個は残ります。「アキ」を置くと、また話します」（話すセリフが在った時だけ）。
- `away` の在るセリフの「声を作る」は、控えた人の声で作る（ナレーションの声にしない）。
- 人の居ないカットを開いている間も、タイムラインの行の見出しを空にしない。

### 12.6 台本から作り直す
- もう居る人の衣装は、その出演者が今の作品で最後に着ていた初めの衣装（`ActorItem.skinId`）を使う（色違いの人が元の色に戻らない）。無くなった衣装なら今の見た目。
- 作品のカットが 1 つだけで、人・絵・セリフ・効果音・背景の絵・音楽が何も無い時は、その空のカットを、作ったカットに置き換える（頭に何も無い 3 秒を残さない）。
- 話す人に自分のキャラを当てても、セリフの `speaker` は台本に書いた名前。
- 後から話す人を足して同じ人形を当てた時も、今居る人と違う色にする（色違いは、作品に居る人の分から数える）。
- 作り直したカットの名前は「カット 1」から（題の在る場面は題）。
- 台本の「NA：」「Ｎａ：」はナレーション。「SE：」「ＳＥ」「BGM：」「効果音：」「音：」「音楽：」は話す人にせず、ト書きと同じに読み飛ばして数に入れる（`SE「ドアの音」` の形も。出演者にその名前の人が居る時は、その人のセリフ）。
- `SE（ドアの音）`・`SE ドアの音`・`SE1：ドアの音` のように、見出し（SE・BGM・効果音・音楽）の後ろがかっこ・空白・番号でも、音の指示と読む。`音` だけは「：」と「」の形の時だけ（「音 がする」は地の文）。
- 1 行の中で「：」が最初の「「」より前に在り、「：」の前が人の名前になる形なら、「：」の後ろは全部その人のセリフ（`アキ：彼は「はい」と言った。` はアキのセリフ「彼は「はい」と言った。」。`アキ：「はい」` は今までどおり「はい」）。`ナレーション：` も同じ。時刻（10:30）・URL は今までどおり。

### 12.7 声の重なり
- 重なりを数える `overlaps`（今は `ui-voices.ts`）を、`声を作る`・`全部のカットの声を作る`・`録音した声を付ける…`・`マイクで録る…` の知らせでも使う（付ける前より増えた分だけを言う。文は今の「声が長くて、次のセリフに重なった所が 2 か所あります」）。
- ⑤ のセリフの欄に、声が重なっている時だけ出す 1 行:「声の重なり 2 か所」〔後ろへずらす〕。押すと、今のカットの重なったセリフから後ろを、間 0.15 秒を空けて順に後ろへずらす（後ろのセリフどうしの間は保つ。カットが足りなければ伸ばす。伸ばせない時は、入る所までずらして、残りを言う）。計算は純粋関数・1 手。重なっていないセリフは動かさない。わざと重ねた会話も在るので、黙って動かす事はしない。
- ずらす時は、ずらすセリフに付いたカメラのキー（始まりと同じコマか、「話す人に寄ったり引いたりする」が打つ 0.1 秒前のコマに在る物）も、同じだけ動かす。カットの頭（0 秒）のキーは、初めの構図なので動かさない。ほかの時刻のカメラのキーは動かさない。

### 12.8 名前を変える
`renameCast` は、前の名前のままの「置いた人の名前（`ActorItem.name`）」と「その人のセリフの `speaker`」も、新しい名前に替える。手で書き替えた名前・空の名前は残す。1 手。

## 13. なくならない・ずれない（12-24 の洗い出しの直し・2）

### 13.1 声を作品に入れる
- 自分の動きに敷いた音は、`.amchar` にも入る（`.amproj` は中に `.amchar` を持つので、同じ道で入る）。マイクで録った声は元のファイルが無いので、ここで落とすと戻せない。
- 形: ZIP に `sounds.json`（配列。`{ motion, file, name, offset, volume, text? }`）と `sounds/<番号>.wav`（48 kHz・16 bit・1〜2 本）を足す。同じ音（同じ配列）を敷いた動きどうしは、WAV を 1 つだけ持つ。音が 1 つも無い時は、どちらも書かない = **音の無い作品の中身は 1 バイトも変わらない**。前の版は知らない項目を読まないだけなので、そのまま開ける。
- `packCharacter` の最後の引数で `MotionSound[]` を受ける。入れるのは、`motions.json` に入った動きの音だけ。音の合計 256 MB・包みの合計 480 MB を超える分は入れずに、数を返す（開く側の上限は 512 MB。保存した物は必ず開ける）。
- 読む側: 音は、動きと同じように別に開く。壊れている・大きすぎる・形が違う時は、その音だけを落としてキャラクターと動きは開く。数の範囲は `guide-store.ts` と同じ（60 秒・offset -60〜20・volume 0〜1）。知らない動きの id の音は捨てる。
- 開いた時: `importMotions` の `onId` で、付け直す先の id を受ける。新しく足した動きには音を敷く。同じ中身が既に在って飛ばした動きは、音がまだ無い時だけ敷く（今の音を上書きしない）。知らせは「自分の動きを 2 個足しました（声・音つき 1 個）」。
- 開いて書き直す道（09 一括の `.amchar`・「一括へ送る」・MCP）は、音をそのまま渡す。**数秒ごとの控えには入れない**（音はブラウザに在る。重くしない）。動画の出演者の `.amchar`（`.amscene` の中）にも入れない（動画の音は、作品の音として別に入っている）。
- `.ammotion` には入らない。音の在る動きを書き出した時は、知らせに「声・音は入りません。『…』の『音を WAV で保存』で残せます」を足す。
- 入らなかった音が在る時は「音 2 本は大きすぎて入りませんでした」（注意の色）。

### 13.2 敷ける音の量
- 数（40 本）ではなく、量で決める: **まだ在る動きの、違う音の合計**が、60 秒・2 本 × 40 と同じ量（230,400,000 標本）まで。複製して同じ音を指す物は、何個在っても 1 つと数える。自分の動き 200 個に 20 秒の声を付けても収まる。
- 超えた時は、もう無い動きの音（元に戻せるように残していた物）から捨てる（知らせない）。それでも超える時だけ、最後に触ったのが古い物から捨てて、**どの動きの声が消えたかを知らせる**（`onDrop(ids)`。「「歩き」の声を、いっぱいになったので消しました。要る声は WAV で保存してください」）。読み込みの時も同じ。

### 13.3 自分の動きの量
- `motions.json` の上限を、書く側と読む側で一緒に 24 MB へ上げる（`RIG_MAX_MOTIONS` 本 × 20 秒の細かい録り 70 KB が入る）。2 MB までの物は、前と同じバイト。
- それでも入らない時は、`.amscene` と `.amproj` を保存した時も、`.amchar` と同じ文を出す。`packScene` は、カットで使っている動きを先に並べて渡す。

### 13.4 作りかけの控え（いくつも窓を開く時）
- 動画も、アニメと 01〜08 と同じ `createAutosaver` を使う（書く所を決める・錠・手放す・失敗の知らせを 1 か所に）。控えの DB の名前（`assetmaker.scene`）・控えの形・「見ている途中・再生中・仕事中は書かない」・札の絵（`meta`）は変えない。
- 書く所を初めて決める時は、**一覧を読み直してから**空きを探す（画面を開いた時の一覧で決めない）。3 つとも在る時だけ、いちばん古い所を使う。自分の控えは、今の所へ書き続ける。
- 「新しい作品」「サンプル」「作品を開く」で別の作品へ移る時は、今の控えを「前回の続き」として残し、次からは別の所へ書く（`leave`）。
- 最初の画面の札から開く時は、一覧ではなく置き場を読む。無ければ、無い事を知らせる（黙って戻らない）。
- `.amproj` を開く時: アニメか動画が仕事の途中（`WorkPart.busy()`）なら、何も替えずに「書き出しが終わるか、中止してから開いてください」。読めないファイルの時に今の作業を残す順番は、そのまま。

### 13.5 自分の動きの一覧（いくつも窓を開く時）
- 書く時は、ブラウザの今の中身を読み直して、**この窓で足した・直した・消した分だけ**を当てる（前に書いた・読んだ一覧との差）。同じ動きを両方で直した時は、後に書いた方。
- ほかの窓が書いたら（`storage` の合図）、この窓の一覧にも同じ差を当てる。履歴のどの段にも当てる（元に戻しても、ほかの窓の動きが消えない）。引いている途中なら、離してから。1 手は積まない。
- 200 個でいっぱいの時に、ほかの窓の動きを捨てない（書けなかった事にして知らせる）。
- 自分の素体の一覧（`assetmaker.rig.templates`）も、同じ決まりで書く・受ける（差は id ごと。使っている素体がほかの窓で消えても、開いているキャラはそのまま）。
- ほかの窓が足した・直した動きの音は、置き場から読み直して載せる（この窓で触った音は替えない）。

### 13.6 声・演技と、動きの長さ
- 声や演技を今の動きに付ける時、動きは**声・演技の終わりまで**伸びる（20 秒まで）。繰り返す動きは、輪のまま並べて足りる時は今までどおり。輪が 20 秒に収まらず足りない時は、最後の 1 周を途中で切って伸ばし、`loop` を切る（知らせに「繰り返しを切りました」）。`extendMotion` は重ねる・音を敷くも使うので変えず、別の関数を足す。20 秒を超える分は入らないので「20 秒より後は入りません」と言う。知らせの秒は、できた動きの長さ。
- 〔口を作り直す〕は、**今その動きに敷いてある音**から作る（置いた時刻のずれも足す）。前に作った時の声と違う音なら、文と音素は使わない。音が無ければ、今までどおり文から。
- 録る先（重ねる動き・口を付ける動き）は、**録り始めた時・作り始めた時の動き**。待つ間に選びが替わっても変えない。録っている間に消えていたら、新しい動きとして残して知らせる。演じる欄が 待ち・数え・録り・まとめ の間に声ができた時は、動きを足すだけで、選びもスタジオも替えない（知らせだけ）。
- 音の在る動きの「長さ」を変える時、口（口の絵の行と、口・下あごの骨の行）は元の時刻のまま（短くする時だけ端で切る）。体のキーは今までどおり伸び縮みする。音の無い動きは今までどおり。
- 撮った動画から作る時、音の道が映像より遅れて始まる動画は、その分の無音を頭に足す（mp4 の空の編集・webm の初めの塊の時刻。0.02 秒未満は足さない・読めなければ 0 秒）。
- 口の絵が 1 枚のキャラは、「あいうえおの形を使う」を切っていても、口を伸び縮みで動かす（`STRETCH_PLAIN`）。動画の側のセリフの口も同じ。口の絵が 2 枚以上のキャラの結果は 1 バイトも変えない。
- 録っている途中で画面や段を移った時は、機械をすぐ放し、「録っている途中で画面を移ったので、録った物は残っていません」と知らせる。

### 13.7 書き出した動画
- アニメの WebM にも、符号化器が返した色の決まりを書く（動画の側と同じ）。書かないと、画像の回路で復号する PC の Edge と Chrome で、2 コマ目から絵が止まる。MP4 のバイトは変えない。
- 動画（11）が動きとセリフを読む時刻に 1e-6 秒を足す（コマの頭ちょうどに在る絵の替わりが、端数で 1 コマ遅れるのを防ぐ）。アニメの `sampleAnimation` は変えない。
- アニメの書き出し（画像・GIF・APNG・シート・動画・Godot のシート・DragonBones）でコマの絵を読む時刻にも、同じ 1e-6 秒を足す。コマの長さとファイルの時刻は変えない。
