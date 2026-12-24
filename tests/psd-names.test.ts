// Run with: node --experimental-strip-types --no-warnings tests/psd-names.test.ts
// 描く人それぞれのレイヤーの名前（docs/assetmaker/pro-contract.md §6.2・§6.4）: 日本語・英語・ローマ字・Live2D や Spine の作法・お絵かきソフトが付ける名前の絵が、
// 正しい所に入り、1 枚も見た目から消えないこと。出さない物（ガイド・背景の紙・隠してある絵）は出さず、形から当てない取り込み（guess 無し）は前と同じこと。
// 絵は素体の人形から作る（利用者の絵は使わない）。読み方の細かい決まりは psd-import.test.ts・端の条件は psd-import-edge.test.ts・差し替えは psd-replace.test.ts。
import { createHash } from 'node:crypto';
import type { Layer } from 'ag-psd';
import { addVariants, buildCharacter } from '../src/rig/assign.ts';
import { slotLabel, slotsBackToFront } from '../src/rig/family.ts';
import { isPlainName } from '../src/rig/guess.ts';
import { mouthShapes } from '../src/rig/lipsync.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { stroke, type Rgb } from '../src/rig/mannequin-shapes.ts';
import { buildRigPsd } from '../src/rig/psd-out.ts';
import { replaceArt } from '../src/rig/replace-art.ts';
import { sourceFromPsd } from '../src/rig/source.ts';
import { rankTemplates } from '../src/rig/suggest.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { BuildOptions, RigCharacter, RigSource, RigSourceLayer, RigTemplate } from '../src/rig/types.ts';
import { box, diffRate, draw, group, lay, psd, raw, restOnWhite, round, sameArt, shown, source, stackOnWhite, trim, type Art } from './psd-import-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const template = (id: string): RigTemplate => BUILTIN_TEMPLATES.find((t) => t.id === id)!;
const FRONT = template('front-standard'), SIDE = template('side-standard'), QUARTER = template('quarter-standard');
const GUESS: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto', guess: true, order: 'auto' };
const PLAIN: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto' };
const RED: Rgb = [210, 40, 40], BLUE: Rgb = [40, 60, 210], GREEN: Rgb = [40, 160, 60];

// ---- 人形の絵 ------------------------------------------------------------------------------------

/** 素体の人形の、スロットごとの絵（縁は切り詰める）。ほおの赤みだけの「顔」は使わない。 */
function dollOf(t: RigTemplate): { ids: string[]; art: (...ids: string[]) => Art; label: (id: string) => string } {
  const doll = buildMannequin(t, { variants: false }), defs = slotsBackToFront(doll, t).filter((d) => doll.slots[d.id] && d.id !== 'face').reverse();
  const one = new Map(defs.map((d): [string, Art] => { const v = doll.slots[d.id].variants[0]; return [d.id, trim({ image: v.image, x: v.x, y: v.y })]; }));
  /** ids の絵を 1 枚に重ねた物（先に書いた物が手前）。 */
  const art = (...ids: string[]): Art => {
    const list = ids.map((id) => one.get(id)!), x = Math.min(...list.map((a) => a.x)), y = Math.min(...list.map((a) => a.y));
    const s = stackLayers(Math.max(...list.map((a) => a.x + a.image.width)) - x, Math.max(...list.map((a) => a.y + a.image.height)) - y, list.map((a) => ({ ...a, x: a.x - x, y: a.y - y })));
    return list.length === 1 ? list[0] : { image: s, x, y };
  };
  return { ids: defs.map((d) => d.id), art, label: (id) => slotLabel(t, defs.find((d) => d.id === id)!) };
}
/** 上（手前）から順の絵を、透明な w×h の 1 枚に重ねる（濃い方を残す）。 */
function stackLayers(w: number, h: number, list: readonly Art[]): Art['image'] {
  const data = new Uint8ClampedArray(w * h * 4);
  for (const a of [...list].reverse()) for (let j = 0; j < a.image.height; j++) for (let i = 0; i < a.image.width; i++) {
    const s = (j * a.image.width + i) * 4, d = ((a.y + j) * w + a.x + i) * 4;
    if (a.image.data[s + 3] >= data[d + 3]) data.set(a.image.data.subarray(s, s + 4), d);
  }
  return { data, width: w, height: h };
}
/** 色を替えた写し。 */
const tint = (a: Art, d: number): Art => ({ ...a, image: { ...a.image, data: a.image.data.map((v, i) => (i % 4 === 3 ? v : v + d)) } });
const doll = dollOf(FRONT), J = FRONT.joints, HEAD = doll.art('head');
/** 人形の全部に、素体の PSD のとおりの名前を付けた物（上から順）。skip = 外すスロット。 */
const base = (skip: readonly string[] = []): RigSourceLayer[] => doll.ids.filter((id) => !skip.includes(id)).map((id) => raw(doll.label(id), doll.art(id)));
const page = (layers: RigSourceLayer[], t = FRONT): RigSource => source(t.width, t.height, layers);
/** PSD のバイトを書いて読み直した元。 */
const read = (list: Layer[], t = FRONT): RigSource => sourceFromPsd(psd(t.width, t.height, list), '子');
/** 基準の姿勢の絵と、PSD を重ねた絵の差（%）。 */
const off = (c: RigCharacter, s: RigSource, t = FRONT): number => diffRate(restOnWhite(c, t), stackOnWhite(s));
const variants = (c: RigCharacter, slot: string): string => c.slots[slot]?.variants.map((v) => v.name).join() ?? '';
const own = (c: RigCharacter): string => c.customSlots.map((s) => `${s.name}→${s.bone}`).join(' ');
const sorted = (text: string): string => text.split(' ').sort().join(' ');
const loose = (c: RigCharacter): string => c.loose.map((v) => v.name).join();
const has = (notes: readonly string[], text: string): boolean => notes.some((n) => n.includes(text));

