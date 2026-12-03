# 幽林深色 · Antigravity 独立主题插件安装脚本
#
#   pwsh -File install.ps1
#   pwsh -File install.ps1 -PatchShortcuts
#
# 安装目录：%LOCALAPPDATA%\AntigravityForestSkin
# 自启动项：HKCU\Software\Microsoft\Windows\CurrentVersion\Run\AntigravityForestSkin
# 不修改 Antigravity 安装包，不改动 antigravity-codex-theme 的文件。
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'AntigravityForestSkin'),
    [switch]$NoStartup,
    [switch]$PatchShortcuts
)

$ErrorActionPreference = 'Stop'
$AppName = 'AntigravityForestSkin'
$SourceRoot = $PSScriptRoot

if (-not (Test-Path (Join-Path $SourceRoot 'skin\skin.css'))) {
    throw "找不到 skin\skin.css，请在 antigravity-codex-skin 仓库根目录运行本脚本。"
}

function Resolve-StableNode {
    $candidates = @(
        (Join-Path $env:USERPROFILE 'scoop\apps\fnm\current\aliases\default\node.exe'),
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe')
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }

    $persist = Join-Path $env:USERPROFILE 'scoop\persist\fnm\node-versions'
    if (Test-Path -LiteralPath $persist) {
        $fromPersist = Get-ChildItem -LiteralPath $persist -Directory |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'installation\node.exe' } |
            Where-Object { Test-Path -LiteralPath $_ } |
            Select-Object -First 1
        if ($fromPersist) { return $fromPersist }
    }

    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and $cmd.Source -notmatch 'fnm_multishells') {
        return $cmd.Source
    }
    return $null
}

function Stop-ForestDaemons {
    $stopped = @()
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'forest-skin\.mjs' }
    foreach ($proc in $procs) {
        try {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
            $stopped += $proc.ProcessId
        } catch {}
    }
    if ($stopped.Count -gt 0) {
        Start-Sleep -Milliseconds 600
        Write-Host "已停止旧 daemon：$($stopped -join ', ')"
    }
}

$node = Resolve-StableNode
if (-not $node) {
    throw "找不到稳定的 Node.js。请安装 Node.js 22+，或把 node.exe 加入 PATH 后重试。"
}
$version = (& $node --version).Trim()
$major = 0
if ($version -match '^v(\d+)') { $major = [int]$Matches[1] }
if ($major -lt 22) {
    throw "需要 Node.js 22+，当前 $version（$node）。"
}

Write-Host "Node.js $version"
Write-Host "安装目录 $InstallDir"

Stop-ForestDaemons
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$current = Join-Path $InstallDir 'current'

