param(
    [int]$Port = 0,
    [string]$ConfigPath = ""
)

$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $ConfigPath = Join-Path $RootDir 'config\app.config.json'
} elseif (-not [System.IO.Path]::IsPathRooted($ConfigPath)) {
    $ConfigPath = Join-Path $RootDir $ConfigPath
}

if (-not (Test-Path $ConfigPath)) {
    throw "Config file not found: $ConfigPath"
}

$DataDir = Join-Path $RootDir 'data'
$DbPath = Join-Path $DataDir 'db.json'
$SecretPath = Join-Path $DataDir 'session.key'
$PublicDir = Join-Path $RootDir 'public'
$ServerSrcDir = Join-Path $RootDir 'src\server'

Add-Type -AssemblyName System.Web.Extensions

$sourceFiles = @(
    (Join-Path $ServerSrcDir 'Models.cs'),
    (Join-Path $ServerSrcDir 'Security.cs'),
    (Join-Path $ServerSrcDir 'Store.cs'),
    (Join-Path $ServerSrcDir 'Services.cs'),
    (Join-Path $ServerSrcDir 'HttpServer.cs')
)

Add-Type -Path $sourceFiles -ReferencedAssemblies @('System.Web.Extensions.dll', 'System.Core.dll')

$serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$configJson = Get-Content -Path $ConfigPath -Raw
$config = $serializer.Deserialize($configJson, [Pay2Fund.AppConfig])
if ($Port -gt 0) {
    $config.port = $Port
}

$secret = [Pay2Fund.SecurityService]::LoadOrCreateSecret($SecretPath)
$store = New-Object Pay2Fund.JsonStore($DbPath)
$services = New-Object Pay2Fund.PortalServices($store, $config, $secret)
$server = New-Object Pay2Fund.PortalHttpServer($config, $PublicDir, $services, $secret)

$server.Start()
$url = "http://$($config.host):$($server.BoundPort)"
Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  $($config.appName) Server Running ($($config.environment))" -ForegroundColor White
Write-Host "  Portal URL : $url" -ForegroundColor Green
Write-Host "  Admin URL  : $url/admin" -ForegroundColor Green
Write-Host "  SecureCookies : $($config.secureCookies) | TrustProxy : $($config.trustProxyHeaders)" -ForegroundColor Gray
Write-Host "  Press Ctrl+C to stop." -ForegroundColor Gray
Write-Host "==========================================================" -ForegroundColor Cyan

try {
    while ($true) {
        Start-Sleep -Seconds 1
    }
} finally {
    $server.Stop()
}