console.log('--- 1 枚だけ名前を替えて、入る所を見る ---');
{
  const eyeY = J.eyeL.y, W = HEAD.image.width, top = HEAD.y, between = (a: string, b: string, f: number): [number, number] => [J[a].x + (J[b].x - J[a].x) * f, J[a].y + (J[b].y - J[a].y) * f];
  /** 人形に足す飾り: 中心・半径（奥 = 体の絵より奥に置く）。 */
  const DECO: Record<string, readonly [number, number, number, number, '奥'?]> = {
    鼻: [J.head.x, (eyeY + J.mouth.y) / 2, 4, 4], 耳: [HEAD.x + 2, eyeY, W * 0.07, W * 0.1, '奥'], 頬: [J.eyeL.x, (eyeY + J.mouth.y) / 2, W * 0.08, W * 0.04], 髪飾り: [J.head.x + W * 0.36, top + W * 0.3, W * 0.09, W * 0.06],
    帽子: [J.head.x, top - W * 0.08, W * 0.45, W * 0.2], 眼鏡: [J.head.x, eyeY, W * 0.4, W * 0.12], 猫耳: [J.head.x - W * 0.3, top - 6, W * 0.12, W * 0.16, '奥'], 束ねた髪: [HEAD.x - 16, J.neck.y, 16, 60, '奥'],
    首元: [J.neck.x, J.neck.y + 14, 22, 12], 胸元: [J.chest.x, J.chest.y, 8, 8], 腰: [J.hip.x, J.hip.y - 6, 50, 8], 裾: [J.hip.x, J.hip.y + 50, 90, 60], 背中: [J.chest.x, J.chest.y - 30, 170, 90, '奥'],
    手首: [...between('armLowerL', 'handL', 0.85), 18, 12], 指: [J.handL.x, J.handL.y + 14, 4, 3], 肩: [...between('armUpperL', 'armLowerL', 0.2), 26, 22], 膝: [J.legLowerL.x, J.legLowerL.y, 18, 18],
    しっぽ: [J.hip.x + 100, J.hip.y + 40, 60, 14, '奥'], しっぽの先: [J.hip.x + 150, J.hip.y + 46, 12, 12, '奥'], 右手の先: [J.handR.x + 14, J.handR.y - 60, 10, 90], 左手の前: [J.handL.x, J.handL.y - 12, 50, 60], 腰の横: [J.hip.x + 70, J.hip.y + 50, 34, 30],
  };
  /** 種類・絵（人形のスロットか、足す飾り）・入ってよい所（スロットか @骨）・名前。 */
  const TABLE: readonly (readonly [string, string, string, string])[] = [
    ['顔と頭', 'head', 'head', '頭|顔|かお|あたま|頭部|輪郭|顔の輪郭|フェイスライン|顔（肌）|顔_塗り|顔 2|Head|Face|face_base|Face Line|kao|atama'],
    ['顔と頭', '鼻', 'nose', '鼻|Nose|鼻_線'], ['顔と頭', '耳', 'earL @head', '左耳|左みみ|耳_L|エルフ耳 L|Ear_L|mimi_L'], ['顔と頭', '頬', '@head', '頬|ほっぺ|チーク|頬紅|照れ|頬の赤み|cheek_L|blush|hoho'],
    ['目', 'eyeL', 'eyeL', '左目|目L|目_L|左目2|左目のコピー|左目 のコピー 2|左目_通常|左目もと|目（左）2|Eye_L|EyeL|LeftEye|Eye Left|eye_l 2|me_L'], ['目', 'eyeL+eyeR', 'eyeL eyeR', '目|両目|目 2|目元|目_基本|目（通常）|Eyes|eye_normal|eye-indifferent'],
    ['目', 'eyeL', 'eyeL', '左白目|左黒目|左の瞳|左まつげ|左上まつ毛|左まぶた|左目ハイライト|左目_まつげ|Eyelash_L|EyeBall_L|Iris_L|Upper Eyelash L|matsuge_L'],
    ['まゆ', 'browL', 'browL', '左眉|左まゆ|左まゆげ|左眉毛|左マユ|左マユ毛|眉_L|まゆ左|左眉のコピー|Eyebrow_L|brow_L copy 3|mayu_L|mayuge_L'], ['まゆ', 'browL+browR', 'browL browR', '眉|まゆ|まゆげ|両眉|眉 2|眉_困り|Eyebrows|mayu'],
    ['口', 'mouth', 'mouth', '口|くち|口もと|口元|口 2|口のコピー|口_あ|口-あ|口（通常）|口閉じ|口_笑顔|唇|Mouth|mouth_a|mouth_closed|mouth-smile|lips|kuchi'],
    ['髪', 'hairFront', 'hairFront', '前髪|まえがみ|前がみ|前髪 2|前髪のコピー|前髪(1)|01_前髪|前髪A|髪_前|髪|髪の毛|Hair Front|front_hair|HairFront|bangs copy|Hair|maegami|マエガミ|マエガミ 2'],
    ['髪', 'hairBack', 'hairBack', '後ろ髪|後髪|うしろ髪|後ろ髪 2|後ろ髪のコピー|髪_後ろ|襟足|Hair Back|BackHair|back_hair_01|ushirogami'], ['髪', 'hairSideL', 'hairSideL', '左横髪|横髪 左|左よこ髪|左サイドの髪|左もみあげ|左触角|左横髪2|SideHair_L|sidelock_L|momiage_L'],
    ['髪', 'hairSideL+hairSideR', 'hairSideL hairSideR', '横髪|もみあげ|触角|side hair'], ['髪', '髪飾り', '@head', 'アホ毛|毛束|アホ毛2|ahoge'], ['髪', '束ねた髪', '@head @hairSideL @hairBack', 'ポニーテール|ツインテール|左おさげ|左三つ編み|Twintail_L|ponytail'],
    ['首と体', 'neck', 'neck', '首|くび|首元|首2|Neck|kubi|クビ'], ['首と体', 'body', 'body', '体|胴体|からだ|身体|ボディ|上半身|素体|体 2|胸|むね|お腹|体のコピー|Body|Torso|body_base|Upper Body|Chest|karada|カラダ'], ['首と体', 'hips', 'hips', '腰|お尻|腰回り|下半身|Hips|Pelvis|Waist|koshi'],
    ['服', 'body', 'body', '服|洋服|衣装|上着|うわぎ|シャツ|Tシャツ|ブラウス|ジャケット|コート|パーカー|セーター|制服|ワンピース|ドレス|着物|鎧|服2|服のコピー|服_下塗り|Clothes|Shirt|T-shirt|jacket_01|Hoodie|top|outfit|fuku'],
    ['服', 'body', 'body @chest', 'tops_new|服の影|冬服|シャツの柄|衣装差分A'], ['服', 'hips', 'hips', 'ズボン|パンツ|短パン|ジーンズ|スパッツ|袴|Pants|Shorts|zubon'], ['服', '裾', 'skirt', 'スカート|ミニスカート|スカート 2|スカート前|Skirt'],
    ['服', '首元', '@neck @chest', 'えり|襟|衿|ネクタイ|リボンタイ|ネックレス|チョーカー|マフラー|Collar|Tie|scarf'], ['服', '胸元', '@chest', 'ボタン|ブローチ|バッジ|胸ポケット|名札|胸当て|button'], ['服', '腰', '@hip', 'ベルト|帯|腰布|ベルト2|Belt|obi'], ['服', '背中', 'cape', 'マント|ケープ|マント 2|Cape|cloak'], ['服', '背中', '@chest', '羽|翼|つばさ|天使の羽|Wings|リュック'],
    ['腕と手', 'armUpperL', 'armUpperL', '左上腕|左二の腕|上腕 左|左上腕2|左肩|左袖|左そで|袖_L|Upper Arm L|UpperArm_L|arm_upper_l|Sleeve_L|sode_L'], ['腕と手', 'armLowerL', 'armLowerL', '左前腕|左腕下|左下腕|左前腕のコピー|左腕下_塗り|LowerArm_L|Forearm_L'], ['腕と手', 'handL', 'handL', '左手|左手首|左手 2|手_L|左こぶし|左手袋|左グローブ|Hand_L|LeftHand|hand_L copy|Glove_L|te_L'],
    ['腕と手', 'handL+armLowerL+armUpperL', 'armUpperL', '左腕|左うで|腕_L|左腕 2|左腕のコピー|左腕_塗り|左腕_下塗り|Arm_L|LeftArm|ude_L|左ウデ|ウデ_L'], ['腕と手', '手首', '@armLowerL @handL', '左腕輪|左ブレスレット|腕時計|左袖口|うで装備|watch'], ['腕と手', '指', '@handL', '指輪|左爪|ネイル|ring'], ['腕と手', '肩', '@armUpperL', '左肩当て|腕章|shoulderpad_L'],
    ['脚と足', 'legUpperL', 'legUpperL', '左太もも|左もも|左ふともも|左太股|もも_L|左太もも 2|Thigh_L|UpperLeg_L|futomomo_L'], ['脚と足', 'legLowerL', 'legLowerL', '左すね|左スネ|左ふくらはぎ|左ひざ下|左靴下|左靴下_塗り|左靴下_下塗り|左ソックス|左ニーハイ|左ストッキング|Shin_L|Calf_L|Socks L|sune_L'], ['脚と足', 'footL', 'footL', '左足先|左つま先|左靴|左くつ|左ブーツ|左スニーカー|左ブーツ 2|左靴_下塗り|靴_L|Foot_L|Shoe_L|Boot_L|kutsu_L'],
    ['脚と足', 'footL+legLowerL+legUpperL', 'legUpperL', '左脚|左足|左あし|脚_L|左脚 2|左脚_下塗り|Leg_L|LeftLeg|ashi_L|左アシ|アシ_L'], ['脚と足', 'footL+footR', 'footL footR', '靴|くつ|ブーツ|スニーカー|靴 2|Shoes|Boots'], ['脚と足', '膝', '@legLowerL', '左膝|左ひざ|左膝当て|knee_L'],
    ['頭の飾り', '帽子', 'headAcc @head', '帽子|ぼうし|ハット|王冠|ヘルメット|帽子 2|Hat|Crown'], ['頭の飾り', '髪飾り', '@head headAcc', '髪飾り|ヘアピン|髪留め|リボン|カチューシャ|ヘッドドレス|髪飾り2|花飾り|hairpin|Hair Clip|ribbon'], ['頭の飾り', '眼鏡', '@head', '眼鏡|メガネ|サングラス|マスク|眼帯|めがね2|Glasses|mask'], ['頭の飾り', '猫耳', 'animalEarL @head', '左猫耳|けもみみ|うさ耳|Cat Ear L'],
    ['尾と持ち物', 'しっぽ', 'tail', 'しっぽ|尻尾|尾|しっぽ 2|Tail|shippo'], ['尾と持ち物', 'しっぽの先', '@tail', 'しっぽ飾り|しっぽのリボン|尻尾飾り'], ['尾と持ち物', '右手の先', 'itemR @handR @hip', '武器|持ち物|剣|刀|杖|槍|杖2|Sword|weapon'], ['尾と持ち物', '左手の前', 'itemL @handL @armLowerL', '盾|左手の盾|Shield'], ['尾と持ち物', '腰の横', '@hip', 'かばん|バッグ|ポーチ|Bag'],
    ['ソフトが付ける名前', 'body', 'body', 'レイヤー 12|レイヤー 12 のコピー|レイヤー 3 のコピー 2|Layer 7|Layer 7 copy 2|新規レイヤー|選択部分から|挿入されたイメージ|べた塗り 1|グラデーション 1|シェイプ 1|長方形 1|ベクトルスマートオブジェクト|Color Fill 1|12'],
    ['仮の名前', 'body', 'body @chest', '仮|差分|新規|試作 3|final|merged|塗り直し|あああ|test'],
  ];
  const parts = new Map<string, { n: number; bad: string[] }>(), seen = new Set<string>();
  for (const [part, on, want, names] of TABLE) for (const name of names.split('|')) {
    const deco = DECO[on], swap = deco ? [] : on.split('+'), layers = base(swap), one = raw(name, deco ? round(deco[0], deco[1], deco[2], deco[3], RED) : doll.art(...swap));
    const at = deco ? (deco[4] ? layers.length : 0) : doll.ids.findIndex((id) => swap.includes(id));
    layers.splice(at, 0, one);
    const { character: c } = buildCharacter(page(layers), FRONT, GUESS), rest = new Set(doll.ids.filter((id) => !swap.includes(id)));
    const got = Object.keys(c.slots).filter((id) => !rest.has(id)).map((id) => { const s = c.customSlots.find((k) => k.id === id); return s ? '@' + s.bone : id; }), ok = want.split(' ');
    const row = parts.get(part) ?? { n: 0, bad: [] };
    parts.set(part, row); row.n++; seen.add(name);
    if (c.loose.length > 0 || got.length === 0 || !got.every((g) => ok.includes(g)) || (on.includes('+') && !on.startsWith('handL') && !on.startsWith('footL+leg') && got.length < 2)) row.bad.push(`${name}=${c.loose.length > 0 ? '未割り当て' : got.join('＋') || 'なし'}`);
  }
  for (const [part, { n, bad }] of parts) check(`${part}: ${n} 個の名前が、正しい所に入る`, bad.length === 0, bad.join(' '));
  check('表の名前は 400 個より多い', seen.size > 400, `${seen.size} 個`);
}

