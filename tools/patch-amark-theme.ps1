# 兼容入口：Amark 样式已改由 daemon 运行时注入，不再修改插件文件。
#
# 旧版本曾把滚动条 / Markdown 规则写进 ui/app.html。Amark 升级会覆盖这些内容，
# 本脚本现在只负责清理可能残留的旧注入块；调色板由 skin/amark.css 在运行时接管。
param(
  [string]$AmarkRoot = "$env:USERPROFILE\.gemini\config\plugins\amark"
)

$ErrorActionPreference = 'Stop'
$appHtml = Join-Path $AmarkRoot 'ui\app.html'
if (-not (Test-Path -LiteralPath $appHtml)) {
  throw "找不到 Amark 界面文件：$appHtml"
}

$text = [IO.File]::ReadAllText($appHtml)
$pattern = '(?s)\s*<style id="ag-skin-scrollbars">.*?</style>(\s*<style id="ag-skin-markdown">.*?</style>)?'
$match = [regex]::Match($text, $pattern)

if (-not $match.Success) {
  Write-Output '未发现旧版 Amark 文件注入；样式由 daemon 运行时提供，无需修改 ui/app.html'
  return
}

$backup = "$appHtml.bak-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
Copy-Item -LiteralPath $appHtml -Destination $backup -Force
$text = $text.Remove($match.Index, $match.Length)
[IO.File]::WriteAllText($appHtml, $text, (New-Object System.Text.UTF8Encoding($false)))

Write-Output "已清理 Amark 旧版注入块：$appHtml"
Write-Output "备份：$backup"
Write-Output '重新打开 Amark 面板后，由 daemon 注入 skin/amark.css'
