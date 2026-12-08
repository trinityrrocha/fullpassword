<#
.SYNOPSIS
  Confere se um arquivo (EXE ou MSI) foi assinado pelo certificado FIXADO na política do repositório.
.DESCRIPTION
  -Chain Strict      exige assinatura válida para o Windows (use na CI, com -TrustPinnedCertificate, ou em máquinas que já confiam no certificado)
  -Chain PinnedOnly  confere integridade e o certificado do assinante, sem exigir que o Windows confie na raiz (verificação local rápida)
  Em ambos: o assinante tem de ser o certificado da política (SHA-1 e SHA-256) e a assinatura tem de ter carimbo de tempo.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Path,
  [string]$PolicyFile = (Join-Path $PSScriptRoot '..\..\agent\packaging\windows\signing-policy.json'),
  [ValidateSet('Strict', 'PinnedOnly')][string]$Chain = 'Strict',
  [switch]$TrustPinnedCertificate,
  [switch]$AllowNoTimestamp
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-Sha256Hex([byte[]]$bytes) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '') } finally { $sha.Dispose() }
}

$policy = Get-Content -Raw -LiteralPath $PolicyFile | ConvertFrom-Json
$certPath = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $PolicyFile).Path) $policy.certificateFile
$pinned = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $certPath
$pinnedSha1 = $pinned.Thumbprint.ToUpperInvariant()
$pinnedSha256 = Get-Sha256Hex $pinned.RawData
# Sem isso o "pin" não vale nada: o .cer do repositório precisa ser exatamente o que a política declara.
if ($pinnedSha1 -ne ([string]$policy.sha1).ToUpperInvariant() -or $pinnedSha256 -ne ([string]$policy.sha256).ToUpperInvariant()) {
  throw 'O certificado do repositório não corresponde às impressões digitais da política de assinatura.'
}

if ($TrustPinnedCertificate) {
  # Machine stores when elevated (CI runners): importing into CurrentUser\Root raises a confirmation dialog that never gets answered
  # in a headless session and hangs the job.
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $location = if ($admin) { 'LocalMachine' } else { 'CurrentUser' }
  foreach ($store in 'Root', 'TrustedPublisher') {
    Import-Certificate -FilePath $certPath -CertStoreLocation "Cert:\$location\$store" | Out-Null
  }
}

if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Arquivo não encontrado: $Path" }
$sig = Get-AuthenticodeSignature -LiteralPath $Path

# Estados que provam adulteração ou ausência de assinatura nunca passam.
$status = [string]$sig.Status
if ($status -in @('NotSigned', 'HashMismatch', 'NotSupportedFileFormat', 'Incompatible')) { throw "Assinatura inválida em $Path ($status)." }
if ($Chain -eq 'Strict' -and $status -ne 'Valid') { throw "O Windows não considera a assinatura válida em $Path ($status): $($sig.StatusMessage)" }
if ($Chain -eq 'PinnedOnly' -and $status -notin @('Valid', 'UnknownError', 'NotTrusted')) { throw "Assinatura inválida em $Path ($status)." }

if ($null -eq $sig.SignerCertificate) { throw "Sem certificado de assinante em $Path." }
if ($sig.SignerCertificate.Thumbprint.ToUpperInvariant() -ne $pinnedSha1 -or (Get-Sha256Hex $sig.SignerCertificate.RawData) -ne $pinnedSha256) {
  throw "O assinante de $Path não é o certificado fixado ($($sig.SignerCertificate.Subject))."
}
if (-not $AllowNoTimestamp -and $null -eq $sig.TimeStamperCertificate) { throw "A assinatura de $Path não tem carimbo de tempo." }
if ($null -eq $sig.TimeStamperCertificate -and $pinned.NotAfter -lt (Get-Date)) { throw 'O certificado expirou e a assinatura não tem carimbo de tempo.' }

[pscustomobject]@{
  File = (Split-Path -Leaf $Path); Status = $status; Chain = $Chain
  SignerSha1 = $pinnedSha1; Timestamped = ($null -ne $sig.TimeStamperCertificate)
  Sha256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
