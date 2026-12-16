$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$ServerSrcDir = Join-Path $RootDir 'src\server'
$PublicDir = Join-Path $RootDir 'public'
$ConfigPath = Join-Path $RootDir 'config\app.config.json'

$TempDataDir = Join-Path $env:TEMP ("p2f_test_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TempDataDir -Force | Out-Null

Add-Type -AssemblyName System.Web.Extensions
Add-Type -AssemblyName System.Net.Http

$sourceFiles = @(
    (Join-Path $ServerSrcDir 'Models.cs'),
    (Join-Path $ServerSrcDir 'Security.cs'),
    (Join-Path $ServerSrcDir 'Store.cs'),
    (Join-Path $ServerSrcDir 'Services.cs'),
    (Join-Path $ServerSrcDir 'HttpServer.cs')
)
Add-Type -Path $sourceFiles -ReferencedAssemblies @('System.Web.Extensions.dll', 'System.Core.dll')

$serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$config = $serializer.Deserialize((Get-Content -Path $ConfigPath -Raw), [Pay2Fund.AppConfig])
$config.port = 0 # Ephemeral free port

$secret = [Pay2Fund.SecurityService]::LoadOrCreateSecret((Join-Path $TempDataDir 'session.key'))
$store = New-Object Pay2Fund.JsonStore((Join-Path $TempDataDir 'db.json'))
$services = New-Object Pay2Fund.PortalServices($store, $config, $secret)
$server = New-Object Pay2Fund.PortalHttpServer($config, $PublicDir, $services, $secret)

$passed = 0
$failed = 0

function Assert-True($condition, $message) {
    if ($condition) {
        $script:passed++
        Write-Host "  [PASS] $message" -ForegroundColor Green
    } else {
        $script:failed++
        Write-Host "  [FAIL] $message" -ForegroundColor Red
        throw "Assertion failed: $message"
    }
}

function New-HttpClientNoRedirect {
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $true
    $handler.CookieContainer = New-Object System.Net.CookieContainer
    $client = New-Object System.Net.Http.HttpClient($handler)
    return @{ Client = $client; Handler = $handler }
}

function Invoke-Json($httpClient, $method, $url, $bodyObj, $extraHeaders) {
    $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::new($method), $url)
    if ($null -ne $extraHeaders) {
        foreach ($k in $extraHeaders.Keys) {
            $req.Headers.TryAddWithoutValidation($k, $extraHeaders[$k]) | Out-Null
        }
    }
    if ($null -ne $bodyObj) {
        $json = $serializer.Serialize($bodyObj)
        $req.Content = New-Object System.Net.Http.StringContent($json, [System.Text.Encoding]::UTF8, 'application/json')
    }
    $resp = $httpClient.SendAsync($req).GetAwaiter().GetResult()
    $raw = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    $parsed = $null
    if ($raw -and $raw.TrimStart().StartsWith('{')) {
        $parsed = $serializer.DeserializeObject($raw)
    }
    return @{ Status = [int]$resp.StatusCode; Body = $raw; Json = $parsed; Headers = $resp.Headers }
}

