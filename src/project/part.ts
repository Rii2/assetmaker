/** 作品ファイルに入る画面（10 アニメ・11 動画）の口。 */
export interface WorkPart {
  /** 保存していない編集がある（消すなら確かめる）。 */
  dirty(): boolean;
  /** 書き出し・取り込みなど、途中で中身を入れ替えられない仕事をしているか。 */
  busy(): boolean;
  /** 今の中身。空なら null。done = ファイルに入れて保存できた。 */
  pack(): Promise<{ name: string; bytes: Uint8Array; done(): void } | null>;
  /** 今の中身を確かめずに置き換える。開けたら true。 */
  open(bytes: Uint8Array): Promise<boolean>;
  /** 確かめずに空にする。 */
  clear(): void;
}
