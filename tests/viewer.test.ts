// Run with: node --experimental-strip-types --no-warnings tests/viewer.test.ts
// 表示部の計算（src/viewer-layout.ts）: 並べ方・全体表示・面の中央を保つ・面の切り取り・にじませる／格子を出す条件・カーソルの文言。DOM は触らない。
import {
  clipInset, fitView, formatCursor, GRID_MIN_ZOOM, layoutFor, paneIndexAt, paneToImage, pixelAt, recenter, shouldPixelate, showGrid, SIDE_MIN_WIDTH,
} from '../src/viewer-layout.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---- 並べ方 ---------------------------------------------------------------------------------
{
  const s = layoutFor(1000, 600, false);
  check('単独: 2 面とも表示部ぜんぶ', s.kind === 'single' && s.panes[0].w === 1000 && s.panes[1].w === 1000 && s.panes[1].x === 0);
  const h = layoutFor(1000, 600, true);
  check('幅 1000: 左右に並ぶ', h.kind === 'h');
  check('左右: 2 面の幅の合計 + 境 1 px = 表示部の幅', h.panes[0].w + 1 + h.panes[1].w === 1000, `${h.panes[0].w} + 1 + ${h.panes[1].w}`);
  check('左右: 後の面は前の面の右 1 px 先から', h.panes[1].x === h.panes[0].w + 1);
  check('左右: 高さは表示部ぜんぶ', h.panes[0].h === 600 && h.panes[1].h === 600);
  check('左右: 2 面の幅の差は 1 px 以内（等分）', Math.abs(h.panes[0].w - h.panes[1].w) <= 1);
  check(`幅 ${SIDE_MIN_WIDTH} ちょうどは左右`, layoutFor(SIDE_MIN_WIDTH, 400, true).kind === 'h');
  check(`幅 ${SIDE_MIN_WIDTH - 1} は上下`, layoutFor(SIDE_MIN_WIDTH - 1, 400, true).kind === 'v');
  const v = layoutFor(375, 500, true);
  check('上下: 前が上・後が下・合計 + 境 1 px = 高さ', v.panes[0].y === 0 && v.panes[1].y === v.panes[0].h + 1 && v.panes[0].h + 1 + v.panes[1].h === 500);
  check('上下: 幅は表示部ぜんぶ', v.panes[0].w === 375 && v.panes[1].w === 375);
  check('paneIndexAt 左右', paneIndexAt(h, 10, 10) === 0 && paneIndexAt(h, h.panes[1].x, 10) === 1 && paneIndexAt(h, 990, 500) === 1);
  check('paneIndexAt 上下', paneIndexAt(v, 10, 10) === 0 && paneIndexAt(v, 10, v.panes[1].y) === 1);
  check('paneIndexAt 単独は常に 0', paneIndexAt(s, 999, 599) === 0);
}

// ---- 全体表示 -------------------------------------------------------------------------------
{
  const one = fitView({ w: 1000, h: 600 }, { w: 50, h: 50 }, 'single')!;
  check('単独: 小さい絵は 8 倍まで', near(one.z, 8));
  const big = fitView({ w: 1000, h: 600 }, { w: 2000, h: 1000 }, 'single')!;
  // 横 (1000 - 64) / 2000 = 0.468・縦 (600 - 128) / 1000 = 0.472
  check('単独: 余白は左右 32・上下 64（今の fit と同じ）', near(big.z, 0.468) && near(big.tx, 32) && near(big.ty, 64 + (600 - 128 - 1000 * 0.468) / 2));
  const side = fitView({ w: 499, h: 600 }, { w: 2000, h: 1000 }, 'h')!;
  check('並べる: 左右は 1 面あたり 16 px', near(side.z, (499 - 32) / 2000) && near(side.tx, 16));
  check('絵が面からはみ出さない', side.tx >= 16 - 1e-9 && side.tx + 2000 * side.z <= 499 - 16 + 1e-9);
  const thin = fitView({ w: 375, h: 120 }, { w: 100, h: 100 }, 'v')!;
  check('極端に狭くても z は正', thin.z >= 0.01);
  check('大きさが 0 なら null', fitView({ w: 0, h: 10 }, { w: 10, h: 10 }, 'single') === null && fitView({ w: 10, h: 10 }, { w: 0, h: 10 }, 'single') === null);
}

// ---- 面の中央の画素を保つ ---------------------------------------------------------------------
{
  const v = { z: 4, tx: -300, ty: -120 };
  const from = { w: 1000, h: 600 }, to = { w: 499, h: 600 };
  const r = recenter(v, from, to);
  const before = paneToImage(v, from.w / 2, from.h / 2);
  const after = paneToImage(r, to.w / 2, to.h / 2);
  check('recenter: 面の中央の画素が変わらない', near(before.x, after.x) && near(before.y, after.y), `${before.x},${before.y}`);
  check('recenter: 拡大率は変わらない', r.z === 4);
  const back = recenter(r, to, from);
  check('recenter: 往復で元へ戻る', near(back.tx, v.tx) && near(back.ty, v.ty));
}

