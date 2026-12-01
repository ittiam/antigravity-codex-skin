# 幽林深色 · Antigravity 独立主题插件卸载脚本
#
#   pwsh -File uninstall.ps1
#
# 只清理本插件自己的安装目录与自启动项，不触碰 antigravity-codex-theme、
# 不删除工作区源码，也不修改 Antigravity 安装包。
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'AntigravityForestSkin')
)

$ErrorActionPreference = 'Stop'
$AppName = 'AntigravityForestSkin'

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
        Write-Host "已停止 daemon：$($stopped -join ', ')"
    }
}

Stop-ForestDaemons

$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (Get-ItemProperty -Path $runKey -Name $AppName -ErrorAction SilentlyContinue) {
    Remove-ItemProperty -Path $runKey -Name $AppName
    Write-Host "已移除自启动项 $AppName"
}

$resolved = $null
try {
    $resolved = (Resolve-Path -LiteralPath $InstallDir -ErrorAction Stop).Path
} catch {}
if ($resolved) {
    $expectedRoot = (Join-Path $env:LOCALAPPDATA 'AntigravityForestSkin').TrimEnd('\')
    if (-not $resolved.TrimEnd('\').Equals($expectedRoot, [StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝删除非预期目录：$resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
    Write-Host "已删除安装目录 $resolved"
} else {
    Write-Host "安装目录不存在，跳过：$InstallDir"
}

Write-Host ''
Write-Host '卸载完成。请重启 Antigravity 以恢复原生主题。'
Write-Host '工作区源码与 antigravity-codex-theme 配置均未改动。'
