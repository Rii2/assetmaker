/** 部品が、見えている所の外に出ているか（1 px でも切れていれば外）。畳んだ段の中などで大きさが無い物は、外とは数えない。root = その欄（右の欄の送る箱の中に居れば、その箱の見えている所と比べる）。 */
export function outOfView(e: HTMLElement, root: HTMLElement): boolean {
  const r = e.getBoundingClientRect(), box = (root.closest('.inspector-scroll') ?? root).getBoundingClientRect();
  return r.height > 0 && (r.top < Math.max(0, box.top) || r.bottom > Math.min(innerHeight, box.bottom));
}
