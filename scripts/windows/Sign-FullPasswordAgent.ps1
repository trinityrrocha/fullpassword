<#
.SYNOPSIS
  Assina o EXE ou o MSI do FullPassword Monitor Agent com o certificado fixado na política (chave privada na conta do Windows que o criou).
.DESCRIPTION
  Usa o SignTool com carimbo de tempo (assinaturas continuam válidas depois que o certificado expirar) e, ao final, confere o resultado
  com Verify-AgentSignature.ps1. Não exporta nem copia a chave privada.
.EXAMPLE
  .\Sign-FullPasswordAgent.ps1 -Path .\fpagent-0.3.0-unsigned.exe -Output .\fpagent-0.3.0-signed.exe
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Path,
  [string]$Output,
  [string]$PolicyFile = (Join-Path $PSScriptRoot '..\..\agent\packaging\windows\signing-policy.json'),
  [string]$SignToolPath,
  [string]$TimestampUrl = 'http://timestamp.digicert.com',
  [string]$Description = 'FullPassword Monitor Agent',
  [switch]$LocalMachineStore,
  # Somente para o teste automático da própria CI (certificado descartável); nunca use em release.
  [string]$CertificateThumbprint,
  [switch]$NoTimestamp
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$policy = Get-Content -Raw -LiteralPath $PolicyFile | ConvertFrom-Json
$thumb = if ($CertificateThumbprint) { $CertificateThumbprint } else { [string]$policy.sha1 }
$thumb = ($thumb -replace '\s', '').ToUpperInvariant()

if (-not $SignToolPath) {
  $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $found = if (Test-Path $kits) { Get-ChildItem -Path $kits -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName -Descending | Select-Object -First 1 }
  if (-not $found) { throw 'signtool.exe não encontrado. Instale o Windows SDK ou informe -SignToolPath.' }
  $SignToolPath = $found.FullName
}

$storeRoot = if ($LocalMachineStore) { 'LocalMachine' } else { 'CurrentUser' }
$cert = Get-ChildItem "Cert:\$storeRoot\My" | Where-Object { $_.Thumbprint -eq $thumb } | Select-Object -First 1
if (-not $cert) { throw "Certificado $thumb não encontrado em Cert:\$storeRoot\My. Rode este script na conta do Windows que criou o certificado." }
if (-not $cert.HasPrivateKey) { throw 'O certificado está sem a chave privada neste computador.' }

$source = (Resolve-Path -LiteralPath $Path).Path
$target = if ($Output) { [System.IO.Path]::GetFullPath($Output) } else { $source }
if ($target -ne $source) { Copy-Item -LiteralPath $source -Destination $target -Force }

$signArgs = @('sign', '/sha1', $thumb, '/fd', 'SHA256', '/d', $Description)
if ($LocalMachineStore) { $signArgs += '/sm' }
if (-not $NoTimestamp) { $signArgs += @('/tr', $TimestampUrl, '/td', 'SHA256') }
$signArgs += $target
& $SignToolPath @signArgs
if ($LASTEXITCODE -ne 0) { throw "signtool falhou (código $LASTEXITCODE)." }

$verify = Join-Path $PSScriptRoot 'Verify-AgentSignature.ps1'
if ($CertificateThumbprint) { Write-Host "Assinado com certificado de teste; a conferência contra a política não se aplica: $target"; return }
& $verify -Path $target -PolicyFile $PolicyFile -Chain PinnedOnly -AllowNoTimestamp:$NoTimestamp
Write-Host "Assinado: $target"
