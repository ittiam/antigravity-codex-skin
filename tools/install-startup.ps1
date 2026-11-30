<#
  把窗口边框跟随脚本注册为开机自启（隐藏窗口，无控制台闪烁）。
  用法：
    pwsh -File install-startup.ps1              注册
    pwsh -File install-startup.ps1 -Uninstall   注销
  自启项写在 HKCU\Software\Microsoft\Windows\CurrentVersion\Run，只影响当前用户。
#>
param([switch]$Uninstall)

$key  = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'AntigravitySkinWindowBorder'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$ps1  = Join-Path $here 'window-border.ps1'
$vbs  = Join-Path $here 'window-border.vbs'
$pwsh = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
if (-not (Test-Path $pwsh)) { $pwsh = 'pwsh.exe' }

if ($Uninstall) {
  Remove-ItemProperty -Path $key -Name $name -ErrorAction SilentlyContinue
  Remove-Item $vbs -ErrorAction SilentlyContinue
  Write-Output "已注销 $name"
  return
}

if (-not (Test-Path $ps1)) { throw "找不到 $ps1" }

# wscript 启动 VBS，再由 VBS 以隐藏窗口拉起 pwsh，避免每次开机弹一下蓝框
$lines = @(
  'Set sh = CreateObject("WScript.Shell")',
  ('sh.Run """{0}"" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""{1}""", 0, False' -f $pwsh, $ps1)
)
Set-Content -Path $vbs -Value $lines -Encoding Unicode

Set-ItemProperty -Path $key -Name $name -Value ('wscript.exe //B //NoLogo "{0}"' -f $vbs)
Write-Output "已注册 $name -> $vbs"