console.log('--- 作法ごとの全身の PSD ---');
{
  const LIMBS = ['armUpper', 'armLower', 'hand', 'legUpper', 'legLower', 'foot'].flatMap((s) => [s + 'L', s + 'R']);
  const FACE = ['head', 'mouth', 'eyeL', 'eyeR', 'browL', 'browR'], TRUNK = ['body', 'hips', 'hairFront', 'hairBack'];
  /** 組んで、見た目・未割り当て・絵の入った所を見る。want = 絵が入っているはずのスロット・parts = 自分のパーツ。 */
  const whole = (label: string, s: RigSource, want: readonly string[], parts: string, t = FRONT): RigCharacter => {
    const { character: c, notes } = buildCharacter(s, t, GUESS), miss = want.filter((id) => !(c.slots[id]?.active >= 0)), d = off(c, s, t);
    check(`${label}: 全部の絵が正しい所に入り、見た目が PSD と同じ`, miss.length === 0 && c.loose.length === 0 && own(c) === parts && d <= 0.1, `差 ${d.toFixed(3)}%・足りない ${miss.join() || 'なし'}・未割り当て ${loose(c) || 'なし'}・自分のパーツ ${own(c) || 'なし'}${miss.length ? '・' + notes.join(' / ') : ''}`);
    return c;
  };
  /** 人形の 1 枚ずつに、names の順で名前を付ける（スロット: 名前）。 */
  const named = (d: ReturnType<typeof dollOf>, names: Record<string, string>): Layer[] => d.ids.filter((id) => names[id] !== undefined).map((id) => lay(names[id], d.art(id)));
  const both = (f: (side: '左' | '右', s: 'L' | 'R') => Record<string, string>): Record<string, string> => ({ ...f('左', 'L'), ...f('右', 'R') });

  whole('かなの名前', read(named(doll, { hairFront: 'まえがみ', hairBack: 'うしろがみ', head: 'かお', mouth: 'くち', neck: 'くび', body: 'ふく', hips: 'おしり', ...both((k, s) => ({ ['hairSide' + s]: k + 'よこがみ', ['eye' + s]: k + '目', ['brow' + s]: k + 'まゆげ', ['armUpper' + s]: k + 'そで', ['armLower' + s]: k + '腕下', ['hand' + s]: k + 'てぶくろ', ['legUpper' + s]: k + 'ふともも', ['legLower' + s]: k + 'くつした', ['foot' + s]: k + 'くつ' })) })), [...LIMBS, ...FACE, ...TRUNK, 'neck'], '');
  whole('番号とコピーの付いた名前', read(named(doll, { hairFront: '前髪 のコピー', hairBack: '後ろ髪 2', head: '顔 のコピー 2', mouth: '口2', neck: '首 copy', body: '体(1)', hips: '腰_01', ...both((k, s) => ({ ['hairSide' + s]: `横髪 ${k} 2`, ['eye' + s]: k + '目2', ['brow' + s]: k + '眉 のコピー', ['armUpper' + s]: k + '上腕 3', ['armLower' + s]: `前腕${k} のコピー`, ['hand' + s]: k + '手2', ['legUpper' + s]: k + '太もも 2', ['legLower' + s]: k + 'すね のコピー', ['foot' + s]: k + '靴_2' })) })), [...LIMBS, ...FACE, ...TRUNK, 'neck'], '');
  whole('英語の名前', read(named(doll, { hairFront: 'Hair Front', hairBack: 'back_hair', head: 'Face Base', mouth: 'mouth_closed', neck: 'Neck', body: 'T-Shirt', hips: 'Pants', ...both((_k, s) => ({ ['hairSide' + s]: 'SideHair_' + s, ['eye' + s]: (s === 'L' ? 'Left' : 'Right') + 'Eye', ['brow' + s]: `Eyebrow ${s} copy`, ['armUpper' + s]: 'UpperArm_' + s, ['armLower' + s]: 'lower arm ' + s, ['hand' + s]: 'hand' + s, ['legUpper' + s]: 'Thigh ' + s, ['legLower' + s]: 'shin.' + s, ['foot' + s]: 'Boot_' + s })) })), [...LIMBS, ...FACE, ...TRUNK, 'neck'], '');
  whole('ローマ字の名前', read(named(doll, { hairFront: 'maegami', hairBack: 'ushirogami', head: 'kao', mouth: 'kuchi', neck: 'kubi', body: 'karada', hips: 'koshi', ...both((_k, s) => ({ ['hairSide' + s]: 'momiage_' + s, ['eye' + s]: 'me_' + s, ['brow' + s]: 'mayu_' + s, ['armUpper' + s]: 'sode_' + s, ['hand' + s]: 'te_' + s, ['legUpper' + s]: 'futomomo_' + s, ['legLower' + s]: 'sune_' + s, ['foot' + s]: 'kutsu_' + s })) })), [...LIMBS.filter((s) => !s.startsWith('armLower')), ...FACE, ...TRUNK, 'neck'], '');

  // Live2D に渡す PSD: 目は部品ごと・口は上下の唇と中・髪は束ごと。体は、袖や靴下と重ねてある
  const eye = (s: 'L' | 'R') => { const e = J['eye' + s]; return { white: round(e.x, e.y, 20, 14, [255, 255, 255]), iris: round(e.x + 2, e.y, 9, 11, BLUE), light: round(e.x + 5, e.y - 4, 3, 3, [255, 255, 255]), lash: draw(...stroke([[e.x - 20, e.y - 8], [e.x, e.y - 16], [e.x + 20, e.y - 8]], 3, [40, 20, 30])) }; };
  const M = J.mouth, lips = (n: readonly string[]): Layer[] => [lay(n[0], round(M.x, M.y - 6, 16, 4, [190, 80, 90])), lay(n[1], round(M.x, M.y + 7, 16, 4, [200, 90, 100])), lay(n[2], box(Math.round(M.x) - 8, Math.round(M.y) - 5, 16, 4, [250, 250, 250])), lay(n[3], round(M.x, M.y + 4, 7, 3, [230, 110, 120])), lay(n[4], round(M.x, M.y, 14, 7, [120, 20, 30]))];
  const arm = (k: string, s: string): Layer => group(k + '腕', [lay('袖', tint(doll.art('armUpper' + s), -30)), lay('手', doll.art('hand' + s)), lay('前腕', doll.art('armLower' + s)), lay('上腕', doll.art('armUpper' + s))]);
  const leg = (k: string, s: string): Layer => group(k + '脚', [lay('靴', doll.art('foot' + s)), lay('靴下', tint(doll.art('legLower' + s), -40)), lay('ふともも', doll.art('legUpper' + s))]);
  const live2d = whole('Live2D の作法（日本語・目と口の部品・グループ）', read([
    group('前髪', [lay('前髪1', doll.art('hairFront')), lay('前髪の影', round(J.head.x, J.head.y - 40, 60, 10, [200, 150, 140]))]),
    group('顔パーツ', [
      group('右目', [lay('まつげ', eye('R').lash), lay('ハイライト', eye('R').light), lay('瞳', eye('R').iris), lay('白目', eye('R').white)]),
      group('左目', [lay('左目まつげ', eye('L').lash), lay('左目ハイライト', eye('L').light), lay('左目瞳', eye('L').iris), lay('左目白目', eye('L').white)]),
      lay('右眉', doll.art('browR')), lay('左眉', doll.art('browL')), group('口', lips(['上唇', '下唇', '歯', '舌', '口内'])), lay('頬', round(J.eyeL.x, M.y - 14, 12, 6, [250, 180, 170])),
    ]),
    group('顔', [lay('輪郭', HEAD), lay('右耳', round(HEAD.x + HEAD.image.width - 2, J.eyeR.y, 12, 18)), lay('左耳', round(HEAD.x + 2, J.eyeR.y, 12, 18))]),
    group('体', [lay('えり', round(J.neck.x, J.neck.y + 12, 26, 9, [240, 240, 250])), lay('リボン', round(J.neck.x, J.neck.y + 24, 14, 8, RED)), lay('服', doll.art('body')), lay('首', doll.art('neck'))]),
    arm('右', 'R'), arm('左', 'L'), group('下半身', [lay('スカート', round(J.hip.x, J.hip.y + 30, 80, 50, [90, 60, 120])), lay('腰', doll.art('hips')), leg('右', 'R'), leg('左', 'L')]), lay('後ろ髪', doll.art('hairBack')),
  ]), [...LIMBS.filter((s) => !s.startsWith('legLower')), ...FACE, ...TRUNK, 'neck', 'earL', 'earR', 'skirt'], '頬→head えり→chest リボン→head');
  check('Live2D の作法: 目と口は、部品を重ねた 1 枚になる（まばたきや口の形で、片方だけ残らない）', ['eyeL', 'eyeR', 'mouth'].every((s) => live2d.slots[s].variants.length === 1), ['eyeL', 'eyeR', 'mouth'].map((s) => variants(live2d, s)).join(' ｜ '));
  whole('Live2D の作法（英語）', read([
    lay('bangs_center', doll.art('hairFront')), group('Eye_L', [lay('eyelash_upper', eye('L').lash), lay('iris', eye('L').iris), lay('highlight', eye('L').light), lay('eye_white', eye('L').white)]), group('Eye_R', [lay('Eye_R_lash', eye('R').lash), lay('Eye_R_iris', eye('R').iris), lay('Eye_R_white', eye('R').white)]),
    lay('Brow_L', doll.art('browL')), lay('Brow_R', doll.art('browR')), group('Mouth', lips(['upper lip', 'lower lip', 'teeth', 'tongue', 'mouth inside'])), lay('Face Base', HEAD), group('Body', [lay('jacket', doll.art('body')), lay('neck', doll.art('neck')), lay('pants', doll.art('hips'))]),
    ...(['L', 'R'] as const).flatMap((s) => [group('Arm_' + s, [lay(`Arm_${s}_upper`, doll.art('armUpper' + s)), lay(`Arm_${s}_lower`, doll.art('armLower' + s)), lay('hand', doll.art('hand' + s))]), group('Leg_' + s, [lay('boots', doll.art('foot' + s)), lay('stocking', doll.art('legLower' + s)), lay('thigh', doll.art('legUpper' + s))])]), lay('Hair Back', doll.art('hairBack')),
  ]), [...LIMBS.filter((s) => !s.startsWith('legLower')), ...FACE, ...TRUNK, 'neck'], '');

  // Spine の作法: front = 手前・rear = 奥。横向きは手前が R・斜めは手前が L
  for (const [t, near, far] of [[SIDE, 'R', 'L'], [QUARTER, 'L', 'R']] as const) {
    const d = dollOf(t), limb = (word: string, s: string): Record<string, string> => ({ ['armUpper' + s]: word + '-upper-arm', ['armLower' + s]: word + '-bracer', ['hand' + s]: word + '-fist', ['legUpper' + s]: word + '-thigh', ['legLower' + s]: word + '-shin', ['foot' + s]: word + '-foot' });
    const names: Record<string, string> = { hairFront: 'bangs', hairBack: 'hair-back', head: 'head', mouth: 'mouth-smile', eyeL: 'eyeL', eyeR: 'eye-indifferent', body: 'torso', hips: 'hips', neck: 'neck', browL: 'browL', browR: 'browR', hairSideL: 'side-hair-L', hairSideR: 'side-hair-R', ...limb('front', near), ...limb('rear', far) };
    whole(`Spine の作法（${t.name}）`, read(named(d, names), t), Object.keys(names).filter((id) => d.ids.includes(id)), '', t);
  }

  // 服だけを描いた立ち絵・体に服を重ねた立ち絵
  const face = [lay('前髪', doll.art('hairFront')), lay('左目', doll.art('eyeL')), lay('右目', doll.art('eyeR')), lay('口もと', doll.art('mouth')), lay('まゆ', doll.art('browL', 'browR')), lay('顔', HEAD)], sleeves = both((k, s) => ({ ['armUpper' + s]: k + '袖' })), up = (s: string) => ['legUpper' + s, 'legLower' + s, 'foot' + s];
  whole('服だけの立ち絵（服・袖・ズボン・ブーツ）', read([...face, lay('左手', doll.art('handL')), lay('右手', doll.art('handR')), ...(['L', 'R'] as const).map((s) => lay(sleeves['armUpper' + s], doll.art('armLower' + s, 'armUpper' + s))), lay('服', doll.art('body')), lay('ズボン', doll.art('hips', 'legUpperL', 'legUpperR')), lay('ブーツ', doll.art('footL', 'footR', 'legLowerL', 'legLowerR')), lay('後ろ髪', doll.art('hairBack'))]), [...FACE, ...TRUNK, 'armUpperL', 'armUpperR', 'handL', 'handR', 'footL', 'footR'], '');
  whole('体に服を重ねた立ち絵（服は胸の骨のパーツ）', read([...face, lay('服', tint(doll.art('body'), -60)), lay('左腕', doll.art('handL', 'armLowerL', 'armUpperL')), lay('右腕', doll.art('handR', 'armLowerR', 'armUpperR')), lay('左脚', doll.art(...up('L'))), lay('右脚', doll.art(...up('R'))), lay('体', doll.art('body', 'hips', 'neck')), lay('後ろ髪', doll.art('hairBack'))]), [...FACE, 'body', 'hairFront', 'hairBack', 'armUpperL', 'armUpperR', 'legUpperL', 'legUpperR'], '服→chest');
}