// ---- 面の座標 → 画素（どちらの面でも同じ画素） ------------------------------------------------------
{
  const L = layoutFor(1001, 600, true);
  const view = { z: 8, tx: 20, ty: 70 };
  const A = L.panes[0], B = L.panes[1];
  const pa = paneToImage(view, 100 - A.x, 200 - A.y);
  const pb = paneToImage(view, B.x + 100 - B.x, 200 - B.y);
  check('前の面の (100,200) と後の面の同じ位置は同じ画素', near(pa.x, pb.x) && near(pa.y, pb.y), `${pa.x},${pa.y}`);
  check('画素の値', near(pa.x, 10) && near(pa.y, 16.25));
}

// ---- 面で切る clip-path ---------------------------------------------------------------------
{
  const L = layoutFor(1001, 600, true);
  const A = L.panes[0], B = L.panes[1];
  // 絵 400×300 を 1 倍で面の (50, 70) に置いた（面を出ない）→ 切る所は無い
  const a = clipInset(A, 50, 70, 400, 300);
  check('絵が面に収まっていれば切らない', a.every((n) => n === 0), a.join(','));
  // 絵が右の面へはみ出す: 前の面の右の端（A.w = 500）で切る
  const b = clipInset(A, 300, 70, 400, 300);
  check('前の面: 面の右の端で切る', near(b[2], 300 + 400 - 500) && b[0] === 0 && b[1] === 0 && b[3] === 0, b.join(','));
  // 後の面: 絵が面の左（B.x = 501）より左から始まる → 左を切る
  const c = clipInset(B, B.x - 40, 70, 400, 300);
  check('後の面: 面の左の端で切る', near(c[3], 40) && c[2] === 0, c.join(','));
  // 上下
  const d = clipInset({ x: 0, y: 0, w: 375, h: 200 }, 0, -30, 100, 500);
  check('上を切る・下を切る', near(d[0], 30) && near(d[1], -30 + 500 - 200), d.join(','));
  check('負の inset を返さない', [a, b, c, d].every((r) => r.every((n) => n >= 0)));
}

// ---- にじませる・格子 -----------------------------------------------------------------------
{
  check('切: 2 倍未満はにじませる', !shouldPixelate(1.99, false) && !shouldPixelate(1, false));
  check('切: 2 倍以上はにじませない（今と同じ）', shouldPixelate(2, false) && shouldPixelate(5, false));
  check('入: 1 倍以上はにじませない', shouldPixelate(1, true) && shouldPixelate(1.5, true));
  check('入: 1 倍未満はにじませる（縮小）', !shouldPixelate(0.99, true));
  check('格子: 切では出ない', !showGrid(16, false) && !showGrid(64, false));
  check(`格子: 入でも ${GRID_MIN_ZOOM} 倍未満は出ない`, !showGrid(7.99, true) && !showGrid(1, true));
  check(`格子: 入で ${GRID_MIN_ZOOM} 倍以上は出る`, showGrid(8, true) && showGrid(64, true));
}

// ---- カーソルの文言 -------------------------------------------------------------------------
{
  check('絵の外は空', formatCursor(null, [1, 2, 3, 255]) === '');
  check('不透明: 位置と #RRGGBB', formatCursor({ x: 123, y: 45 }, [0xaa, 0xbb, 0xcc, 255]) === 'x 123  y 45  #AABBCC');
  check('半透明: %', formatCursor({ x: 1, y: 2 }, [0x10, 0x20, 0x30, 128]) === 'x 1  y 2  #102030 50%', formatCursor({ x: 1, y: 2 }, [0x10, 0x20, 0x30, 128]));
  check('完全な透明は「透明」', formatCursor({ x: 0, y: 0 }, [9, 9, 9, 0]) === 'x 0  y 0  透明');
  check('255 未満が 100% にならない', formatCursor({ x: 0, y: 0 }, [0, 0, 0, 254]).endsWith('99%'));
  check('1 だけでも 0% にならない', formatCursor({ x: 0, y: 0 }, [0, 0, 0, 1]).endsWith('1%'));
  check('色が無ければ位置だけ', formatCursor({ x: 7, y: 8 }, null) === 'x 7  y 8');
  check('16 進は 2 桁ずつ・大文字', formatCursor({ x: 0, y: 0 }, [0, 10, 255, 255]).endsWith('#000AFF'));
  const img = { width: 2, height: 2, data: new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) };
  check('pixelAt: 画素の RGBA', pixelAt(img, 1, 1)?.join(',') === '13,14,15,16' && pixelAt(img, 0, 1)?.join(',') === '9,10,11,12');
  check('pixelAt: 範囲の外・画像なしは null', pixelAt(img, 2, 0) === null && pixelAt(img, -1, 0) === null && pixelAt(img, 0, 2) === null && pixelAt(null, 0, 0) === null);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
