// PSD をレイヤーの画面で開けなかった時の、理由の言い方。DOM は触らない（Node で試験する）。
/** 大きすぎた時の、読む側の文: ag-psd の上限（合わせて 2 GB）・配列を確保できなかった時のブラウザの文。 */
const TOO_BIG = /exceeded memory limit|allocation failed|out of memory|invalid (typed )?array length/i;

/** 開けなかった理由の 1 文（英語の理由は、そのまま出さない）。 */
export function openErrorText(e: unknown): string {
  const { message, code } = (typeof e === 'object' && e !== null ? e : {}) as { message?: unknown; code?: unknown };
  return code === 'too_large' || (typeof message === 'string' && TOO_BIG.test(message))
    ? 'この PSD はレイヤーが大きすぎて、レイヤーの画面では開けません' : 'この PSD は、レイヤーのままでは開けませんでした';
}
