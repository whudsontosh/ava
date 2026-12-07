# CI smoke test for the helpers on a real Windows machine. Results are printed as GitHub annotations.
param([string]$Dir = 'build-helper')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$hands = Join-Path $root "$Dir\ava-hands.exe"
$ocr = Join-Path $root "$Dir\ava-ocr.exe"
function Note([string]$t) { $one = ($t -replace "`r?`n", ' '); if ($one.Length -gt 900) { $one = $one.Substring(0, 900) + '...' }; Write-Host "::notice::$one" }
function Bad([string]$t) { $one = ($t -replace "`r?`n", ' '); if ($one.Length -gt 900) { $one = $one.Substring(0, 900) + '...' }; Write-Host "::error::$one"; $script:failed = $true }
$failed = $false

$psi = New-Object System.Diagnostics.ProcessStartInfo $hands
$psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$p = [System.Diagnostics.Process]::Start($psi)
$ready = $p.StandardOutput.ReadLine()
if ($ready -notmatch '"ready"') { Bad "hands didn't start: $ready $($p.StandardError.ReadToEnd())"; exit 1 }
Note "hands started: $ready"
$n = 0
function Ask([string]$json) {
  $script:n++
  $p.StandardInput.WriteLine(($json -replace '^\{', "{`"id`":$script:n,"))
  $p.StandardInput.Flush()
  return $p.StandardOutput.ReadLine()
}
foreach ($c in @('{"cmd":"ping"}', '{"cmd":"screen"}', '{"cmd":"windows"}', '{"cmd":"speechcheck"}')) {
  $r = Ask $c
  if ($r -match '"ok":true') { Note "$c -> $r" } else { Bad "$c -> $r" }
}
Start-Process notepad.exe
Start-Sleep -Seconds 3
$r = Ask '{"cmd":"read","window":"notepad","max":40}'
if ($r -match '"ok":true') { Note "read notepad -> $r" } else { Bad "read notepad -> $r" }
$r = Ask '{"cmd":"step","window":"notepad","step":{"do":"type","text":"Hello from Ava 123"}}'
Note "type in notepad -> $r"
Start-Sleep -Milliseconds 500
$r = Ask '{"cmd":"read","window":"notepad","max":40}'
if ($r -match 'Hello from Ava') { Note "notepad now contains the typed text" } else { Note "typed text not seen (runner desktop may not take input): $r" }
$r = Ask '{"cmd":"step","window":"@screen","step":{"do":"type","text":"x"}}'
if ($r -match 'only mouse steps') { Note "screen-mode guard works" } else { Bad "screen-mode guard -> $r" }
$r = Ask '{"cmd":"step","window":"notepad","step":{"do":"key","keys":"win+r"}}'
if ($r -match "doesn't press") { Note "blocked keys guard works" } else { Bad "blocked keys -> $r" }
Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force
$p.StandardInput.Close(); $p.WaitForExit(5000) | Out-Null

# OCR: a picture with known text.
Add-Type -AssemblyName System.Drawing
$img = Join-Path $env:RUNNER_TEMP 'ocr-test.png'
$bmp = New-Object System.Drawing.Bitmap 900, 160
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font 'Segoe UI', 36
$g.DrawString('Export PDF and Save Report', $font, [System.Drawing.Brushes]::Black, 20, 40); $g.Dispose()
$bmp.Save($img, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
$check = & $ocr --check | Out-String
Note "ocr --check -> $check"
$out = & $ocr $img | Out-String
if ($out -match 'Export' -and $out -match 'Report') { Note "ocr read the test picture: $out" }
elseif ($check -match '"ok":false') { Note "ocr unavailable on this runner (no OCR language): $out" }
else { Bad "ocr -> $out" }
if ($failed) { exit 1 }
