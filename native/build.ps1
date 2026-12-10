# Builds Ava's Windows helpers with the C# compiler that comes with Visual Studio (GitHub's Windows runners have
# it), against the .NET Framework that ships with Windows: no extra runtime for users.
#   ava-hands.exe  windows, controls, mouse and keyboard (UI Automation + SendInput)
#   ava-ocr.exe    text in a picture (Windows.Media.Ocr)
#   ava-wake.exe   listens for "Hey Ava" (System.Speech, on this PC only)
# Compiler errors are printed as GitHub annotations.
param([string]$Out = 'assets')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path (Join-Path $root $Out) | Out-Null

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -property installationPath
$csc = Join-Path $vs 'MSBuild\Current\Bin\Roslyn\csc.exe'
if (-not (Test-Path $csc)) { throw "C# compiler not found under $vs" }

$refRoot = "${env:ProgramFiles(x86)}\Reference Assemblies\Microsoft\Framework\.NETFramework"
$ref = Get-ChildItem $refRoot -Directory |
  Where-Object { $_.Name -match '^v4\.\d+(\.\d+)?$' -and (Test-Path (Join-Path $_.FullName 'UIAutomationClient.dll')) } |
  Sort-Object { [version]$_.Name.TrimStart('v') } -Descending | Select-Object -First 1
if (-not $ref) { throw "No .NET Framework 4.x reference assemblies under $refRoot" }
$ref = $ref.FullName
# The real Windows API metadata is in a versioned folder (UnionMetadata\10.0.x.y); the "Facade" one only forwards.
$winmd = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\UnionMetadata" -Recurse -Filter Windows.winmd |
  Where-Object { $_.Directory.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
  Sort-Object { [version]$_.Directory.Name } -Descending | Select-Object -First 1
if (-not $winmd) { throw 'Windows.winmd (Windows SDK) not found' }
Write-Host "csc: $csc"; Write-Host "refs: $ref"; Write-Host "winmd: $($winmd.FullName)"

function Compile([string]$name, [string[]]$refs, [string[]]$sources) {
  $out = Join-Path (Join-Path $root $Out) $name
  $cargs = @('/nologo', '/noconfig', '/nostdlib+', '/target:exe', '/platform:x64', '/optimize+', '/warn:0', "/out:$out") +
          ($refs | ForEach-Object { "/r:$_" }) + ($sources | ForEach-Object { Join-Path $root "native\$_" })
  $text = & $csc @cargs 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    foreach ($l in ($text -split "`r?`n")) { if ($l -match 'error') { Write-Host "::error title=$name::$l" } }
    throw "$name didn't compile"
  }
  Write-Host "built $out"
}

$base = @("$ref\mscorlib.dll", "$ref\System.dll", "$ref\System.Core.dll")
Compile 'ava-hands.exe' ($base + @("$ref\UIAutomationClient.dll", "$ref\UIAutomationTypes.dll", "$ref\WindowsBase.dll", "$ref\System.Speech.dll")) @('Json.cs', 'Native.cs', 'Hands.cs')
Compile 'ava-wake.exe' ($base + @("$ref\System.Speech.dll")) @('Json.cs', 'Wake.cs')
$facades = @('System.Runtime.dll', 'System.Threading.Tasks.dll', 'System.Runtime.InteropServices.WindowsRuntime.dll', 'System.ObjectModel.dll', 'System.Collections.dll') |
  ForEach-Object { Join-Path "$ref\Facades" $_ } | Where-Object { Test-Path $_ }
# The Windows Runtime bridge (AsTask) lives in different places depending on the .NET version installed.
$wrt = @("$ref\System.Runtime.WindowsRuntime.dll", "$ref\Facades\System.Runtime.WindowsRuntime.dll") +
  (Get-ChildItem $refRoot -Recurse -Filter System.Runtime.WindowsRuntime.dll -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | ForEach-Object FullName) +
  @("$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\System.Runtime.WindowsRuntime.dll") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $wrt) { throw 'System.Runtime.WindowsRuntime.dll not found' }
Write-Host "winrt bridge: $wrt"
Compile 'ava-ocr.exe' ($base + @($wrt, $winmd.FullName) + $facades) @('Json.cs', 'Ocr.cs')
