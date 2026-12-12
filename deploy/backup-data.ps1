param(
    [int]$KeepLast = 30
)

$ErrorActionPreference = 'Stop'

$DeployDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $DeployDir
$DataDir = Join-Path $RootDir 'data'
$BackupRoot = Join-Path $RootDir 'backups'

if (-not (Test-Path $BackupRoot)) {
    New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$zipPath = Join-Path $BackupRoot "pay2fund-backup-$stamp.zip"

$filesToBackup = @()
$dbFile = Join-Path $DataDir 'db.json'
$keyFile = Join-Path $DataDir 'session.key'
if (Test-Path $dbFile) { $filesToBackup += $dbFile }
if (Test-Path $keyFile) { $filesToBackup += $keyFile }

if ($filesToBackup.Count -eq 0) {
    Write-Host "No data files found to back up." -ForegroundColor Yellow
    exit 0
}

Compress-Archive -Path $filesToBackup -DestinationPath $zipPath -Force
Write-Host "Created backup: $zipPath" -ForegroundColor Green

$allBackups = Get-ChildItem -Path $BackupRoot -Filter 'pay2fund-backup-*.zip' | Sort-Object LastWriteTime -Descending
if ($allBackups.Count -gt $KeepLast) {
    $allBackups | Select-Object -Skip $KeepLast | ForEach-Object {
        Remove-Item -Path $_.FullName -Force
    }
}
