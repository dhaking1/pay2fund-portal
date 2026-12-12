# Pay2Fund Escort Services — Client Escrow & Refund Portal

A self-contained, blue-and-white custom banking and refund tracking web application built strictly inside this workspace with zero external runtime dependencies.

## Features Implemented

1. **Login-Only Entry (`/login`)**:
   - Username and password authentication only (no public self-registration).
   - Live balance overview is never exposed before signing in.
   - PBKDF2-SHA256 (100,000 iterations) password hashing, HMAC-SHA256 signed `HttpOnly` session cookies, and automatic brute-force lockout.

2. **Client Portal (`/`) — 3 Tabs**:
   - **Home — Live Balance Overview**:
     - Live auto-refreshing USD balance summary (`$26,200.00` initial total across 12 payments).
     - Assigned **Account Number** (`409281746350`, toggleable mask + copy) and **Routing Number** (`021000021`) for **Mark Hinken** (`Verified`).
     - Complete **Transaction History** right below containing all 12 USD payments (`$1,700`, `$1,000`, `$2,000`, `$2,500`, `$1,500`, `$1,500`, `$1,000`, `$1,000`, `$1,800`, `$1,200`, `$6,000`, `$5,000`).
   - **Request for Refund**:
     - Select individual payments or select all eligible transactions at once to request a refund (displays **Pending** and **Refer to refund manager** upon submission).
   - **Client Profile & Security**:
     - Displays the verified client profile and provides a validated **Change Password** form.

3. **Protected Admin Portal (`/admin`)**:
   - Strictly protected by `ADMIN` role RBAC.
   - Manage client refund requests (`Pending Review` → `Processing` → `Completed` / `Declined`), add new client payments, create/verify/disable client accounts, reset passwords, and inspect the immutable security/ledger audit trail.

## Running the Application

Start the server from the workspace root:

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

Then open `http://127.0.0.1:3000` in your browser.

## Default Seeded Credentials

- **Client Account (Mark Hinken)**:
  - Username: `mark.hinken`
  - Password: `mark1111`
- **Admin Account**:
  - Username: `admin`
  - Password: `Admin@Pay2Fund2026`

*(Change these passwords after first sign-in using the Security tab.)*

## Running Automated Tests

```powershell
powershell -ExecutionPolicy Bypass -File .\tests\run-tests.ps1
```