console.log('--- 四足の脚の、かなの名前 ---');
{
  const t = template('quad-sd'), d = dollOf(t), leg = (id: string): string | null => (/^arm(Upper|Lower)|^hand/.test(id) ? 'arm' : /^leg|^foot/.test(id) ? 'leg' : null), sides = ['L', 'R'], at = (kind: string, s: string): string[] => d.ids.filter((id) => leg(id) === kind && id.endsWith(s));
  const make = (fore: string, hind: string, o: BuildOptions): string => {
    const legs = sides.flatMap((s) => [raw(`${fore}（${s === 'R' ? '手前' : '奥'}）`, d.art(...at('arm', s))), raw(`${hind}（${s === 'R' ? '手前' : '奥'}）`, d.art(...at('leg', s)))]);
    const c = buildCharacter(page([...legs, ...d.ids.filter((id) => !leg(id)).map((id) => raw(d.label(id), d.art(id)))], t), t, o).character;
    return Object.keys(c.slots).filter((id) => leg(id)).map((id) => `${id}=${shown(c, id)!.x}`).sort().join(' ') + c.loose.length + own(c);
  };
  const want = [GUESS, PLAIN].map((o) => make('前脚', '後ろ脚', o)), bad = [['まえあし', 'うしろあし'], ['マエアシ', 'ウシロアシ'], ['前肢', '後肢'], ['前あし', '後あし']].filter(([a, b]) => [GUESS, PLAIN].some((o, i) => make(a, b, o) !== want[i]));
  check('「まえあし」「うしろあし」「前肢」「後肢」は、「前脚」「後ろ脚」と同じ所に入る', bad.length === 0 && /^armUpperL=\d+ armUpperR=\d+ legUpperL=\d+ legUpperR=\d+0$/.test(want[0]), `${want[0]} ${bad.join(' ')}`);
  const ids = rankTemplates(page([...sides.flatMap((s) => [raw('まえあし', d.art(...at('arm', s))), raw('ウシロアシ', d.art(...at('leg', s)))]), ...d.ids.filter((id) => !leg(id) && !/^(tail|muzzle|jaw)/.test(id)).map((id) => raw(d.label(id), d.art(id)))], t), BUILTIN_TEMPLATES, GUESS).map((e) => e.id);
  check('かなの前足と後ろ足の名前が在る絵は、四足の素体とだけ比べる', ids.length === 2 && ids.every((id) => id.startsWith('quad')), ids.join());
}

