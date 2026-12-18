// 画面の枠が第 2 波のパネルへ渡す口の型（比較の表示・作業画像の段）。実装は src/main.ts の「共通の口」。
import type { RGBAImage } from '../core/types.ts';
import type { WorkspaceId } from './workspaces.ts';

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
}

export interface StageApi {
  /** owner のワークスペースを見ている間だけ出る。null で外す。 */
  showCompare(owner: WorkspaceId, view: CompareView | null): Promise<void>;
  /** 切り抜きの入力 = 復元を適用していればその結果、していなければ元画像（PSD なら合成画像）。 */
  getStageInput(): { image: RGBAImage; name: string } | null;
  /** 切り抜きを作業画像にする（r）／外す（null）。ベクター化し直す。 */
  applyCutout(r: StageResult | null): Promise<void>;
}
