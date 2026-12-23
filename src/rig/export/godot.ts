// Godot 4 用の書き出し: SpriteFrames（.tres）と AnimatedSprite2D の場面（.tscn）の文字列を作る。
// 絵のシートは sheet と同じ詰め方（run.ts）。ここは文字だけ（DOM も画像も触らない）。

/** Godot のテキスト形式で "…" の中に入れる文字列（\ と " をよける）。 */
export function gdq(s: string): string { return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n'); }

/** ノード名に使えない字（. : @ / " %）を _ にする。空なら _。 */
export function nodeName(s: string): string { return s.replace(/[.:@/"%\\]/g, '_').replace(/^\s+|\s+$/g, '') || '_'; }

/** 1 枚のシートに入るコマの数（枠 maxSide に cellW × cellH のコマを並べたとき）。入らなければ 0。 */
export function sheetCapacity(cellW: number, cellH: number, maxSide: number): number {
  if (!(cellW >= 1) || !(cellH >= 1)) return 0;
  return Math.floor(maxSide / cellW) * Math.floor(maxSide / cellH);
}

export interface GodotAnim { id: string; fps: number; loop: boolean; count: number }
export interface GodotTresOpt {
  /** .tres から見た相対のシートのファイル名（シートの順）。 */
  sheets: string[];
  cellW: number;
  cellH: number;
  /** 1 枚のシートの列数（シートごと）。 */
  cols: number[];
  /** 1 枚のシートに入るコマの数（最後以外はこの数）。 */
  perSheet: number;
  anims: GodotAnim[];
}

const f1 = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(Number(n.toFixed(6))));

/** SpriteFrames のテキスト（動きごとに name・speed・loop・frames。コマは 1 つずつ AtlasTexture）。 */
export function godotTres(o: GodotTresOpt): string {
  const total = o.anims.reduce((n, a) => n + a.count, 0);
  const out: string[] = [];
  out.push(`[gd_resource type="SpriteFrames" load_steps=${o.sheets.length + total + 1} format=3]`, '');
  o.sheets.forEach((p, i) => out.push(`[ext_resource type="Texture2D" path="${gdq(p)}" id="${i + 1}_sheet"]`));
  out.push('');
  for (let g = 0; g < total; g++) {
    const si = Math.floor(g / o.perSheet);
    const k = g - si * o.perSheet;
    const cols = o.cols[si];
    out.push(`[sub_resource type="AtlasTexture" id="AtlasTexture_${g + 1}"]`);
    out.push(`atlas = ExtResource("${si + 1}_sheet")`);
    out.push(`region = Rect2(${(k % cols) * o.cellW}, ${Math.floor(k / cols) * o.cellH}, ${o.cellW}, ${o.cellH})`, '');
  }
  out.push('[resource]');
  let g = 0;
  const anims = o.anims.map((a) => {
    const frames: string[] = [];
    for (let k = 0; k < a.count; k++) frames.push(`{\n"duration": 1.0,\n"texture": SubResource("AtlasTexture_${++g}")\n}`);
    return `{\n"frames": [${frames.join(', ')}],\n"loop": ${a.loop ? 'true' : 'false'},\n"name": &"${gdq(a.id)}",\n"speed": ${f1(a.fps)}\n}`;
  });
  out.push(`animations = [${anims.join(', ')}]`, '');
  return out.join('\n');
}

/** AnimatedSprite2D 1 つの場面。足もと（原点）がノードの原点に来るよう offset を決める（centered = true）。 */
export function godotTscn(o: { name: string; tres: string; first: string; cellW: number; cellH: number; origin: { x: number; y: number };
  /** 合図（動きの名前 → その動きの中のコマの番号と名前）。あるときだけ metadata/events に入れる。 */
  events?: readonly { anim: string; events: readonly { frame: number; name: string }[] }[];
}): string {
  const ox = o.cellW / 2 - o.origin.x;
  const oy = o.cellH / 2 - o.origin.y;
  const n = (v: number): string => String(Number(v.toFixed(4)));
  const marks = (o.events ?? []).filter((a) => a.events.length).map((a) => `"${gdq(a.anim)}": [${a.events.map((e) => `{"frame": ${e.frame}, "name": "${gdq(e.name)}"}`).join(', ')}]`);
  return [
    '[gd_scene load_steps=2 format=3]', '',
    `[ext_resource type="SpriteFrames" path="${gdq(o.tres)}" id="1_frames"]`, '',
    `[node name="${gdq(nodeName(o.name))}" type="AnimatedSprite2D"]`,
    'sprite_frames = ExtResource("1_frames")',
    `animation = &"${gdq(o.first)}"`,
    `autoplay = "${gdq(o.first)}"`,
    'centered = true',
    `offset = Vector2(${n(ox)}, ${n(oy)})`,
    ...(marks.length ? [`metadata/events = {${marks.join(', ')}}`] : []), '',
  ].join('\n');
}