console.log('--- 全体を包むグループの名前（人の名前・「体」など）---');
{
  const inside = (list: RigSourceLayer[], ...path: string[]): RigSourceLayer[] => list.map((l) => ({ ...l, path: [...path, ...l.path] })), blank = (ids = doll.ids): RigSourceLayer[] => ids.map((id) => raw('レイヤー 1', doll.art(id)));
  /** 入った所と、出している絵。 */
  const seats = (c: RigCharacter): string => Object.keys(c.slots).map((id) => `${c.customSlots.find((k) => k.id === id)?.name ?? id}=${doll.ids.find((v) => sameArt(shown(c, id), doll.art(v))) ?? '?'}`).sort().join(' ');
  const make = (list: RigSourceLayer[], o = GUESS): RigCharacter => buildCharacter(page(list), FRONT, o).character, plain = make(blank()), want = seats(plain);
  const WORDS = ['mayu', 'マユ', 'くび', 'うで', '帯', '体', '頭', '顔', 'かお', '腕', '剣', '瞳', '髪', '首 2', 'キャラ'];
  const guide = raw('ガイド', round(80, 80, 30, 30, GREEN)), paper = raw('背景の絵', round(90, 90, 40, 40, GREEN), { path: ['背景'] });
  const bad = WORDS.filter((w) => [inside(blank(), w), inside(blank(), 'キャラ', w), inside(blank(), w, w), [guide, ...inside(blank(), w)]].some((list) => seats(make(list)) !== want) || !seats(make([...inside(blank(), w), paper])).includes('armUpperL=armUpperL'));
  check(`中の名前の無い PSD を包むグループの名前は、部品の名前と読まない（${WORDS.length} 個）`, bad.length === 0 && Object.keys(plain.slots).length === doll.ids.length, bad.join() || want.slice(0, 60));
  const white = ['レイヤー 0', '白背景'].map((n) => make([...inside(blank(), 'mayu'), raw(n, box(0, 0, FRONT.width, FRONT.height, [255, 255, 255]))]));
  check('グループの外に、画面を覆う白地が在っても同じ（白地は未割り当て）', white.every((c) => seats(c) === want && c.loose.length === 1), white.map((c) => Object.keys(c.slots).length).join());
  const labeled = seats(make(base())), named = WORDS.filter((w) => seats(make(inside(base(), w))) !== labeled);
  check('中に名前が在る PSD は、包んでも包まなくても同じ', named.length === 0, named.join());
  const ranks = JSON.stringify(rankTemplates(page(blank()), BUILTIN_TEMPLATES, GUESS)), other = ['mayu', '体', '剣'].filter((w) => JSON.stringify(rankTemplates(page(inside(blank(), w)), BUILTIN_TEMPLATES, GUESS)) !== ranks);
  check('合う素体えらびも、包まない時と同じ点', other.length === 0, other.join());
  const swap = ['mayu', '頭'].map((w) => replaceArt(make(inside(blank(), w)), FRONT, page(inside(blank().map((l, i) => ({ ...l, image: tint({ ...l }, -20 - i).image })), w))));
  check('差し替えも同じ読み方: 25 枚とも、自分の描き直しに入れ替わる', swap.every((r) => r.replaced === doll.ids.length && r.added === 0 && !has(r.notes, '前の絵のまま')), swap.map((r) => `${r.replaced}+${r.added}`).join());
  // 描き直した所だけの PSD: 広く描いてあるのは全身だけなので、グループの名前は部品の名前。中の絵が、どれも別の今の絵とそっくりなら、その絵へ
  const all = make(base()), part = (name: string, list: [string, Art][]) => { const r = replaceArt(all, FRONT, page(inside(list.map(([n, a]) => raw(n, a)), name))); return `${r.replaced}+${r.added} ${Object.keys(r.character.slots).filter((id) => r.character.slots[id].variants.some((v, i) => v.image !== all.slots[id]?.variants[i]?.image)).sort()}`; };
  const again = (id: string, d = 20): Art => tint(doll.art(id), d), lip = (w: number): Art => round(J.mouth.x, J.mouth.y, w, 5, RED);
  const redrawn = [part('前髪', [['レイヤー 1', again('hairFront')], ['レイヤー 2', again('hairFront', 10)]]), part('口', [['あ', lip(12)], ['い', lip(16)]]), part('髪', ['hairFront', 'hairSideL', 'hairSideR', 'hairBack'].map((id, i) => ['レイヤー ' + i, again(id)]))];
  check('描き直した所だけの PSD: 「前髪」の中の 2 枚は前髪へ（頭の絵を、髪の絵に替えない）・「口」の「あ」「い」は口へ・「髪」の中の 4 枚はそれぞれの髪へ', redrawn.join(' ') === '2+0 hairFront 0+2 mouth 4+0 hairBack,hairFront,hairSideL,hairSideR', redrawn.join(' '));
  // グループの名前が、部品の名前の物
  const FACE = doll.ids.filter((id) => /^(head|hair|eye|brow|mouth)/.test(id)), only = make(inside(blank(FACE), '頭')), arm = ['handL', 'armLowerL', 'armUpperL'];
  check('頭だけの PSD の「頭」・左右の決まった「左腕」・1 枚だけ・2 つに分かれたグループの名前は、今までどおり部品の名前', Object.keys(only.slots).join() === 'head' && Object.keys(make(inside(blank(arm), '左腕')).slots).join() === 'armUpperL' && Object.keys(make(inside(blank(['body']), '腰')).slots).join() === 'hips'
    && Object.keys(make([...inside(blank(FACE), '頭'), ...inside(blank(doll.ids.filter((id) => !FACE.includes(id))), '体')]).slots).sort().join() === 'body,head', Object.keys(only.slots).join());
  const bangs = addVariants(plain, FRONT, page(inside([raw('レイヤー 1', doll.art('hairFront')), raw('レイヤー 2', tint(doll.art('hairFront'), 20))], '前髪')), '別の髪');
  check('「PSD から足す」と、形から当てない取り込みでは、グループの名前のまま', bangs.added === 2 && bangs.character.slots.hairFront.variants.length === 3 && Object.keys(make(inside(blank(), 'くび'), PLAIN).slots).join() === 'neck', `${bangs.added}`);
}

console.log('--- 色ごとに分けた PSD と、大まかに分けた PSD ---');
{
  const FACE = /^(head|hair|eye|brow|mouth|muzzle|jaw|animalEar)/, limb = (kind: string, side = ''): RegExp => new RegExp(`^(${kind}).*${side}$`), ARM = 'arm|hand', LEG = 'leg|foot', TRUNK = /^(body|hips|neck)/;
  /** 部位の分け方: 3 枚（頭・胴と腕・脚）から 8 枚（髪の前後・頭・胴・手足 4 本）まで。 */
  const CUTS: readonly RegExp[][] = [[FACE, new RegExp(`^(body|hips|neck|${ARM})`), limb(LEG)], [FACE, TRUNK, limb(ARM), limb(LEG)], [FACE, TRUNK, limb(ARM, 'L'), limb(ARM, 'R'), limb(LEG, 'L'), limb(LEG, 'R')], [/^hair(Front|Side)/, /^(head|eye|brow|mouth|muzzle|jaw|animalEar)/, /^hairBack/, TRUNK, limb(ARM, 'L'), limb(ARM, 'R'), limb(LEG, 'L'), limb(LEG, 'R')]];
  /** 絵を k 色に寄せて、色ごとの 1 枚に分ける。 */
  const inks = (im: Art['image'], k: number): RigSourceLayer[] => {
    const key = (i: number): number => ((im.data[i] >> 4) << 8) | ((im.data[i + 1] >> 4) << 4) | (im.data[i + 2] >> 4), n = new Map<number, number>();
    for (let i = 0; i < im.data.length; i += 4) if (key(i) !== 0xfff) n.set(key(i), (n.get(key(i)) ?? 0) + 1);
    const top = [...n].sort((a, b) => b[1] - a[1]).slice(0, k).map(([c]) => c), far = (a: number, b: number): number => Math.abs((a >> 8) - (b >> 8)) + Math.abs(((a >> 4) & 15) - ((b >> 4) & 15)) + Math.abs((a & 15) - (b & 15)), out = top.map(() => new Uint8ClampedArray(im.data.length));
    for (let i = 0; i < im.data.length; i += 4) if (key(i) !== 0xfff) out[top.reduce((b, c, m) => (far(key(i), c) < far(key(i), top[b]) ? m : b), 0)].set([im.data[i], im.data[i + 1], im.data[i + 2], 255], i);
    return out.map((data, i) => raw(i === 0 ? '線画' : `色 ${i}`, trim({ image: { data, width: im.width, height: im.height }, x: 0, y: 0 })));
  };
  const split: string[] = [], whole: string[] = [], ranked: string[] = [];
  for (const t of BUILTIN_TEMPLATES) {
    const d = dollOf(t);
    CUTS.forEach((cut) => {
      const list = cut.map((re) => d.ids.filter((id) => re.test(id))).filter((ids) => ids.length > 0).map((ids, i) => raw(`レイヤー ${i + 1}`, d.art(...ids)));
      if (buildCharacter(page(list, t), t, GUESS).character.loose.length > 0) split.push(`${t.id} ${list.length} 枚`);
    });
    const im = stackOnWhite(page(d.ids.map((id) => raw(id, d.art(id))), t));
    for (const k of [3, 5, 8]) {
      const list = inks(im, k), got = [page(list, t), page(list.map((l) => ({ ...l, path: ['mayu'] })), t), page(list.map((l, i) => ({ ...l, name: `レイヤー ${i + 1}` })), t)].map((q) => buildCharacter(q, t, GUESS));
      if (got.some(({ character: c, notes }) => c.loose.length !== list.length || Object.keys(c.slots).length > 0 || notes.join() !== `未割り当て ${list.length}`)) whole.push(`${t.id} ${k} 色`);
    }
    if (rankTemplates(page(inks(im, 5), t), [t], GUESS).some((e) => e.score > 0)) ranked.push(t.id);
  }
  check('名前の無い PSD が 3〜8 枚の大まかな部位でも、素体 11 種とも、どの絵も骨に付く', split.length === 0, split.join());
  check('色ごとに分けた PSD（線画と 2〜7 色・グループに包んだ物・「レイヤー 1」の名前）は、素体 11 種とも、全部が未割り当て（骨に付けて、ちぎらない）', whole.length === 0, whole.join());
  check('色ごとに分けた PSD は、どの素体にも当たらない（0 点）', ranked.length === 0, ranked.join());
  const c = buildCharacter(page(base()), FRONT, GUESS).character, wide = replaceArt(c, FRONT, page([raw('tops_new', tint(doll.art('body'), 20)), ...['羽衣 1', '羽衣 2'].map((n, i) => raw(n, round(J.chest.x, J.chest.y, 200 - i * 10, 260 - i * 10, GREEN)))]));
  check('組み立てたキャラクターへの差し替えでは、広い絵ばかりの PSD でも、読めない名前の絵を消さない', wide.character.loose.length === 0 && wide.replaced === 1 && wide.added === 2, `${wide.replaced}+${wide.added}・未割り当て ${wide.character.loose.length}`);
  const named = buildCharacter(page([...inks(stackOnWhite(page(base())), 5), ...base()]), FRONT, GUESS).character;
  check('名前で読めた絵が在れば、今までどおり（読めない絵も見える所に出す）', named.loose.length === 0 && named.slots.head?.active >= 0, loose(named));
}

