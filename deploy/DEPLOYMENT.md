# Production Deployment Guide — Pay2Fund Escort Services

Follow these steps to deploy the portal safely on a **Windows Server 2019/2022** host behind **HTTPS** and a custom domain.

---

## 1. Prepare Production Configuration

1. Copy [app.production.example.json](file:///../config/app.production.example.json) to `config\app.production.json`.
2. Edit `config\app.production.json`:
   - Set `"allowedOrigins"` to your exact domain URL, e.g. `["https://portal.yourdomain.com"]`.
   - Keep `"host": "127.0.0.1"`, `"port": 3000`, `"secureCookies": true`, and `"trustProxyHeaders": true`.

---

## 2. Configure Domain & Firewall

1. In **Cloudflare** (or your DNS provider), create an `A` record pointing `portal.yourdomain.com` to your Windows Server's public IPv4 address.
   - If using Cloudflare Proxy (orange cloud), set SSL/TLS mode to **Full (strict)**.
2. On the Windows Server Firewall / Cloud Security Group:
   - **Allow inbound** TCP ports `80` and `443` (for Caddy/HTTPS).
   - **Block inbound** TCP port `3000` externally (`127.0.0.1:3000` stays internal only).

---

## 3. Enable Automatic HTTPS with Caddy

1. Download Caddy for Windows (`caddy.exe`) and place it on the server (e.g. `C:\caddy\caddy.exe`).
2. Copy [Caddyfile.example](file:///./Caddyfile.example) to `C:\caddy\Caddyfile` and replace `portal.yourdomain.com` with your domain.
3. Start Caddy (`caddy run --config C:\caddy\Caddyfile`) or register it as a Windows service.

---

## 4. Register the App as a Windows Startup Service

Run PowerShell **as Administrator** inside the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\install-service.ps1 -Action Install
Start-ScheduledTask -TaskName "Pay2FundPortalServer"
```

Verify the server responds locally:

```powershell
Invoke-WebRequest http://127.0.0.1:3000/api/health -UseBasicParsing
```

---

## 5. Rotate Default Passwords Immediately

1. Open `https://portal.yourdomain.com/login`.
2. Sign in as **Admin** (`admin` / `Admin@Pay2Fund2026`), go to **Audit Log & Security**, and set a strong unique admin password.
3. Sign in as **Mark Hinken** (`mark.hinken` / `Mark@Pay2Fund2026`) or reset his password from the Admin Console before sharing access.

---

## 6. Schedule Backups

Run manually or schedule via Windows Task Scheduler (daily):

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\backup-data.ps1
```

Backups are saved as compressed archives in `backups/` containing `data/db.json` and `data/session.key`.
