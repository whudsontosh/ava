# CI smoke test for ava-ocr.exe: a picture with known text.
param([string]$Dir = 'build-helper')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$ocr = Join-Path $root "$Dir\ava-ocr.exe"
function Note([string]$t) { $one = ($t -replace "`r?`n", ' '); if ($one.Length -gt 900) { $one = $one.Substring(0, 900) + '...' }; Write-Host "::notice::$one" }
function Bad([string]$t) { $one = ($t -replace "`r?`n", ' '); if ($one.Length -gt 900) { $one = $one.Substring(0, 900) + '...' }; Write-Host "::error::$one"; $script:failed = $true }
$failed = $false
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