console.log('--- 番号・コピー・替え絵の名前 ---');
{
  const ink = (w: number, h: number): Art => round(J.mouth.x, J.mouth.y, w, h, RED), mouth = (list: [string, boolean][]) => buildCharacter(page([...list.map(([n, hidden], i) => raw(n, ink(10 + i, 4 + i), { hidden })), ...base(['mouth'])]), FRONT, GUESS).character;
  const say = mouth([['口_あ', false], ['口-い', true], ['口 う', true], ['口（え）', true], ['mouth_o', true], ['口閉じ', true]]);
  check('「口_あ」「口-い」「口閉じ」は「口/あ」と同じ替え絵（隠してある物も）', variants(say, 'mouth') === 'あ,い,う,え,o,閉じ' && mouthShapes(say).join() === 'a,i,u,e,o,n' && loose(say) === '', `${variants(say, 'mouth')}・${mouthShapes(say)}・未割り当て ${loose(say) || 'なし'}`);
  const shut = draw(...stroke([[J.eyeL.x - 14, J.eyeL.y], [J.eyeL.x + 14, J.eyeL.y]], 3, [40, 20, 30])), wink = buildCharacter(page([raw('左目 閉じ', shut, { hidden: true }), ...base()]), FRONT, GUESS).character;
  check('「左目 閉じ」は、左目の替え絵（まばたきに使える）', variants(wink, 'eyeL') === '閉じ,目（左）' && wink.slots.eyeL.active === 1 && wink.loose.length === 0, variants(wink, 'eyeL'));

  // 同じ名前（番号を外して同じ物も）が 2 枚とも見えている
  const bang = round(J.head.x - 40, J.hairFront.y + 30, 14, 40, GREEN), pair = (list: RigSourceLayer[], skip: string[] = []) => { const s = page([...list, ...base(skip)]), r = buildCharacter(s, FRONT, GUESS); return { c: r.character, d: off(r.character, s), notes: r.notes }; };
  const two = pair([raw('前髪 2', bang)]);
  check('「前髪」と「前髪 2」: 番号の無い方が前髪・もう 1 枚は頭に付いたパーツ', two.c.slots.hairFront.variants[0].image === doll.art('hairFront').image && own(two.c) === '前髪 2→hairFront' && two.d === 0 && two.c.loose.length === 0, `${own(two.c)}・差 ${two.d.toFixed(3)}%`);
  const brows = pair([raw('左眉 2', tint(doll.art('browL'), 60))]);
  check('「左眉」と「左眉 2」: 目・まゆ・口は 1 枚に重ねる', variants(brows.c, 'browL') === '基本' && own(brows.c) === '' && brows.c.loose.length === 0 && brows.d <= 0.1, `${variants(brows.c, 'browL')}・${own(brows.c)}・差 ${brows.d.toFixed(3)}%`);
  const clothes = pair([raw('服', round(J.chest.x, J.chest.y, 40, 30, GREEN)), raw('服', round(J.chest.x, J.chest.y + 60, 44, 40, BLUE))], ['body']);
  check('「服」が 2 枚: 1 枚が胴・もう 1 枚は胸の骨のパーツ（どちらも見える）', variants(clothes.c, 'body') === '基本' && own(clothes.c) === '服→chest' && clothes.d === 0 && clothes.c.loose.length === 0, `${own(clothes.c)}・差 ${clothes.d.toFixed(3)}%`);
  const pins = pair([raw('髪飾り', round(J.head.x + 40, J.hairFront.y + 14, 12, 8, RED)), raw('髪飾り', round(J.head.x - 40, J.hairFront.y + 14, 12, 8, BLUE))]);
  check('「髪飾り」が 2 枚: 名前の違う 2 つのパーツ', own(pins.c) === '髪飾り→head 髪飾り 2→head' && pins.d === 0, own(pins.c));
  const lines = pair([raw('左腕_線', doll.art('handL', 'armLowerL', 'armUpperL')), raw('左腕_塗り', tint(doll.art('handL', 'armLowerL', 'armUpperL'), 30))], ['armUpperL', 'armLowerL', 'handL']);
  check('「左腕_線」と「左腕_塗り」は、1 枚の左腕', variants(lines.c, 'armUpperL') === '基本' && own(lines.c) === '' && lines.d === 0, `${variants(lines.c, 'armUpperL')}・${own(lines.c)}`);
}

console.log('--- 着る物と体・別の物の名前の一部 ---');
{
  const put = (list: RigSourceLayer[], skip: string[] = []) => { const s = page([...list, ...base(skip)]), r = buildCharacter(s, FRONT, GUESS); return { c: r.character, d: off(r.character, s), notes: r.notes }; };
  const shoes = tint(doll.art('footL', 'footR'), 40), over = put([raw('ブーツ', shoes)]), alone = put([raw('ブーツ', shoes)], ['footL', 'footR']);
  check('「ブーツ」（両足で 1 枚）: 足先の絵が在れば、左右の足に付いたパーツ・無ければ足先', own(over.c) === 'ブーツ（左）→footL ブーツ（右）→footR' && over.d <= 0.01 && own(alone.c) === '' && !!alone.c.slots.footL && !!alone.c.slots.footR && alone.d <= 0.01, `${own(over.c)}・差 ${over.d.toFixed(3)}% ／ ${alone.d.toFixed(3)}%`);
  const wear = put([raw('服', tint(doll.art('body'), 40)), raw('左手袋', tint(doll.art('handL'), 40)), raw('左靴下', tint(doll.art('legLowerL'), 40))]);
  check('体の絵が在る時の「服」「手袋」「靴下」は、その骨に付いたパーツ（体の絵は動かない）', own(wear.c) === '服→chest 左手袋→handL 左靴下→legLowerL' && ['body', 'handL', 'legLowerL'].every((s) => wear.c.slots[s].variants[0].image === doll.art(s).image) && wear.d === 0, own(wear.c));
  // 「左足」「左手」は、脚・腕 1 枚とも足先・手先とも読める。相手の絵を見て決める
  const LEGS = ['legUpperL', 'legLowerL', 'footL'], legs = (...list: [string, ...string[]][]) => put(list.map(([n, ...ids]) => raw(n, doll.art(...ids))), LEGS), at = (c: RigCharacter): string => LEGS.concat('armUpperL', 'handL').filter((id) => c.slots[id]).map((id) => `${id}=${LEGS.concat('armUpperL', 'handL').filter((v) => sameArt(shown(c, id)!, doll.art(v))).join() || '重ねた絵'}`).join(' ');
  const shoe = legs(['左靴', 'footL'], ['左足', 'legLowerL', 'legUpperL']), toe = legs(['左足先', 'footL'], ['左足', 'footL', 'legLowerL', 'legUpperL']), three = legs(['左足', 'footL'], ['左すね', 'legLowerL'], ['左もも', 'legUpperL']);
  check('「左足」と「左靴」（「左足先」）: 左足は脚・靴は足先（脚の絵が、足先の骨に付かない）', [shoe, toe].every(({ c, d }) => c.slots.footL.variants[0].image === doll.art('footL').image && !!c.slots.legUpperL && own(c) === '' && d === 0) && at(three.c) === 'legUpperL=legUpperL legLowerL=legLowerL footL=footL armUpperL=armUpperL handL=handL', `${Object.keys(shoe.c.slots).filter((id) => LEGS.includes(id))} ${own(shoe.c)} ｜ ${Object.keys(toe.c.slots).filter((id) => LEGS.includes(id))} ${own(toe.c)} ｜ ${at(three.c)}`);
  const ink = legs(['左足_線', ...LEGS]), pairs = put([raw('左足_線', doll.art(...LEGS)), raw('左足_塗り', tint(doll.art(...LEGS), 30))], LEGS), copy = put([raw('左足 2', tint(doll.art(...LEGS), 30)), raw('左足', doll.art(...LEGS))], LEGS);
  check('「左足_線」と「左足_塗り」は 1 枚の脚・「左足」と「左足 2」は同じ脚の骨（線と塗りが、ももと足先に分かれない）', !!ink.c.slots.legUpperL && !!pairs.c.slots.legUpperL && !pairs.c.slots.footL && own(pairs.c) === '' && pairs.d === 0 && !copy.c.slots.footL && own(copy.c) === '左足 2→legUpperL' && copy.d === 0, `${Object.keys(pairs.c.slots).filter((id) => LEGS.includes(id))} ${own(pairs.c)} ｜ ${Object.keys(copy.c.slots).filter((id) => LEGS.includes(id))} ${own(copy.c)}`);
  const both = ['legLowerL', 'legUpperL'] as const, over2 = legs(['左足', ...both], ['左足 2', 'footL']), under = legs(['左足', 'footL'], ['左足', ...both]), split = ({ c, d }: ReturnType<typeof legs>): boolean => sameArt(shown(c, 'legUpperL'), doll.art(...both)) && sameArt(shown(c, 'footL'), doll.art('footL')) && own(c) === '' && d === 0;
  check('「左足」が 2 枚で、脚と足先に分けて描いた物: 大きい方が脚・先の方が足先（どちらが手前でも）', split(over2) && split(under), `${Object.keys(over2.c.slots).filter((id) => LEGS.includes(id))} ${own(over2.c)} ｜ ${Object.keys(under.c.slots).filter((id) => LEGS.includes(id))} ${own(under.c)}`);
  // 読める言葉が名前の一部に入っている、別の物
  const spot = (name: string, x: number, y: number, rx = 12, ry = 8): string => { const r = put([raw(name, round(x, y, rx, ry, RED))]); return `${name}=${r.c.loose.length > 0 ? '未割り当て' : own(r.c).replace(/^.*→/, '@') || Object.keys(r.c.slots).filter((id) => !doll.ids.includes(id)).join()}`; };
  const got = [spot('服の影', J.chest.x, J.chest.y, 40, 60), spot('胸当て', J.chest.x, J.chest.y), spot('口ひげ', J.mouth.x, J.mouth.y - 8), spot('目隠し', J.head.x, J.eyeL.y, 60, 10), spot('耳飾り', HEAD.x, J.mouth.y), spot('首飾り', J.neck.x, J.neck.y + 10), spot('前髪の影', J.head.x, J.eyeL.y - 14, 50, 6), spot('靴ひも', J.footL.x, J.footL.y)];
  check('「服の影」「胸当て」「口ひげ」「目隠し」などを、服・胸・口・目と取り違えない', got.join(' ') === '服の影=@chest 胸当て=@chest 口ひげ=@head 目隠し=@head 耳飾り=@head 首飾り=bodyAcc 前髪の影=@head 靴ひも=@footL', got.join(' '));
  const clip = read([lay('服', box(Math.round(J.armUpperL.x) - 60, Math.round(J.armUpperL.y), 120, 60, GREEN), { clipping: true }), lay('左腕', doll.art('handL', 'armLowerL', 'armUpperL')), lay('胴体', doll.art('body'))]), arm = buildCharacter(clip, FRONT, GUESS).character;
  check('腕にクリッピングした「服」は、腕の絵の一部（胴にしない）', clip.layers.length === 2 && !!arm.slots.armUpperL && own(arm) === '' && off(arm, clip) === 0, `${clip.layers.map((l) => l.name)}・${own(arm)}`);
}

