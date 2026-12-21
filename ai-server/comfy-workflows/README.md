# ComfyUI のワークフローの置き場

ここに置いた `<id>.json` だけを、アセメが利用者の ComfyUI（`comfy_url`・既定 `http://127.0.0.1:8188`）へ流します。
`<id>` は英小文字・数字・`-`・`_` だけ（例: `tooncrafter-inbetween.json`）。

## 作り方

1. ComfyUI でワークフローを組み、「API 形式で保存（Save (API Format)）」で書き出す（画面用の形は読めません）。
2. 差し替えたい入力の値を、次の文字列にちょうど書き換える。
   - `"{{image}}"` … 1 枚目の絵（LoadImage の image）
   - `"{{image2}}"` … 2 枚目の絵（中割りの後ろのキーなど）
   - `"{{prompt}}"` / `"{{negative}}"` … 文
   - `"{{seed}}"` … 種（数になる）
3. 出力は「画像を保存（SaveImage）」で出す。出てきた画像を全部、順に受け取ります（動画のノードの出力は読みません）。
4. 先頭に説明を付けられます（ComfyUI へは送りません）。

```json
{
  "_assetmaker": { "name": "ToonCrafter 中割り", "note": "キー 2 枚の間を 16 コマで", "includes_ends": true },
  "1": { "class_type": "LoadImage", "inputs": { "image": "{{image}}" } }
}
```

`includes_ends` は、出力の最初と最後が入れたキーそのものか（既定 true）。アセメが前後のコマをつなぐときに使います。

このフォルダの `*.json` は git に入れません（利用者ごとに違うため）。詳しくは docs/assetmaker/more-contract.md §4。
