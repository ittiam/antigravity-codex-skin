<#
  Antigravity 窗口边框跟随皮肤。

  Windows 的 1px 窗口边框由 DWM 绘制，Electron 不暴露改色接口，只能用 DwmSetWindowAttribute
  (DWMWA_BORDER_COLOR=34)。窗口每次重建 HWND 都会变，所以要常驻轮询。

  明暗判断用 PrintWindow 抓窗口自身像素（窗口在屏幕外或被遮挡也能抓到，CopyFromScreen 不行），
  取左侧侧栏 x=60,y=300：亮色 #EBF0EA（亮度 238），深色 #112820（亮度 26）。

  用法：pwsh -File window-border.ps1           常驻，每 3 秒对一次
        pwsh -File window-border.ps1 -Once     只设一次
#>
param([switch]$Once)

Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinBorder {
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int a, ref int v, int s);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint f);
}
"@

$LIGHT = 0xEAF0EB   # #EBF0EA，COLORREF 是 0x00BBGGRR
$DARK  = 0x202811   # #112820
$lastHwnd = [IntPtr]::Zero
$lastColor = -1
$bmp = $null

while ($true) {
  $p = Get-Process Antigravity -ErrorAction SilentlyContinue |
       Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) {
    $h = $p.MainWindowHandle
    if ($h -ne $lastHwnd) { $lastHwnd = $h; $lastColor = -1 }

    $rc = New-Object WinBorder+RECT
    [WinBorder]::GetWindowRect($h, [ref]$rc) | Out-Null
    $w = $rc.R - $rc.L
    $hh = $rc.B - $rc.T
    if ($w -gt 400 -and $hh -gt 400) {
      if ($null -eq $bmp -or $bmp.Width -ne $w -or $bmp.Height -ne $hh) {
        if ($bmp) { $bmp.Dispose() }
        $bmp = New-Object System.Drawing.Bitmap($w, $hh)
      }
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $hdc = $g.GetHdc()
      $ok = [WinBorder]::PrintWindow($h, $hdc, 2)
      $g.ReleaseHdc($hdc)
      $g.Dispose()

      if ($ok) {
        $px = $bmp.GetPixel([Math]::Min(60, $w - 1), [Math]::Min(300, $hh - 1))
        $lum = 0.3*$px.R + 0.59*$px.G + 0.11*$px.B
        $color = if ($lum -lt 128) { $DARK } else { $LIGHT }
        if ($color -ne $lastColor) {
          [WinBorder]::DwmSetWindowAttribute($h, 34, [ref]$color, 4) | Out-Null
          $lastColor = $color
        }
      }
    }
  }
  if ($Once) { break }
  Start-Sleep -Seconds 3
}