console.log('--- 名前を読めない絵の知らせ ---');
{
  const spots = [[J.head.x + 44, J.head.y - 100], [J.chest.x, J.chest.y], [J.handL.x, J.handL.y], [J.legLowerR.x, J.legLowerR.y], [J.hip.x, J.hip.y]], odd = (names: string[]) => { const s = page([...names.map((n, i) => raw(n, round(spots[i][0], spots[i][1], 9, 7, RED))), ...base()]), r = buildCharacter(s, FRONT, GUESS); return { c: r.character, d: off(r.character, s), notes: r.notes }; };
  const three = odd(['なぞの飾り', 'もよう', 'うで装備']), five = odd(['なぞの飾り', 'もよう', 'うで装備', 'XX', '光る玉']);
  check('読めない名前の絵は、重なりのいちばん大きい骨のパーツ（名前はそのまま・見た目も PSD のまま）', own(three.c) === 'なぞの飾り→head もよう→chest うで装備→armLowerL' && three.d === 0 && three.c.loose.length === 0, own(three.c));
  check('知らせに名前を 3 つまで書く', has(three.notes, '名前を読めないレイヤー 3 枚（なぞの飾り・もよう・うで装備）は、近い骨に付けた自分のパーツにしました') && has(five.notes, '名前を読めないレイヤー 5 枚（なぞの飾り・もよう・うで装備・ほか 2 枚）は、近い骨に付けた自分のパーツにしました'), five.notes.join(' / '));
  // 何の影か書いていない「影」や「ハイライト」: グループの中で 1 枚に重ねる決まり（§6.1）に当たらない物も、消さない
  const roles = page([raw('ハイライト', round(J.head.x + 44, J.head.y - 100, 9, 7, RED)), raw('線画', round(J.handL.x, J.handL.y, 9, 7, RED)), raw('shadow 2', round(J.chest.x, J.chest.y, 9, 7, RED)), ...base(), raw('影', round(J.hip.x, J.footL.y + 14, 120, 12, BLUE))]), role = buildCharacter(roles, FRONT, GUESS).character;
  const reopened = buildCharacter(sourceFromPsd(buildRigPsd(role, FRONT, {}), '子'), FRONT, GUESS).character;
  check('グループに入っていない「影」「ハイライト」「線画」も見えたまま（書き出して開き直しても同じ名前）', role.customSlots.map((s) => s.name).sort().join() === 'shadow 2,ハイライト,影,線画' && role.loose.length === 0 && off(role, roles) === 0 && sorted(own(reopened)) === sorted(own(role)), `${own(role)}・未割り当て ${loose(role) || 'なし'}・差 ${off(role, roles).toFixed(3)}% ⇒ ${own(reopened)}`);
  const shape = buildCharacter(page([raw('tops_new', doll.art('body')), ...base(['body'])]), FRONT, GUESS);
  check('形のよく似た「tops_new」は胴に入れて、別に知らせる', shape.character.slots.body?.variants[0].image === doll.art('body').image && has(shape.notes, '名前を読めないレイヤー 1 枚（tops_new）を、形と場所から当てました'), shape.notes.join(' / '));
}

console.log('--- 出さない物 ---');
{
  const spot = (i: number): Art => box(20 + (i % 3) * 200, 60 + Math.floor(i / 3) * 120, 60, 60, RED), clean = page(base()), look = stackOnWhite(clean);
  const skip = ['ガイド 線', 'guide', 'メモ書き', 'memo 1', '#下書き', '＃仮'], s = page([...skip.map((n, i) => raw(n, spot(i))), raw('服', spot(6), { path: ['ガイド'] }), ...base()]), r = buildCharacter(s, FRONT, GUESS);
  check('ガイド・guide・メモ・memo・# 始まりは、見えていても出さない（グループの中の「服」も）', diffRate(restOnWhite(r.character, FRONT), look) === 0 && r.character.loose.length === 0 && has(r.notes, `${skip.length + 1} 枚を読み飛ばしました`), r.notes.join(' / '));
  const paper = read([...doll.ids.map((id) => lay(doll.label(id), doll.art(id))), lay('背景', box(0, 0, FRONT.width, FRONT.height, [240, 240, 220]))]), p = buildCharacter(paper, FRONT, GUESS);
  check('背景の紙は出さない', diffRate(restOnWhite(p.character, FRONT), look) === 0 && has(p.notes, '背景を外しました'));
  const shades = ['うで装備', '服', '左ブーツ', '前髪 2', '左目のコピー', '髪飾り', 'くち', 'レイヤー 9', '靴下 2'], h = buildCharacter(page([...shades.map((n, i) => raw(n, spot(i), { hidden: true })), ...base()]), FRONT, GUESS);
  check('見えていない絵は、名前を読めても出さず、未割り当てに残す', diffRate(restOnWhite(h.character, FRONT), look) === 0 && loose(h.character) === shades.join(), `未割り当て ${loose(h.character)}`);
}

