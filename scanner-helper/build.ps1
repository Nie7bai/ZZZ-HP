$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$output = Join-Path $PSScriptRoot '..\zzz-hp\public\ZZZ-HP-Scanner.exe'
& $compiler /nologo /codepage:65001 /target:winexe /optimize+ /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll "/out:$output" (Join-Path $PSScriptRoot 'DiscHelper.cs') (Join-Path $PSScriptRoot 'ScannerSetup.cs')
if ($LASTEXITCODE) { throw 'Scanner helper compilation failed' }
Get-FileHash $output