try {
    $server.Start()
    $baseUrl = "http://127.0.0.1:$($server.BoundPort)"
    Write-Host "Running Pay2Fund Escort Services test suite against $baseUrl" -ForegroundColor Cyan

    # 1. Unauthenticated guards & login-only page
    $anon = (New-HttpClientNoRedirect).Client
    $rRoot = Invoke-Json $anon 'GET' "$baseUrl/" $null
    Assert-True ($rRoot.Status -eq 302 -and $rRoot.Headers.Location.ToString() -eq '/login') "Unauthenticated GET / redirects to /login"

    $rAdminPage = Invoke-Json $anon 'GET' "$baseUrl/admin" $null
    Assert-True ($rAdminPage.Status -eq 302 -and $rAdminPage.Headers.Location.ToString() -eq '/login') "Unauthenticated GET /admin redirects to /login"

    $rLoginPage = Invoke-Json $anon 'GET' "$baseUrl/login" $null
    Assert-True ($rLoginPage.Status -eq 200) "GET /login returns 200 OK"
    Assert-True ($rLoginPage.Headers.Contains('Content-Security-Policy')) "Response includes Content-Security-Policy header"
    Assert-True ($rLoginPage.Headers.Contains('Permissions-Policy')) "Response includes Permissions-Policy header"
    Assert-True ($rLoginPage.Headers.GetValues('X-Frame-Options') -contains 'DENY') "Response includes X-Frame-Options: DENY"
    Assert-True ($rLoginPage.Body -match 'Pay2Fund Escort Services') "Login page displays Pay2Fund Escort Services"
    Assert-True ($rLoginPage.Body -match 'Live Balance Overview' -and $rLoginPage.Body -match 'Refunds Across Payments' -and $rLoginPage.Body -match 'Verified Client Profile') "Login page showcases 3 informational tabs"
    Assert-True ($rLoginPage.Body -notmatch 'HMAC|HttpOnly|PBKDF2') "Login page contains no internal cryptographic jargon"
    Assert-True ($rLoginPage.Body -notmatch 'Sign Up|Create Account|Register') "Login page has NO sign-up option"
    Assert-True ($rLoginPage.Body -notmatch '26,200|25,700') "Login page does NOT expose live balance before sign-in"

    $rClientApiAnon = Invoke-Json $anon 'GET' "$baseUrl/api/client/overview" $null
    Assert-True ($rClientApiAnon.Status -eq 401) "Unauthenticated /api/client/overview returns 401"

    $rAdminApiAnon = Invoke-Json $anon 'GET' "$baseUrl/api/admin/dashboard" $null
    Assert-True ($rAdminApiAnon.Status -eq 401) "Unauthenticated /api/admin/dashboard returns 401"

    # 2. Client Login (Mark Hinken) & RBAC
    $clientCtx = New-HttpClientNoRedirect
    $c = $clientCtx.Client

    $badLogin = Invoke-Json $c 'POST' "$baseUrl/api/auth/login" @{ username = 'mark.hinken'; password = 'WrongPassword1' }
    Assert-True ($badLogin.Status -eq 401) "Invalid client password returns 401"

    $goodLogin = Invoke-Json $c 'POST' "$baseUrl/api/auth/login" @{ username = 'mark.hinken'; password = 'mark1111' }
    Assert-True ($goodLogin.Status -eq 200 -and $goodLogin.Json['ok'] -eq $true) "Mark Hinken signs in successfully"

    $rHome = Invoke-Json $c 'GET' "$baseUrl/" $null
    Assert-True ($rHome.Status -eq 200 -and $rHome.Body -match 'Live Balance Overview' -and $rHome.Body -match 'Request for Refund' -and $rHome.Body -match 'Client Profile') "Client home page contains Home, Request for Refund, and Client Profile tabs"
    Assert-True ($rHome.Body -match 'id="tab-refund"' -and $rHome.Body -match 'Refer to refund manager') 'Request for Refund page includes Pending / Refer to refund manager status'
    Assert-True ($rHome.Body -match 'request-refund-all-btn' -and $rHome.Body.IndexOf('id="refund-request-form"') -lt $rHome.Body.IndexOf('id="refund-payments-body"')) 'Request Refund for All and form appear at the top of the refund page'
    Assert-True ($rHome.Body -match 'id="refund-notice-heading"' -and $rHome.Body -match '\$1,300\.00' -and $rHome.Body.IndexOf('id="hero-available-balance"') -lt $rHome.Body.IndexOf('id="refund-notice-heading"') -and $rHome.Body.IndexOf('id="refund-notice-heading"') -lt $rHome.Body.IndexOf('id="account-strip-title"')) 'Pending $1,300.00 payment notice card sits between Available Balance and Account Details'
    Assert-True ($rHome.Body -notmatch '<th>Date</th>') 'Home Transaction History has no Date column'
    Assert-True ($rHome.Body -notmatch 'prof-email' -and $rHome.Body -notmatch 'prof-phone') 'Client profile omits email address and phone number'

    $rClientToAdminApi = Invoke-Json $c 'GET' "$baseUrl/api/admin/dashboard" $null
    Assert-True ($rClientToAdminApi.Status -eq 403) "Client blocked from /api/admin/dashboard with 403"

    $rClientToAdminPage = Invoke-Json $c 'GET' "$baseUrl/admin" $null
    Assert-True ($rClientToAdminPage.Status -eq 302 -and $rClientToAdminPage.Headers.Location.ToString() -eq '/') "Client navigating to /admin is redirected to /"

    # 3. Verify Live Balance Overview, Account/Routing, and 12 exact payments ($26,200.00)
    $ov = Invoke-Json $c 'GET' "$baseUrl/api/client/overview" $null
    Assert-True ($ov.Status -eq 200) "Client overview returns 200"
    $ovData = $ov.Json['data']
    Assert-True ($ovData['client']['fullName'] -eq 'Mark Hinken') "Client name is Mark Hinken"
    Assert-True ($ovData['client']['accountNumber'] -eq '409281746350') "Client account number present"
    Assert-True ($ovData['client']['routingNumber'] -eq '021000021') "Client routing number present"
    Assert-True ([long]$ovData['balance']['totalPaidCents'] -eq 2570000) 'Total payments sum exactly to $25,700.00 (2570000 cents)'
    Assert-True ([long]$ovData['balance']['availableBalanceCents'] -eq 2570000) 'Available balance is $25,700.00'
    Assert-True ($ovData['transactions'].Count -eq 12) 'Transaction history contains all 12 payments'

    $expectedAmounts = @(170000, 100000, 200000, 250000, 150000, 150000, 100000, 100000, 130000, 120000, 600000, 500000)
    $actualSorted = @($ovData['transactions'] | ForEach-Object { [long]$_['amountCents'] } | Sort-Object)
    $expectedSorted = @($expectedAmounts | Sort-Object)
    Assert-True (($actualSorted -join ',') -eq ($expectedSorted -join ',')) 'All 12 exact payment amounts match user specification'

    $rCss = Invoke-Json $c 'GET' "$baseUrl/css/styles.css" $null
    Assert-True ($rCss.Status -eq 200) 'Static CSS stylesheet serves 200 OK'
    $rClientJs = Invoke-Json $c 'GET' "$baseUrl/js/client.js" $null
    Assert-True ($rClientJs.Status -eq 200) 'Client JS serves 200 OK'

    # 4. Request Refund flow + Duplicate prevention
    $refReq = Invoke-Json $c 'POST' "$baseUrl/api/client/refunds" @{
        paymentIds = @('pay_mh_01', 'pay_mh_02')
        reason = 'Full Service Refund Request'
        notes = 'Test refund request'
    }
    Assert-True ($refReq.Status -eq 201) 'Client refund request created (201)'
    Assert-True ([long]$refReq.Json['data']['balance']['pendingRefundCents'] -eq 270000) 'Pending refunds updated to $2,700.00 ($1,700 + $1,000)'

    $dupReq = Invoke-Json $c 'POST' "$baseUrl/api/client/refunds" @{
        paymentIds = @('pay_mh_01')
        reason = 'Duplicate test'
        notes = ''
    }
    Assert-True ($dupReq.Status -eq 409) 'Duplicate refund request for same payment blocked with 409'

    # 5. Protected Admin Portal flow
    $adminCtx = New-HttpClientNoRedirect
    $a = $adminCtx.Client

    $adminLogin = Invoke-Json $a 'POST' "$baseUrl/api/auth/login" @{ username = 'admin'; password = 'Admin@Pay2Fund2026' }
    Assert-True ($adminLogin.Status -eq 200 -and $adminLogin.Json['data']['redirectTo'] -eq '/admin') 'Admin login succeeds and routes to /admin'

    $adminPage = Invoke-Json $a 'GET' "$baseUrl/admin" $null
    Assert-True ($adminPage.Status -eq 200 -and $adminPage.Body -match 'Client Refund Requests Queue') 'Admin portal HTML serves 200 OK for admin'

    $adminDash = Invoke-Json $a 'GET' "$baseUrl/api/admin/dashboard" $null
    Assert-True ($adminDash.Status -eq 200 -and $adminDash.Json['data']['refundRequests'].Count -eq 2) 'Admin dashboard sees 2 refund requests'

    $firstRefundId = $refReq.Json['data']['created'][0]['id']
    $updRefund = Invoke-Json $a 'POST' "$baseUrl/api/admin/refunds/update" @{
        refundId = $firstRefundId
        status = 'COMPLETED'
        adminNotes = 'Disbursed to verified account'
    }
    Assert-True ($updRefund.Status -eq 200) 'Admin marks $1,700 refund COMPLETED'

    $addPay = Invoke-Json $a 'POST' "$baseUrl/api/admin/payments" @{
        clientUserId = 'usr_client_mh01'
        amountCents = 50000
        serviceDescription = 'Admin Added Escrow Top-Up'
    }
    Assert-True ($addPay.Status -eq 201) 'Admin records new $500 payment for Mark Hinken'

    # Verify client's live balance reflects completed refund (-$1,700) + new payment (+$500) = $24,500.00
    $ovAfter = Invoke-Json $c 'GET' "$baseUrl/api/client/overview" $null
    Assert-True ([long]$ovAfter.Json['data']['balance']['totalRefundedCents'] -eq 170000) 'Client totalRefundedCents updated to $1,700.00'
    Assert-True ([long]$ovAfter.Json['data']['balance']['availableBalanceCents'] -eq 2450000) 'Client live availableBalanceCents updated to $24,500.00'
    Assert-True ($ovAfter.Json['data']['transactions'].Count -eq 13) 'Client transaction history now shows 13 transactions'

    $resetRef = Invoke-Json $a 'POST' "$baseUrl/api/admin/refunds/reset" @{}
    Assert-True ($resetRef.Status -eq 200) 'Admin resets all refund requests cleanly'
    $ovReset = Invoke-Json $c 'GET' "$baseUrl/api/client/overview" $null
    Assert-True ([long]$ovReset.Json['data']['balance']['pendingRefundCents'] -eq 0 -and [long]$ovReset.Json['data']['balance']['totalRefundedCents'] -eq 0) 'Client pending and refunded totals reset to $0.00'

    # 6. Client Password Change
    $pwChange = Invoke-Json $c 'POST' "$baseUrl/api/client/change-password" @{
        currentPassword = 'mark1111'
        newPassword = 'NewMark@Pay2Fund2027'
        confirmPassword = 'NewMark@Pay2Fund2027'
    }
    Assert-True ($pwChange.Status -eq 200) "Client password change succeeds"

    $c2 = (New-HttpClientNoRedirect).Client
    $oldPwFail = Invoke-Json $c2 'POST' "$baseUrl/api/auth/login" @{ username = 'mark.hinken'; password = 'mark1111' }
    Assert-True ($oldPwFail.Status -eq 401) "Old password rejected after change"

    $newPwOk = Invoke-Json $c2 'POST' "$baseUrl/api/auth/login" @{ username = 'mark.hinken'; password = 'NewMark@Pay2Fund2027' }
    Assert-True ($newPwOk.Status -eq 200) "New password accepted on sign-in"

    # 7. Lockout protection after 5 failed attempts
    $cLock = (New-HttpClientNoRedirect).Client
    $null = Invoke-Json $a 'POST' "$baseUrl/api/admin/clients" @{
        username = 'lock.tester'
        password = 'LockTest@2026'
        fullName = 'Lock Tester'
    }
    for ($i = 1; $i -le 5; $i++) {
        $null = Invoke-Json $cLock 'POST' "$baseUrl/api/auth/login" @{ username = 'lock.tester'; password = 'BadPassword1' }
    }
    $lockedResp = Invoke-Json $cLock 'POST' "$baseUrl/api/auth/login" @{ username = 'lock.tester'; password = 'LockTest@2026' }
    Assert-True ($lockedResp.Status -eq 423) "Account locks (423) after 5 failed login attempts"

    # 8. Production security checks: Cross-Origin POST blocked & HTTPS Secure cookie flag
    $evilOriginResp = Invoke-Json $anon 'POST' "$baseUrl/api/auth/login" @{ username = 'mark.hinken'; password = 'NewMark@Pay2Fund2027' } @{ 'Origin' = 'https://evil.example' }
    Assert-True ($evilOriginResp.Status -eq 403) "Cross-origin POST request rejected with 403"

    $httpsLoginResp = Invoke-Json (New-HttpClientNoRedirect).Client 'POST' "$baseUrl/api/auth/login" @{ username = 'mark.hinken'; password = 'NewMark@Pay2Fund2027' } @{ 'X-Forwarded-Proto' = 'https' }
    $setCookieVals = @($httpsLoginResp.Headers.GetValues('Set-Cookie')) -join ';'
    Assert-True ($httpsLoginResp.Status -eq 200 -and $setCookieVals -match ';\s*Secure') "HTTPS proxy login emits Secure cookie attribute"

    Write-Host ""
    Write-Host "ALL TESTS PASSED: $passed passed, $failed failed." -ForegroundColor Green
}
finally {
    $server.Stop()
    if (Test-Path $TempDataDir) {
        Remove-Item -Path $TempDataDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