console.log('--- 書き出しと差し替え ---');
{
  const names: Record<string, string> = { hairFront: '前髪 2', body: '服', hips: 'ズボン', head: '顔', mouth: '口_あ', handL: '左手袋', footL: '左ブーツ', footR: '右ブーツ', legLowerL: '左靴下', legLowerR: '右靴下', browL: '左まゆ', browR: '右まゆ' };
  const deco = [raw('髪飾り', round(J.head.x + 40, J.hairFront.y + 14, 12, 8, RED)), raw('なぞの飾り', round(J.chest.x, J.chest.y, 9, 9, BLUE)), raw('左腕輪', round(J.handL.x, J.handL.y - 26, 16, 8, GREEN))];
  const s = page([...deco, ...doll.ids.map((id) => raw(names[id] ?? doll.label(id), doll.art(id)))]), c = buildCharacter(s, FRONT, GUESS).character, keys = (k: RigCharacter): string => Object.keys(k.slots).map((id) => k.customSlots.find((v) => v.id === id)?.name ?? id).sort().join();
  const again = buildCharacter(sourceFromPsd(buildRigPsd(c, FRONT, {}), '子'), FRONT, GUESS).character;
  check('書き出した PSD を開き直しても、入る所・パーツ・見た目が同じ', keys(again) === keys(c) && sorted(own(again)) === sorted(own(c)) && diffRate(restOnWhite(again, FRONT), restOnWhite(c, FRONT)) === 0, `${own(c)} ⇒ ${own(again)}`);
  // 脚の見えないスカートと靴・袖が服に入っていて手だけの絵。書き出した PSD のグループの名前は「足（左）」「手（左）」で、脚・腕 1 枚の名前でもある
  for (const t of [FRONT, SIDE, QUARTER]) {
    const d = dollOf(t), tips: Record<string, string> = { footL: '左靴', footR: '右靴', handL: '左手袋', handR: '右手袋' }, few = d.ids.filter((id) => tips[id] || !/^(arm|leg)/.test(id));
    const k = buildCharacter(page(few.map((id) => raw(tips[id] ?? d.label(id), d.art(id))), t), t, GUESS).character, back = buildCharacter(sourceFromPsd(buildRigPsd(k, t, {}), '子'), t, GUESS).character;
    check(`足先と手だけのキャラクターを書き出して開き直しても、足先と手のまま（${t.name}）`, keys(back) === keys(k) && Object.keys(tips).every((id) => sameArt(shown(back, id), d.art(id))) && back.loose.length === 0, `${keys(k)} ⇒ ${keys(back)}`);
  }
  const human = buildCharacter(read([group('足（左）', [lay('レイヤー 3', doll.art('footL', 'legLowerL', 'legUpperL'))]), group('口', [lay('基本', doll.art('mouth'))]), ...doll.ids.filter((id) => !/^(leg|foot).*L$|^mouth$/.test(id)).map((id) => lay(doll.label(id), doll.art(id)))]), FRONT, GUESS).character;
  check('人が描いた PSD の「足（左）」のグループは、今までどおり脚 1 枚', !!human.slots.legUpperL && !human.slots.footL, Object.keys(human.slots).join());
  const next = (l: RigSourceLayer): RigSourceLayer => ({ ...l, image: { ...l.image, data: l.image.data.map((v, i) => (i % 4 === 0 ? 255 - v : v)) } }), swap = replaceArt(c, FRONT, { ...s, layers: s.layers.map(next) }), want = stackOnWhite({ ...s, layers: s.layers.map(next) });
  check('描き直した PSD で差し替えると、どの絵も自分の描き直しに入れ替わる（増えない）', swap.replaced === s.layers.length && swap.added === 0 && keys(swap.character) === keys(c) && diffRate(restOnWhite(swap.character, FRONT), want) <= 0.1, `${swap.replaced}/${s.layers.length}・足した ${swap.added}`);
  // 読めない名前の絵が、自分のパーツの数（22）より多い PSD。取り込みが何枚かずつ 1 つのパーツに重ねるので、差し替えでも同じ重ね方をする（パーツの名前は、重ねた中の 1 枚の名前）
  const spots = doll.ids.map((id) => doll.art(id)), dot = (i: number): Art => { const a = spots[(i * 5) % spots.length], w = 10 + (i % 5) * 2, h = 8 + (i % 4) * 3; return box(Math.floor(a.x + ((i * 7) % 11) / 11 * Math.max(1, a.image.width - w)), Math.floor(a.y + ((i * 3) % 13) / 13 * Math.max(1, a.image.height - h)), w, h, [(i * 37) % 200, (i * 91) % 200, (i * 53) % 200]); };
  const cloak = raw('羽衣', round(J.chest.x, J.chest.y + 40, 360, 500, GREEN)), stack = (list: RigSourceLayer[]): RigSource => page([...list, ...base(), cloak]);
  for (const [kind, name] of [['1 枚ずつ別の名前', (i: number) => `${['ぬいめ', 'ひだの線', 'もよう', 'detail'][i % 4]} ${i}`], ['名前の無い絵・リボン・同じ名前もまざる', (i: number) => [`ぬいめ ${i}`, `レイヤー ${i}`, `リボン ${i}`, 'もよう', `detail ${i}`][i % 5]]] as const) {
    const bits = Array.from({ length: 40 }, (_, i) => raw(name(i), dot(i))), full = stack(bits), k = buildCharacter(full, FRONT, GUESS).character, plus = (over: Partial<RigSourceLayer> = {}): RigSourceLayer => raw(over.hidden ? '替え絵' : 'あとから足した飾り', round(J.chest.x, J.chest.y, 24, 24, over.hidden ? BLUE : RED), over), glasses = { path: ['眼鏡'] };
    const cases: [string, RigSourceLayer[]][] = [['塗り直し', full.layers.map(next)], ['1 枚足す', stack([...bits.slice(0, 20), plus(), ...bits.slice(20)]).layers], ['隠した替え絵の在る「眼鏡」を足す', stack([...bits.slice(0, 20), plus(glasses), plus({ ...glasses, hidden: true }), ...bits.slice(20)]).layers], ['1 枚消す', stack([...bits.slice(0, 20), ...bits.slice(21)]).layers]];
    const bad = cases.flatMap(([what, layers]) => { const q = page(layers), z = replaceArt(k, FRONT, q), d = off(z.character, q), aside = z.character.loose.length; return d <= 0.1 && aside <= layers.filter((l) => l.hidden).length && z.replaced + z.added + aside === layers.length ? [] : [`${what}: 差 ${d.toFixed(2)}%・未割り当て ${aside}・替えた ${z.replaced} + 足した ${z.added} / ${layers.length}`]; });
    check(`読めない名前の絵が 41 枚の PSD: どれも失くさず、体の後ろの大きな絵が前へ出ない（${kind}）`, k.customSlots.length === 22 && k.loose.length === 0 && off(k, full) <= 0.1, `パーツ ${k.customSlots.length}・未割り当て ${k.loose.length}・差 ${off(k, full).toFixed(2)}%`);
    check(`その PSD を描き直して差し替えても、1 枚も消えない（${kind}）`, bad.length === 0, bad.join(' ｜ '));
  }
}

console.log('--- 形から当てない取り込み（guess 無し）---');
{
  const plain = (list: RigSourceLayer[], skip: string[] = []) => buildCharacter(page([...list, ...base(skip)]), FRONT, PLAIN).character, at = (i: number): Art => box(20 + (i % 3) * 200, 60 + Math.floor(i / 3) * 120, 60, 60, RED);
  const odd = ['前髪 2', '左目2', '前髪のコピー', '口_あ', '左腕_線', 'うで装備', 'tops_new', '服の影', 'LeftEye', 'front-thigh', 'レイヤー 3'], o = plain(odd.map((n, i) => raw(n, at(i))));
  check('番号・コピー・読めない名前・「口_あ」は、今までどおり未割り当て', loose(o) === odd.join() && own(o) === '', loose(o));
  const added = plain([raw('髪飾り', at(0)), raw('左まゆ', doll.art('browL')), raw('左ブーツ', doll.art('footL')), raw('服', at(1)), raw('まつげ', at(2), { hidden: true }), raw('髪留め', at(3), { hidden: true }), raw('上着', at(4), { hidden: true }), raw('みぎまゆ', at(5)), raw('マエガミ', at(3), { hidden: true })], ['browL', 'footL']);
  check('辞書に足した言葉は読む（見えている絵だけ。隠してある絵は未割り当てのまま）', own(added) === '髪飾り→head 服→chest' && !!added.slots.browL && !!added.slots.footL && loose(added) === 'まつげ,髪留め,上着,みぎまゆ,マエガミ', `${own(added)}・未割り当て ${loose(added)}`);
}
{
  // 前から読めた名前と、今も読めない名前だけで作った PSD 240 組の結果を、直す前のコード（コミット 7cf622f の src/rig）で出した値と比べる。
  // 読む言葉を辞書から外す・当てない取り込みの決まりを変えるなど、わざと変えた時だけ、なぜ変わるのが正しいかを書いて直す。
  const KNOWN = ['前髪', '後ろ髪', '左横髪', '頭', '顔', '左目', '右目', '目', '左眉', '眉', '口', '口/あ', '鼻', '耳', '首', '胴体', '体', '腰', 'スカート', '左上腕', '右前腕', '左腕', '左手', '手', '右太もも', '左すね', '右足', '足', '靴', '脚', 'しっぽ', '武器', '帽子', '髪', '肩', 'ズボン', '額当て', '眼鏡', 'リボン', 'マフラー', 'ネクタイ', 'ベルト', '刀', '白目', '左の瞳', 'まつ毛', 'eye_L', 'hair_front', 'torso', 'hand R', 'thigh_l'];
  const ODD = ['レイヤー 1', 'レイヤー 2 のコピー', '選択部分から', '', '前髪 2', '左目2', '左目のコピー', 'brow_L copy 3', '口_あ', '口 閉じ', '左腕_線', 'うで装備', 'tops_new', '服の影', '謎の飾り', 'LeftEye', 'front-upper-arm', '笑顔', '基本', '影', '線画', '背景', '#x', 'ガイド'];
  let seed = 20261224;
  const rnd = (): number => { seed = (seed + 0x6d2b79f5) | 0; let k = Math.imul(seed ^ (seed >>> 15), 1 | seed); k = (k + Math.imul(k ^ (k >>> 7), 61 | k)) ^ k; return ((k ^ (k >>> 14)) >>> 0) / 4294967296; }, int = (n: number): number => Math.floor(rnd() * n), pick = <X>(l: readonly X[]): X => l[int(l.length)];
  const sum = createHash('sha256'), facts = (v: unknown): string => JSON.stringify(v, (_k, x) => (x?.data instanceof Uint8ClampedArray ? `${x.width}x${x.height}:${createHash('sha1').update(x.data).digest('hex').slice(0, 8)}` : x));
  let read = 0;
  for (let n = 0; n < 240; n++) {
    const t = pick([FRONT, SIDE, QUARTER, template('quad-sd')]), list = Array.from({ length: 4 + int(14) }, () => {
      const path = rnd() < 0.3 ? [rnd() < 0.7 ? pick(KNOWN) : pick(ODD)] : [], w = 20 + int(80), h = 20 + int(80);
      return raw(rnd() < 0.55 ? pick(KNOWN) : pick(ODD), box(int(t.width - w), int(t.height - h), w, h, [int(255), int(255), int(255)]), { path, hidden: rnd() < 0.2 });
    }).sort((a, b) => a.path.join().localeCompare(b.path.join(), 'ja') || 0);
    const s = source(t.width, t.height, list), r = buildCharacter(s, t, { ...PLAIN, splitLimbs: rnd() < 0.3 }), more = addVariants(r.character, t, { ...s, layers: s.layers.slice(0, 5) }, '夏服');
    read += Object.keys(r.character.slots).length;
    sum.update(facts([r.character, r.notes, more.character, more.added, more.notes]));
  }
  const now = sum.digest('hex').slice(0, 16);
  check('前から読めた名前と読めない名前の PSD 240 組: 直す前と 1 つも変わらない', now === 'b4566c019e7a145a' && read > 1000, `${now}・絵の入った所 ${read}`);
  check('意味の無い名前の見分けは、読めない名前と混ざらない', ODD.filter(isPlainName).join('|') === 'レイヤー 1|レイヤー 2 のコピー|選択部分から|');
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
