# 把本仓库的皮肤文件装回 Antigravity。codex-theme 升级覆盖 core/ 后跑一次即可恢复。
$ErrorActionPreference = 'Stop'

$root = Join-Path $env:USERPROFILE '.gemini\antigravity\codex-theme'
$dst  = Join-Path $root 'user'
$src  = Join-Path $PSScriptRoot 'theme'

if (-not (Test-Path $dst)) {
    throw "找不到 codex-theme 的 user 目录：$dst`n请先安装 https://github.com/nkjDSLcvanv/antigravity-codex-theme"
}

foreach ($f in 'custom.css', 'custom.js') {
    Copy-Item (Join-Path $src $f) $dst -Force
    Write-Host "已写入 $dst\$f"
}

$installer = Join-Path $root 'install.mjs'
if (Test-Path $installer) {
    Push-Location $root
    try { node --disable-warning=ExperimentalWarning install.mjs install }
    finally { Pop-Location }
} else {
    Write-Host '未找到 install.mjs，重启 Antigravity 即可生效。'
}
