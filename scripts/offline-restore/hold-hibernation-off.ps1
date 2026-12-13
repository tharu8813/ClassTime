# Run once in an elevated PowerShell for an approved offline restore verification window.
# host.py refuses to run while hibernation is enabled (memory could be written to hiberfil.sys).
# This turns hibernation off, waits until the verifier writes the release flag (or the time limit passes),
# and ALWAYS restores the original state in `finally`: on success, error, Ctrl+C or timeout.
# It changes nothing else (page file encryption and crash dump settings are only reported, never set).
param([int]$MaxMinutes = 240, [string]$Flag = 'D:\CT-VM-Prep-20261214\release-hibernation.flag')
$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this in an elevated PowerShell.' }
$key = 'HKLM:\SYSTEM\CurrentControlSet\Control\Power'
$before = (Get-ItemProperty $key -Name HibernateEnabled).HibernateEnabled
Remove-Item $Flag -ErrorAction SilentlyContinue
try {
  if ($before -ne 0) { powercfg /hibernate off; if ($LASTEXITCODE) { throw 'powercfg /hibernate off failed' } }
  Write-Host "Hibernation off (was $before). Waiting up to $MaxMinutes minutes for the verifier. Keep this window open."
  $deadline = (Get-Date).AddMinutes($MaxMinutes)
  while (-not (Test-Path $Flag) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 5 }
  if (Test-Path $Flag) { Write-Host 'Verifier released the window.' } else { Write-Host 'Time limit reached.' }
} finally {
  if ($before -ne 0) { powercfg /hibernate on }
  Remove-Item $Flag -ErrorAction SilentlyContinue
  $after = (Get-ItemProperty $key -Name HibernateEnabled).HibernateEnabled
  $paging = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name NtfsEncryptPagingFile).NtfsEncryptPagingFile
  $dump = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl' -Name CrashDumpEnabled).CrashDumpEnabled
  Write-Host "Restored: HibernateEnabled=$after (original $before). Unchanged: NtfsEncryptPagingFile=$paging CrashDumpEnabled=$dump"
}