if (Test-Path -LiteralPath $current) {
    $backup = Join-Path $InstallDir ('backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Move-Item -LiteralPath $current -Destination $backup -Force
    Write-Host "旧版本已备份到 $backup"
}

New-Item -ItemType Directory -Force -Path $current | Out-Null
Copy-Item -LiteralPath (Join-Path $SourceRoot 'skin') -Destination $current -Recurse -Force
Copy-Item -LiteralPath (Join-Path $SourceRoot 'daemon') -Destination $current -Recurse -Force
foreach ($name in 'package.json', 'README.md') {
    $file = Join-Path $SourceRoot $name
    if (Test-Path -LiteralPath $file) {
        Copy-Item -LiteralPath $file -Destination $current -Force
    }
}
$verifySource = Join-Path $SourceRoot 'tools\verify-standalone.mjs'
if (Test-Path -LiteralPath $verifySource) {
    $toolsTarget = Join-Path $current 'tools'
    New-Item -ItemType Directory -Force -Path $toolsTarget | Out-Null
    Copy-Item -LiteralPath $verifySource -Destination $toolsTarget -Force
}
foreach ($junk in 'daemon.log', 'daemon.err.log', 'daemon.pid') {
    $file = Join-Path $current $junk
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
}
Get-ChildItem -LiteralPath (Join-Path $current 'skin') -Filter '*.bak-*' -ErrorAction SilentlyContinue |
    Remove-Item -Force

$daemonPath = Join-Path $current 'daemon\forest-skin.mjs'
$vbsPath = Join-Path $InstallDir 'run-daemon.vbs'
$vbsLines = @(
    'Set sh = CreateObject("WScript.Shell")',
    ('sh.CurrentDirectory = "{0}"' -f $current),
    ('sh.Run """{0}"" --disable-warning=ExperimentalWarning ""{1}""", 0, False' -f $node, $daemonPath)
)
Set-Content -LiteralPath $vbsPath -Value $vbsLines -Encoding Unicode

$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if ($NoStartup) {
    Remove-ItemProperty -Path $runKey -Name $AppName -ErrorAction SilentlyContinue
    Write-Host '已跳过自启动注册（-NoStartup）。'
} else {
    Set-ItemProperty -Path $runKey -Name $AppName -Value ('wscript.exe //B //NoLogo "{0}"' -f $vbsPath)
    Write-Host "已注册自启动：$runKey\$AppName"
}

Start-Process -FilePath 'wscript.exe' -ArgumentList @('//B', '//NoLogo', $vbsPath) -WindowStyle Hidden
Start-Sleep -Seconds 3

$pidFile = Join-Path $current 'daemon.pid'
$logFile = Join-Path $current 'daemon.log'
$runningPid = $null
if (Test-Path -LiteralPath $pidFile) {
    try { $runningPid = [int](Get-Content -LiteralPath $pidFile -Raw).Trim() } catch {}
}
if ($runningPid) {
    Write-Host "daemon 已启动，PID $runningPid"
} else {
    Write-Warning "daemon 未在 3 秒内写入 PID，请查看 $logFile"
    if (Test-Path -LiteralPath $logFile) { Get-Content -LiteralPath $logFile -Tail 20 }
}

# CDP 是注入的唯一通道。Antigravity 必须以 --remote-debugging-port=0 启动；
# 这里只检测并提示，除非用户显式 -PatchShortcuts，否则不修改快捷方式。
$portFile = Join-Path $env:APPDATA 'Antigravity\DevToolsActivePort'
$hasPort = Test-Path -LiteralPath $portFile
$wsh = New-Object -ComObject WScript.Shell
$shortcutDirs = @(
    [Environment]::GetFolderPath('Desktop'),
    [Environment]::GetFolderPath('CommonDesktopDirectory'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
)
$antigravityShortcuts = @()
foreach ($dir in $shortcutDirs) {
    if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
    Get-ChildItem -LiteralPath $dir -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
        try {
            $sc = $wsh.CreateShortcut($_.FullName)
            if ([IO.Path]::GetFileName([string]$sc.TargetPath) -ieq 'Antigravity.exe') {
                $antigravityShortcuts += [pscustomobject]@{
                    Path = $_.FullName
                    Args = [string]$sc.Arguments
                    Shortcut = $sc
                }
            }
        } catch {}
    }
}

if ($PatchShortcuts) {
    foreach ($item in $antigravityShortcuts) {
        if ($item.Args -match '--remote-debugging-port') { continue }
        $item.Shortcut.Arguments = if ($item.Args.Trim()) { "$($item.Args.Trim()) --remote-debugging-port=0" } else { '--remote-debugging-port=0' }
        $item.Shortcut.Save()
        Write-Host "已补调试参数：$($item.Path)"
    }
    $hasPort = Test-Path -LiteralPath $portFile
}

if (-not $hasPort) {
    Write-Warning @'
Antigravity 当前没有 DevToolsActivePort。请用带调试参数的入口重启 Antigravity：
  1. 右键 Antigravity 快捷方式 -> 属性 -> 目标末尾加  --remote-debugging-port=0
  2. 或重新运行：pwsh -File install.ps1 -PatchShortcuts
重启后 daemon 会自动发现端口并注入，无需再次安装。
'@
} else {
    Write-Host '已检测到 DevToolsActivePort，daemon 会自动连接。'
}

Write-Host ''
Write-Host '安装完成。'
Write-Host "皮肤：幽林深色（暗色）/ 草墨石砚（亮色）"
Write-Host "热更新：直接编辑 $current\skin\skin.css、settings.css、plugin.css 或 skin.js，daemon 会自动重注入。"
Write-Host '卸载：pwsh -File uninstall.ps1'
