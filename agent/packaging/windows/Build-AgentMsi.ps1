<#
.SYNOPSIS
  Monta o MSI do FullPassword Monitor Agent a partir de um fpagent.exe já compilado (e, na release, já assinado).
.EXAMPLE
  .\Build-AgentMsi.ps1 -AgentExe .\fpagent-signed.exe -Version 0.3.0 -Output .\FullPassword-Agent-0.3.0-unsigned.msi
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$AgentExe,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$Output,
  [string]$WixVersion = '5.0.2'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($Version -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') { throw "Versão inválida '$Version': use MAJOR.MINOR.PATCH (o MSI só aceita números)." }
if (-not (Test-Path -LiteralPath $AgentExe -PathType Leaf)) { throw "Executável não encontrado: $AgentExe" }

# WiX fixado por versão: o mesmo empacotador em toda release.
$tool = (& dotnet tool list --global 2>$null | Select-String -Pattern '^wix\s+(\S+)')
if (-not $tool -or $tool.Matches[0].Groups[1].Value -ne $WixVersion) {
  & dotnet tool update --global wix --version $WixVersion 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { & dotnet tool install --global wix --version $WixVersion; if ($LASTEXITCODE -ne 0) { throw 'Não foi possível instalar o WiX.' } }
}
$env:PATH = "$env:PATH;$env:USERPROFILE\.dotnet\tools"
& wix extension add --global "WixToolset.UI.wixext/$WixVersion"
if ($LASTEXITCODE -ne 0) { throw 'Não foi possível adicionar a extensão de interface do WiX.' }

$here = $PSScriptRoot
$exe = (Resolve-Path -LiteralPath $AgentExe).Path
$out = [System.IO.Path]::GetFullPath($Output)
Push-Location $here
try {
  & wix build -arch x64 -d "Version=$Version" -d "AgentExe=$exe" -ext WixToolset.UI.wixext -bindpath $here -o $out FullPasswordAgent.wxs
  if ($LASTEXITCODE -ne 0) { throw 'wix build falhou.' }
} finally { Pop-Location }
if (-not (Test-Path -LiteralPath $out)) { throw 'O MSI não foi gerado.' }
Write-Host "MSI gerado: $out"
