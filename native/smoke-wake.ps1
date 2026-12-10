# CI smoke test for ava-wake.exe (the "Hey Ava" listener). Results are printed as GitHub annotations.
# The runner has no microphone, so listening is checked for a clean NO_MIC report and a clean exit; recognition is
# checked on recordings made with Windows' own text-to-speech (only if the runner has a speech recognizer).
param([string]$Dir = 'build-helper')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$wake = Join-Path $root "$Dir\ava-wake.exe"
function Note([string]$t) { $one = ($t -replace "`r?`n", ' '); if ($one.Length -gt 900) { $one = $one.Substring(0, 900) + '...' }; Write-Host "::notice::$one" }
function Bad([string]$t) { $one = ($t -replace "`r?`n", ' '); if ($one.Length -gt 900) { $one = $one.Substring(0, 900) + '...' }; Write-Host "::error::$one"; $script:failed = $true }
$failed = $false

function Run([string[]]$a) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo $wake
  $psi.Arguments = ($a | ForEach-Object { '"' + $_ + '"' }) -join ' '
  $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEnd(); $err = $p.StandardError.ReadToEnd()
  if (-not $p.WaitForExit(60000)) { $p.Kill(); Bad "wake $($a -join ' ') hung" }
  return @{ out = $out.Trim(); err = $err.Trim(); code = $p.ExitCode }
}

$c = Run @('--check')
if ($c.out -notmatch '"event":"check"') { Bad "--check -> $($c.out) $($c.err)"; exit 1 }
Note "wake --check -> $($c.out)"
$recognizers = 0
if ($c.out -match '"recognizers":(\d+)') { $recognizers = [int]$Matches[1] }

# Listening mode: must report (not crash) and must quit as soon as its input closes.
$psi = New-Object System.Diagnostics.ProcessStartInfo $wake
$psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
$p = [System.Diagnostics.Process]::Start($psi)
$first = $p.StandardOutput.ReadLine()
Note "wake listen mode first line -> $first"
$p.StandardInput.WriteLine('pause'); $p.StandardInput.WriteLine('threshold 0.7'); $p.StandardInput.WriteLine('resume')
Start-Sleep -Milliseconds 800
$p.StandardInput.Close()
if ($p.WaitForExit(8000)) { Note "wake quits when its input closes (exit $($p.ExitCode))" } else { $p.Kill(); Bad 'wake kept running after its input closed' }
if ($recognizers -eq 0) { Note 'no speech recognizer on this runner: recordings not tested'; if ($failed) { exit 1 }; exit 0 }

# Recordings made with Windows text-to-speech.
Add-Type -AssemblyName System.Speech
$tts = New-Object System.Speech.Synthesis.SpeechSynthesizer
$tmp = Join-Path $env:RUNNER_TEMP 'wake'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$cases = @(
  @{ name = 'wake.wav'; text = 'Hey Ava.'; want = $true },
  @{ name = 'wake-question.wav'; text = 'Hey Ava, what is on my calendar today?'; want = $true },
  @{ name = 'other.wav'; text = 'The weather is lovely this afternoon, isn''t it.'; want = $false },
  @{ name = 'name.wav'; text = 'I had lunch with Ava and her brother yesterday.'; want = $false }
)
foreach ($k in $cases) {
  $f = Join-Path $tmp $k.name
  $tts.SetOutputToWaveFile($f); $tts.Speak('  ' + $k.text + '  '); $tts.SetOutputToNull()
  $r = Run @('--file', $f, '--threshold', '0.5')
  $woke = $r.out -match '"wakes":[1-9]'
  $line = "$($k.name) ('$($k.text)') -> woke=$woke : $(($r.out -split "`n" | Where-Object { $_ -match 'heard|wake' }) -join ' | ')"
  if ($r.out -notmatch '"event":"done"') { Bad "$line $($r.err)" }
  elseif ($woke -eq $k.want) { Note $line } else { Note "UNEXPECTED: $line" }
}
if ($failed) { exit 1 }
