# 把 Amark（Antigravity 右侧 Markdown 面板）的暗色配色改成幽林深色的绿色底，
# 并把它的滚动条换成细圆条 + 透明槽（与对话列表一致）。
#
# Amark 的面板跑在跨域 iframe 里，user/custom.css 命中不到它的内部，只能改插件自带的
# ui/app.html。Amark 自带更新器会整体覆盖 ui/app.html，插件升级后重跑本脚本即可。
param(
  [string]$AmarkRoot = "$env:USERPROFILE\.gemini\config\plugins\amark"
)

$ErrorActionPreference = 'Stop'
$appHtml = Join-Path $AmarkRoot 'ui\app.html'
if (-not (Test-Path -LiteralPath $appHtml)) {
  throw "找不到 Amark 界面文件：$appHtml"
}

# 暗色调色板内的替换关系：底 = 工作区 #082614，其余按同一色阶抬升，避免灰面压在绿底上
$map = [ordered]@{
  '--bg-primary: #181b18'       = '--bg-primary: #082614'
  '--bg-secondary: #202420'     = '--bg-secondary: #0e2f1c'
  '--bg-tertiary: #2b382d'      = '--bg-tertiary: #173d28'
  '--border-primary: #2d342e'   = '--border-primary: #1f4a33'
  '--border-secondary: #242a25' = '--border-secondary: #143523'
}

$text = [IO.File]::ReadAllText($appHtml)
$blockMatch = [regex]::Match($text, '\[data-theme=dark\],\.dark\{[^}]*\}')
if (-not $blockMatch.Success) {
  throw '未找到 Amark 暗色调色板块（[data-theme=dark],.dark{...}），插件结构可能已变更'
}

$block = $blockMatch.Value

$patched = $block
if (-not $block.Contains('--bg-primary: #082614')) {
  $missing = @()
  foreach ($pair in $map.GetEnumerator()) {
    if (-not $patched.Contains($pair.Key)) { $missing += $pair.Key; continue }
    $patched = $patched.Replace($pair.Key, $pair.Value)
  }
  if ($missing.Count -gt 0) {
    throw "暗色调色板与预期不一致，缺少：$($missing -join '; ')"
  }
  $text = $text.Replace($block, $patched)
  $paletteChanged = $true
}

# 滚动条：8px 圆条 + 透明槽；分割线：压掉浏览器默认的灰色 inset 线，改用皮肤边框色。
# 每次整体替换注入块，保证脚本可重复执行且能更新旧版本样式。
$injectedStyle = @'
<style id="ag-skin-scrollbars">::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}::-webkit-scrollbar-thumb{background:rgba(20,22,20,.22);border:0;border-radius:999px}::-webkit-scrollbar-thumb:hover{background:rgba(20,22,20,.36)}.dark ::-webkit-scrollbar-thumb,[data-theme=dark] ::-webkit-scrollbar-thumb{background:rgba(234,239,234,.16)}.dark ::-webkit-scrollbar-thumb:hover,[data-theme=dark] ::-webkit-scrollbar-thumb:hover{background:rgba(234,239,234,.3)}</style>
<style id="ag-skin-markdown">hr{border:0 !important;border-top:1px solid var(--border-primary) !important;background:transparent !important;height:0 !important;margin:1.5em 0 !important}</style>
'@

$stylePattern = '(?s)<style id="ag-skin-scrollbars">.*?</style>(\s*<style id="ag-skin-markdown">.*?</style>)?'
$styleMatch = [regex]::Match($text, $stylePattern)
if ($styleMatch.Success) {
  if ($styleMatch.Value -ne $injectedStyle) {
    $text = $text.Remove($styleMatch.Index, $styleMatch.Length).Insert($styleMatch.Index, $injectedStyle)
    $styleChanged = $true
  }
} else {
  $headEnd = $text.IndexOf('</head>')
  if ($headEnd -lt 0) { throw '未找到 </head>，无法注入 Amark 样式' }
  $text = $text.Insert($headEnd, $injectedStyle)
  $styleChanged = $true
}

if (-not $paletteChanged -and -not $styleChanged) {
  Write-Output 'Amark 暗色调色板与滚动条已是皮肤样式，未做修改'
  return
}

$backup = "$appHtml.bak-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
Copy-Item -LiteralPath $appHtml -Destination $backup -Force
[IO.File]::WriteAllText($appHtml, $text, (New-Object System.Text.UTF8Encoding($false)))

Write-Output "已改写 Amark 界面文件：$appHtml"
Write-Output "备份：$backup"
Write-Output 'Amark 面板需重新打开（或重启 Antigravity）才会加载新样式'
