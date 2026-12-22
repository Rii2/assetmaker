# 1 枚絵の自動パーツ分け（See-through）を、この PC に入れる。使う人が自分で動かす（アセットメーカーは勝手に入れない）。
#
#   powershell -ExecutionPolicy Bypass -File ai-server\tools\setup-see-through.ps1
#   置き場を変える: -Dir E:\see-through -Models E:\models\see-through
#
# 何度動かしてもよい（入っている物は飛ばし、途中で止まったダウンロードは続きから）。
# 消すときは、下の 2 つのフォルダを消すだけ。ほかの Python やアセットメーカーの AI サーバには触らない。
param(
  [string]$Dir = 'D:\AI\tools\see-through',
  [string]$Models = 'D:\AI\models\see-through',
  [switch]$Yes
)
$ErrorActionPreference = 'Stop'
$Commit = 'fc4440db7c076518e313f378e28b1504e9886a95'
$Repo = 'https://github.com/shitagaki-lab/see-through.git'
$ModelIds = @('24yearsold/seethroughv0.0.2_layerdiff3d_nf4', '24yearsold/seethroughv0.0.1_marigold_nf4')
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Stop-With([string]$msg) { Write-Host ''; Write-Host "止めました: $msg" -ForegroundColor Yellow; exit 1 }
function Invoke-Step([string]$title, [scriptblock]$body) {
  Write-Host ''; Write-Host "== $title" -ForegroundColor Cyan
  & $body
  if ($LASTEXITCODE -ne 0) { Stop-With "「$title」でうまくいきませんでした（終了コード $LASTEXITCODE）。上の文を見てください。もう一度動かすと続きから始まります" }
}

foreach ($tool in 'git', 'uv', 'nvidia-smi') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Stop-With "$tool が見つかりません" }
}
$gpu = (& nvidia-smi --query-gpu=name,memory.total --format=csv,noheader | Select-Object -First 1)
$root = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Models))
$free = [math]::Round((New-Object System.IO.DriveInfo($root)).AvailableFreeSpace / 1GB)

Write-Host 'See-through（1 枚の絵をパーツに分ける AI）を入れます'
Write-Host "  本体   : $Dir"
Write-Host "  モデル : $Models"
Write-Host "  GPU    : $gpu"
Write-Host "  ダウンロードは合わせて 20GB ほど（本体の部品 約 5GB・モデル 約 14GB）。$root の空きは ${free}GB です"
Write-Host ''
Write-Host '  本体は Apache-2.0、モデルは OpenRAIL++ の条件で公開されています。'
Write-Host '  モデルの条件（してはいけない使い方の一覧つき）は、次のページで読めます:'
foreach ($m in $ModelIds) { Write-Host "    https://huggingface.co/$m" }
if ($free -lt 35) { Stop-With "$root の空きが足りません（35GB 以上あけてください）" }
if (-not $Yes) {
  $a = Read-Host '条件を読んで、入れてよければ yes と打ってください'
  if ($a -ne 'yes') { Stop-With '入れませんでした' }
}

if (-not (Test-Path (Join-Path $Dir '.git'))) {
  if ((Test-Path $Dir) -and (Get-ChildItem $Dir -Force | Select-Object -First 1)) { Stop-With "$Dir に別の物が入っています。-Dir で違う場所を選んでください" }
  Invoke-Step '本体を取る' { git clone --filter=blob:none --no-checkout $Repo $Dir }
}
Invoke-Step '確かめた版にそろえる' { git -C $Dir fetch --quiet origin $Commit; git -C $Dir checkout --quiet --detach $Commit }

$Py = Join-Path $Dir '.venv\Scripts\python.exe'
if (-not (Test-Path $Py)) { Invoke-Step '専用の Python（3.12）を作る' { uv venv --python 3.12 (Join-Path $Dir '.venv') } }
Invoke-Step 'GPU の計算の部品（PyTorch・CUDA 12.8）を入れる' { uv pip install --python $Py torch==2.8.0 torchvision==0.23.0 --index-url https://download.pytorch.org/whl/cu128 }
Invoke-Step 'ほかの部品を入れる' { uv pip install --python $Py -r (Join-Path $Here 'see-through-requirements.txt') }

$check = @"
import sys
sys.path.insert(0, r'$Dir\common')
import torch
import bitsandbytes
from modules.layerdiffuse.diffusers_kdiffusion_sdxl import KDiffusionStableDiffusionXLPipeline
from modules.marigold import MarigoldDepthPipeline
from utils.inference_utils import further_extr
assert torch.cuda.is_available(), 'PyTorch から GPU が見えません（NVIDIA のドライバーを新しくしてください）'
print('GPU:', torch.cuda.get_device_name(0))
"@
$tmp = Join-Path $env:TEMP 'asmk-see-through-check.py'
[System.IO.File]::WriteAllText($tmp, $check, (New-Object System.Text.UTF8Encoding($false)))
Invoke-Step '部品がそろったか確かめる' { Push-Location $Dir; try { & $Py $tmp } finally { Pop-Location } }

$env:HF_HOME = $Models
$env:HF_HUB_DISABLE_TELEMETRY = '1'
$get = "import sys`nfrom huggingface_hub import snapshot_download`nprint(snapshot_download(sys.argv[1]))"
[System.IO.File]::WriteAllText($tmp, $get, (New-Object System.Text.UTF8Encoding($false)))
foreach ($m in $ModelIds) { Invoke-Step "モデルを取る: $m" { & $Py $tmp $m } }
Remove-Item $tmp -ErrorAction SilentlyContinue

Write-Host ''
Write-Host '入りました。アセットメーカーを起動し直して、「08 パーツ」の「AI で全部分ける」を押してください' -ForegroundColor Green
if ($Dir -ne 'D:\AI\tools\see-through' -or $Models -ne 'D:\AI\models\see-through') {
  Write-Host 'いつもと違う場所に入れたので、ai-server\config.local.toml に次の 2 行を足してください:'
  Write-Host "  seethrough_dir = '$Dir'"
  Write-Host "  seethrough_models = '$Models'"
}
