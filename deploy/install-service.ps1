param(
    [ValidateSet('Install', 'Uninstall')]
    [string]$Action = 'Install',
    [string]$TaskName = 'Pay2FundPortalServer',
    [string]$ConfigPath = 'config\app.production.json'
)

$ErrorActionPreference = 'Stop'

$DeployDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $DeployDir
$StartScript = Join-Path $RootDir 'start.ps1'
$ResolvedConfig = Join-Path $RootDir $ConfigPath

if ($Action -eq 'Uninstall') {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "Removed scheduled task '$TaskName'." -ForegroundColor Yellow
    } else {
        Write-Host "Scheduled task '$TaskName' was not found." -ForegroundColor Gray
    }
    exit 0
}

if (-not (Test-Path $ResolvedConfig)) {
    throw "Production config not found at $ResolvedConfig. Copy config\app.production.example.json to $ConfigPath and update your domain first."
}

$argLine = "-NoProfile -ExecutionPolicy Bypass -File `"$StartScript`" -ConfigPath `"$ResolvedConfig`""
$taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argLine -WorkingDirectory $RootDir
$taskTrigger = New-ScheduledTaskTrigger -AtStartup
$taskSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1)

$principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $taskAction `
    -Trigger $taskTrigger `
    -Settings $taskSettings `
    -Principal $principal `
    -Force | Out-Null

Write-Host "Registered Windows startup service task '$TaskName' using $ResolvedConfig." -ForegroundColor Green
Write-Host "Start immediately with: Start-ScheduledTask -TaskName '$TaskName'" -ForegroundColor Cyan
