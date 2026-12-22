# 1 枚の絵の自動パーツ分け（See-through）の契約

絵を 1 枚開いて「AI で全部分ける」を押すと、名前の付いたパーツになり、そのまま「10 アニメ」で動く。
分ける AI は [See-through](https://github.com/shitagaki-lab/see-through)（Apache-2.0）。別のプロセスで動かし、アセメには混ぜない。

## 1. 流れ

```
08 パーツ → POST /api/autosplit → （GPU を空ける）→ See-through → layers.psd・depth.psd → （元に戻す）
  → parts-worker 'autosplit': sourceFromPsd → arrange（§2）→ restore（§3）→ Part.layer（§5）
  → 10 アニメ: RigSource.keepOrder（§4）
```

See-through の PSD を「10 アニメ」で直接開いても §2 は掛かる（解像度は PSD のまま）。

## 2. 名前と組み替え（`src/see-through/names.ts`・`arrange.ts`）

出力は正方形のキャンバス（既定 1280）で、レイヤー名は 23 種。目印の名前が 3 種以上・6 割以上のレイヤーの名前が読めれば See-through の PSD とみなす。

| See-through | アセメ |
|---|---|
| front hair / back hair / headwear | 前髪 / 後ろ髪 / 頭の飾り |
| face / nose / mouth | 顔 / 鼻 / 口 |
| eyewhite + irides + eyelash | 目（左）・目（右）— 重ねて 1 枚ずつ |
| eyebrow | 眉（左）・眉（右） |
| ears | 頭の上側 = 動物の耳（左右）・横 = 耳（左右。両方あれば「人の耳」） |
| neck / neckwear / topwear | 首 / 首飾り / 胴体 |
| handwear | 腕（左）・腕（右）。上の服が無く体をまたぐ 1 枚なら胴体 |
| bottomwear | 裾が広がる = スカート・ズボン = 腰 + 両脚・ほか = 腰 |
| legwear / footwear | 脚（左右） / 靴（左右） |
| tail | しっぽ |
| eyewear / earwear / wings | 眼鏡 / 耳飾り / 羽 — 自由なパーツ（頭・頭・胸の骨） |
| objects | 腕の先に近い = 持ち物（左か右）・ほか = 小物（胸の骨） |

- 左右は **画面で見た左右**。名前の `-l`・`-r` は使わず、絵の位置で決める（本家の後処理は向きが逆）。
- つながった両手・両脚は、いちばん細い列で切る。横向きの素体では左右を付けず、重なりの順で手前と奥にする。
- 散った点（被写体から離れた小さい塊）は捨てる。
- `eye_close`・`mouth_open`・`mouth_close` があれば、閉じ目・開き口の替え絵にする。

## 3. 元の絵の画素に合わせ直す（`restore.ts`）

See-through は縮めて描き直すので、そのままでは線がぼける。

1. 正方形の余白を外し、元の大きさへ拡大する。
2. 元の絵にあるのに、どの層も覆っていない所: 近く（長辺の 1.2%）は隣の層へ。大きな塊は新しい層（足もとで靴の層が無ければ「靴」・ほかは「分けきれなかった所」）。
3. 画素ごとに、**重ね戻すと元の絵になる**ように、見えている分だけアルファと色を直す。隠れている所は AI の絵のまま。

透明な所が無い絵（背景つき）では、輪郭は AI の形のまま、色だけを合わせる。

## 4. 骨への割り当て（`src/rig/assign.ts`・`keep-order.ts`）

- `RigSourceLayer.attach` のある絵は、自由なパーツを作ってその骨に付ける。
- `RigSource.keepOrder`: 重なりの順を、分けた順にする（使うスロットの既定の z を入れ替える。動きの中の前後の切り替えはそのまま効く）。隠れた所は描いてあるので「埋める」は掛けない。

## 5. パーツ（`Part.layer`）

`{ image, x, y, visible }`。`image` は隠れた所も入った絵、`visible` は分けたときに見えていた割合。`mask` は今までどおり「見えている所」で、最初は `visible` と同じ。

- 切り出し（`src/parts/layer-cut.ts`）: 重なりを抜かないときは `image` を使う。マスクを消した分は薄く、足した分は元の絵の画素を入れる。「重なりを抜く」ときは今までどおり。
- 選び直し（`replace`）をしたパーツは `layer` を捨てる。
- 作品ファイル（.amproj）と自動の控えには `layer` も入る（project-contract.md）。読めなければ、見えている所だけのパーツになる。

## 6. AI サーバ

`POST /api/autosplit`（multipart: `image`・`params` = `{"resolution": 768|1024|1280, "steps": 8..50, "free_gpu": true}`）→ 202 job。
結果 = レイヤー分けの PSD（`GET /api/jobs/{id}/result`）。`?part=depth` で同じ並びの奥行き（グレー）の PSD。`X-Assetmaker-Info` = `{engine, device, ms, resolution, parts}`。

- 時間の上限は `autosplit_timeout`（既定 3600 秒）。この仕事だけで、ほかの仕事は `job_timeout` のまま。
- See-through は自分の `.venv` で動く（`seethrough_runner.py` が入れ物）。サーバが居なくなると自分で終わる。モデルを取りに行かない（`HF_HUB_OFFLINE=1`）。
- 始めない・止まったときの code: `engine_missing`（入っていない）・`gpu_busy`（空き不足・Oracle が使用中）・`gpu_memory`・`ram_memory`・`timeout`・`engine_failed`。

## 7. GPU を空けて、元に戻す（`gpu_yield.py`）

空きが `autosplit_need_mb`（既定 9000）より少ないときだけ、GPU に載っている Ollama のモデルと AivisSpeech の声のモデルを下ろす。

- **プログラムは止めない**。相手の API に「GPU から下ろす」を頼むだけ（Ollama: `keep_alive: 0`・AivisSpeech: `/aivm_models/{id}/unload`）。AivisSpeech の土台の部分は GPU に少し残る。
- 下ろす前に覚え書き（`gpu-yield.json`）を書く。成功・失敗・中止・時間切れ・サーバの終了のどれでも載せ直す。Ollama は、残り時間と文脈の長さも元のまま。
- サーバごと落ちたときは、親子を切って起こした見張りが載せ直す。見張りも居なければ次の起動で載せ直す（12 時間より古い・PC を再起動した後なら捨てる）。
- 載せ直すのは、下ろす前に載っていた物だけ。動いていなかった物は始めない。分けている間に呼ばれて載ってきた物は下ろすが、一覧には足さない。
- 下ろしても足りなければ、始めずに載せ直し、空きと必要な量を返す。
- Oracle には何も頼まない（読むだけ）。Oracle が GPU を使っていれば始めない。

`GET /api/autosplit/gpu` = 今の空き・下ろすことになる物・今の様子（`yield.phase`: idle → freeing → paused → restoring → restored / restore_failed）。

## 8. 画面

「08 パーツ」のいちばん上の「AI で全部分ける」。始める前に、止める物と空きを見せる。分けている間は進み具合・止めた物・空きの前後・中止。閉じても続く。
終わったら 1 手で元に戻せるパーツになり、レイヤー分けと奥行きの PSD を保存できる。止めた物が戻るまで様子を出す。分けている間に絵が変わっていたら、パーツには入れず、PSD の保存だけ出す。
