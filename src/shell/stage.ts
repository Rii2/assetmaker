// 画面の枠が第 2 波のパネルへ渡す口の型（比較の表示・作業画像の段）。実装は src/main.ts の「共通の口」。
import type { RGBAImage } from '../core/types.ts';
import type { WorkspaceId } from './workspaces.ts';
import type { CurrentSettings } from '../batch/types.ts';

/** 中央に出す「前｜後」の比較。labels = 切替の 3 つ（既定 比較 / 加工前 / 加工後）。 */
export interface CompareView {
  before: RGBAImage;
  after: RGBAImage;
  tagLeft: string;
  tagRight: string;
  labels?: [string, string, string];
}

/** 作業画像の段（切り抜き）の結果。label = 履歴の行・左の札に出す名前（「背景なし」「線画」）。 */
export interface StageResult {
  image: RGBAImage;
  label: string;
  /** 履歴の 2 行目に出す短い説明（方法など・24 字まで）。無ければ 2 行目なし。 */
  detail?: string;
}

export interface StageApi {
  /** owner のワークスペースを見ている間だけ出る。null で外す。 */
  showCompare(owner: WorkspaceId, view: CompareView | null): Promise<void>;
  /** 切り抜きの入力 = 復元を適用していればその結果、していなければ元画像（PSD なら合成画像）。 */
  getStageInput(): { image: RGBAImage; name: string } | null;
  /** 切り抜きを作業画像にする（r）／外す（null）。ベクター化し直す。 */
  applyCutout(r: StageResult | null): Promise<void>;

  // ---- Phase 6・7 で足した口（契約 p67-contract.md §6） ----
  /** 作業画像（切り抜き後 > 復元後 > 元画像。PSD なら合成画像）。token は絵が変わるたびに増える。 */
  getWorkingImage(): { image: RGBAImage; name: string; token: number } | null;
  /** 作業画像が変わった（開いた・復元や切り抜きを使った／外した・レイヤーを変えた）ときに呼ばれる。戻り値で解除。 */
  onWorkingImageChange(cb: () => void): () => void;
  /** 作業画像の上に重ねる絵。絵の大きさに引き伸ばして拡大に追従する。key ごとに 1 枚・足した順に重ねる。null で外す。 */
  setOverlay(key: string, image: RGBAImage | null): void;
  /** 今のベクターの設定（最適化が入っていればそれも）で絵を SVG にする。今の結果・中央の表示は変えない。 */
  vectorizeToSvg(image: RGBAImage, signal?: AbortSignal): Promise<string>;
  /** PSD を開いて 06 レイヤーへ移る（ファイルを開いたのと同じ扱い）。 */
  openPsdInLayers(bytes: Uint8Array, name: string): Promise<void>;
  /** 各ワークスペースの今の設定の写し（一括の「今の設定から作る」用）。 */
  getCurrentSettings(): CurrentSettings;
}
