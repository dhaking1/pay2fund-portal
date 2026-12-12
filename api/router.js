import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SESSION_COOKIE = "p2f_session";
const SESSION_TTL_SECONDS = 60 * 60; // 60 minutes in production
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const CURRENCY = "USD";
const REDIS_STATE_KEY = "pay2fund:db:v1";

let memoryState = null;

function getSecret() {
  const envSecret = process.env.SESSION_SECRET;
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash("sha256").update(envSecret).digest();
  }
  const seed = (process.env.VERCEL_PROJECT_ID || "pay2fund-local") + ":p2f-escort-2026";
  return crypto.createHash("sha256").update(seed).digest();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 32, "sha1");
  return `pbkdf2$100000$${salt.toString("base64")}$${hash.toString("base64")}`;
}

function verifyPassword(password, storedHash) {
  if (!password || !storedHash) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = parseInt(parts[1], 10);
  if (!Number.isFinite(iterations) || iterations < 10000) return false;
  try {
    const salt = Buffer.from(parts[2], "base64");
    const expected = Buffer.from(parts[3], "base64");
    const actual = crypto.pbkdf2Sync(password, salt, iterations, expected.length, "sha1");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function validatePasswordStrength(password) {
  if (!password || password.length < 8) {
    return "Password must be at least 8 characters long.";
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must include uppercase, lowercase, and numeric characters.";
  }
  return null;
}

function base64UrlEncode(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(str) {
  let s = str.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Buffer.from(s, "base64");
}

function signSession(payload) {
  const encodedPayload = base64UrlEncode(Buffer.from(JSON.stringify(payload), "utf8"));
  const sig = crypto.createHmac("sha256", getSecret()).update(encodedPayload).digest();
  return `${encodedPayload}.${base64UrlEncode(sig)}`;
}

function verifySession(token) {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot >= token.length - 1) return null;
  const encodedPayload = token.slice(0, dot);
  const encodedSig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac("sha256", getSecret()).update(encodedPayload).digest();
  let actualSig;
  try {
    actualSig = base64UrlDecode(encodedSig);
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }
  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8"));
    if (!payload || !payload.userId) return null;
    if (payload.expiresAtUnix <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function maskAccountNumber(acct) {
  if (!acct) return "••••";
  if (acct.length <= 4) return acct;
  return "•••• •••• " + acct.slice(-4);
}

function createSeedState() {
  const now = new Date().toISOString();
  const adminId = "usr_admin_001";
  const clientUserId = "usr_client_mh01";
  const amountsCents = [
    170000, 100000, 200000, 250000, 150000, 150000,
    100000, 100000, 180000, 120000, 600000, 500000
  ];
  const descriptions = [
    "Escrow Retainer Payment — Tranche 01",
    "Service Verification Fee — Tranche 02",
    "Managed Escort Service Deposit — Tranche 03",
    "Priority Protection Allocation — Tranche 04",
    "Escrow Settlement Installment — Tranche 05",
    "Account Custody Deposit — Tranche 06",
    "Service Extension Fee — Tranche 07",
    "Verification Clearance Payment — Tranche 08",
    "Escrow Reserve Top-Up — Tranche 09",
    "Compliance & Custody Fee — Tranche 10",
    "Executive Service Retainer — Tranche 11",
    "Final Escrow Balance Deposit — Tranche 12"
  ];
  const baseMs = Date.UTC(2026, 9, 14, 15, 30, 0);

  return {
    users: [
      {
        id: adminId,
        username: "admin",
        passwordHash: hashPassword(process.env.INITIAL_ADMIN_PASSWORD || "Admin@Pay2Fund2026"),
        role: "ADMIN",
        isActive: true,
        failedAttempts: 0,
        lockedUntilUtc: null,
        lastLoginUtc: null,
        createdAtUtc: now
      },
      {
        id: clientUserId,
        username: "mark.hinken",
        passwordHash: hashPassword(process.env.INITIAL_CLIENT_PASSWORD || "mark1111"),
        role: "CLIENT",
        isActive: true,
        failedAttempts: 0,
        lockedUntilUtc: null,
        lastLoginUtc: null,
        createdAtUtc: now
      }
    ],
    profiles: [
      {
        id: "prof_client_mh01",
        userId: clientUserId,
        clientCode: "P2F-CL-10482",
        fullName: "Mark Hinken",
        email: "",
        phone: "",
        verificationStatus: "VERIFIED",
        verifiedAtUtc: now,
        accountNumber: "409281746350",
        routingNumber: "021000021",
        payoutMethodLabel: "Escrow Checking (•••• 6350)",
        updatedAtUtc: now
      }
    ],
    payments: amountsCents.map((amt, i) => ({
      id: `pay_mh_${String(i + 1).padStart(2, "0")}`,
      clientId: clientUserId,
      referenceCode: `P2F-TXN-${1001 + i}`,
      serviceDescription: descriptions[i],
      amountCents: amt,
      paidAtUtc: new Date(baseMs + i * 4 * 86400000).toISOString(),
      status: "COMPLETED",
      createdByAdminId: adminId
    })),
    refundRequests: [],
    auditLogs: [
      {
        id: "aud_seed_001",
        actorUserId: adminId,
        actorUsername: "admin",
        action: "SYSTEM_SEED",
        targetType: "CLIENT",
        targetId: clientUserId,
        details: "Initialized Pay2Fund Escort Services ledger for Mark Hinken with 12 payments ($26,200.00).",
        ipAddress: "127.0.0.1",
        createdAtUtc: now
      }
    ]
  };
}

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (url && token) return { url: url.replace(/\/$/, ""), token };
  return null;
}

async function loadState() {
  const redis = getRedisConfig();
  if (redis) {
    try {
      const resp = await fetch(`${redis.url}/get/${encodeURIComponent(REDIS_STATE_KEY)}`, {
        headers: { Authorization: `Bearer ${redis.token}` }
      });
      if (resp.ok) {
        const body = await resp.json();
        if (body && body.result) {
          return JSON.parse(body.result);
        }
      }
    } catch (err) {
      console.error("Failed to read state from Upstash Redis:", err);
    }
    const seeded = createSeedState();
    await saveState(seeded);
    return seeded;
  }

  if (!memoryState) {
    memoryState = createSeedState();
  }
  return memoryState;
}

async function saveState(db) {
  const redis = getRedisConfig();
  if (redis) {
    const resp = await fetch(`${redis.url}/set/${encodeURIComponent(REDIS_STATE_KEY)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redis.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(JSON.stringify(db))
    });
    if (!resp.ok) {
      console.error("Failed to save state to Upstash Redis:", resp.status);
    }
    return;
  }
  memoryState = db;
}

function computeBalance(db, clientId) {
  let totalPaidCents = 0;
  let paymentCount = 0;
  for (const p of db.payments) {
    if (p.clientId === clientId && p.status === "COMPLETED") {
      totalPaidCents += Number(p.amountCents || 0);
      paymentCount++;
    }
  }

  let pendingRefundCents = 0;
  let totalRefundedCents = 0;
  let pendingRefundCount = 0;
  let completedRefundCount = 0;

  for (const r of db.refundRequests) {
    if (r.clientId === clientId) {
      if (r.status === "PENDING_REVIEW" || r.status === "PROCESSING") {
        pendingRefundCents += Number(r.amountCents || 0);
        pendingRefundCount++;
      } else if (r.status === "COMPLETED") {
        totalRefundedCents += Number(r.amountCents || 0);
        completedRefundCount++;
      }
    }
  }

  const availableBalanceCents = Math.max(0, totalPaidCents - totalRefundedCents);
  const eligibleForRefundCents = Math.max(0, totalPaidCents - totalRefundedCents - pendingRefundCents);

  return {
    totalPaidCents,
    pendingRefundCents,
    totalRefundedCents,
    availableBalanceCents,
    eligibleForRefundCents,
    paymentCount,
    pendingRefundCount,
    completedRefundCount
  };
}

function addAudit(db, actorUserId, actorUsername, action, targetType, targetId, details, ipAddress) {
  db.auditLogs.push({
    id: `aud_${crypto.randomBytes(5).toString("hex")}`,
    actorUserId,
    actorUsername,
    action,
    targetType,
    targetId,
    details,
    ipAddress: ipAddress || "127.0.0.1",
    createdAtUtc: new Date().toISOString()
  });
}

function securityHeaders(isHttps) {
  const headers = {
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  };
  if (isHttps) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  return headers;
}

function jsonResponse(status, payload, isHttps, setCookie) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    ...securityHeaders(isHttps)
  };
  if (setCookie) {
    headers["Set-Cookie"] = setCookie;
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function htmlResponse(fileName, isHttps) {
  const htmlPath = path.join(process.cwd(), "public", fileName);
  const html = fs.readFileSync(htmlPath, "utf8");
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...securityHeaders(isHttps)
    }
  });
}

function redirectResponse(location, isHttps) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      ...securityHeaders(isHttps)
    }
  });
}

function parseCookies(request) {
  const raw = request.headers.get("cookie") || "";
  const map = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
  }
  return map;
}

function buildSessionCookie(token, maxAgeSeconds, isHttps) {
  const secure = isHttps ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

function getClientIp(request) {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "127.0.0.1";
}

function isValidOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (!host) return false;
  try {
    const u = new URL(origin);
    return u.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

async function handleRequest(request) {
  const url = new URL(request.url);
  const reqPath = url.searchParams.get("__path") || url.pathname;
  const method = request.method.toUpperCase();
  const proto = request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  const isHttps = proto === "https" || Boolean(process.env.VERCEL);

  const cookies = parseCookies(request);
  const session = verifySession(cookies[SESSION_COOKIE]);
  const ip = getClientIp(request);

  try {
    // Page routes
    if (!reqPath.startsWith("/api/")) {
      if (reqPath === "/login" || reqPath === "/login.html") {
        if (session) return redirectResponse(session.role === "ADMIN" ? "/admin" : "/", isHttps);
        return htmlResponse("login.html", isHttps);
      }
      if (reqPath === "/admin" || reqPath === "/admin.html") {
        if (!session) return redirectResponse("/login", isHttps);
        if (session.role !== "ADMIN") return redirectResponse("/", isHttps);
        return htmlResponse("admin.html", isHttps);
      }
      if (reqPath === "/" || reqPath === "/index.html") {
        if (!session) return redirectResponse("/login", isHttps);
        if (session.role === "ADMIN") return redirectResponse("/admin", isHttps);
        return htmlResponse("index.html", isHttps);
      }
      return new Response("404 - Page Not Found", { status: 404, headers: securityHeaders(isHttps) });
    }

    // API routes
    if (method === "POST" && !isValidOrigin(request)) {
      return jsonResponse(403, { ok: false, error: "Cross-origin request blocked." }, isHttps);
    }

    const lowerPath = reqPath.toLowerCase();

    if (method === "GET" && lowerPath === "/api/health") {
      return jsonResponse(
        200,
        {
          ok: true,
          appName: "Pay2Fund Escort Services",
          environment: process.env.VERCEL_ENV || "production",
          persistentStore: Boolean(getRedisConfig())
        },
        isHttps
      );
    }

    if (method === "GET" && lowerPath === "/api/auth/me") {
      if (!session) return jsonResponse(401, { ok: false, error: "Not authenticated." }, isHttps);
      return jsonResponse(
        200,
        { ok: true, user: { id: session.userId, username: session.username, role: session.role } },
        isHttps
      );
    }

    if (method === "POST" && lowerPath === "/api/auth/logout") {
      if (session) {
        const db = await loadState();
        addAudit(db, session.userId, session.username, "LOGOUT", "USER", session.userId, "Signed out.", ip);
        await saveState(db);
      }
      return jsonResponse(200, { ok: true }, isHttps, buildSessionCookie("", 0, isHttps));
    }

    const body = method === "POST" ? await request.json().catch(() => ({})) : {};

    if (method === "POST" && lowerPath === "/api/auth/login") {
      const cleanUser = String(body.username || "").trim().toLowerCase();
      const cleanPass = String(body.password || "");
      if (!cleanUser || !cleanPass) {
        return jsonResponse(400, { ok: false, error: "Username and password are required." }, isHttps);
      }

      const db = await loadState();
      const user = db.users.find((u) => (u.username || "").toLowerCase() === cleanUser);
      const nowUtc = new Date().toISOString();

      if (!user) {
        addAudit(db, "anonymous", cleanUser, "LOGIN_FAILED", "AUTH", cleanUser, "Invalid credentials.", ip);
        await saveState(db);
        return jsonResponse(401, { ok: false, error: "Invalid username or password." }, isHttps);
      }

      if (!user.isActive) {
        addAudit(db, user.id, user.username, "LOGIN_BLOCKED_INACTIVE", "USER", user.id, "Inactive account login attempt.", ip);
        await saveState(db);
        return jsonResponse(403, { ok: false, error: "This account is currently disabled. Contact support." }, isHttps);
      }

      if (user.lockedUntilUtc && Date.parse(user.lockedUntilUtc) > Date.now()) {
        addAudit(db, user.id, user.username, "LOGIN_BLOCKED_LOCKED", "USER", user.id, "Account temporarily locked.", ip);
        await saveState(db);
        return jsonResponse(423, { ok: false, error: "Account temporarily locked due to repeated failed sign-in attempts." }, isHttps);
      }

      if (!verifyPassword(cleanPass, user.passwordHash)) {
        user.failedAttempts = (user.failedAttempts || 0) + 1;
        if (user.failedAttempts >= MAX_FAILED_ATTEMPTS) {
          user.lockedUntilUtc = new Date(Date.now() + LOCKOUT_MINUTES * 60000).toISOString();
        }
        addAudit(db, user.id, user.username, "LOGIN_FAILED", "USER", user.id, `Bad password attempt #${user.failedAttempts}`, ip);
        await saveState(db);
        return jsonResponse(401, { ok: false, error: "Invalid username or password." }, isHttps);
      }

      user.failedAttempts = 0;
      user.lockedUntilUtc = null;
      user.lastLoginUtc = nowUtc;

      const token = signSession({
        userId: user.id,
        username: user.username,
        role: user.role,
        expiresAtUnix: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
        nonce: crypto.randomBytes(12).toString("hex")
      });

      addAudit(db, user.id, user.username, "LOGIN_SUCCESS", "USER", user.id, "Signed in successfully.", ip);
      await saveState(db);

      return jsonResponse(
        200,
        {
          ok: true,
          data: {
            user: { id: user.id, username: user.username, role: user.role },
            redirectTo: user.role === "ADMIN" ? "/admin" : "/"
          }
        },
        isHttps,
        buildSessionCookie(token, SESSION_TTL_SECONDS, isHttps)
      );
    }

    // Client endpoints
    if (lowerPath.startsWith("/api/client/")) {
      if (!session) return jsonResponse(401, { ok: false, error: "Authentication required." }, isHttps);
      if (session.role !== "CLIENT") return jsonResponse(403, { ok: false, error: "Client access only." }, isHttps);

      const db = await loadState();
      const user = db.users.find((u) => u.id === session.userId);
      const profile = db.profiles.find((p) => p.userId === session.userId);
      if (!user || !profile) return jsonResponse(404, { ok: false, error: "Client profile not found." }, isHttps);

      if (method === "GET" && lowerPath === "/api/client/overview") {
        const balance = computeBalance(db, session.userId);
        const payments = db.payments
          .filter((p) => p.clientId === session.userId)
          .sort((a, b) => String(b.paidAtUtc).localeCompare(String(a.paidAtUtc)));

        const transactions = payments.map((p) => {
          const linked = db.refundRequests
            .filter((r) => r.paymentId === p.id && r.clientId === session.userId)
            .sort((a, b) => String(b.requestedAtUtc).localeCompare(String(a.requestedAtUtc)))[0];
          return {
            id: p.id,
            referenceCode: p.referenceCode,
            serviceDescription: p.serviceDescription,
            amountCents: p.amountCents,
            paidAtUtc: p.paidAtUtc,
            status: p.status,
            refundStatus: linked ? linked.status : "NONE",
            refundRequestId: linked ? linked.id : null
          };
        });

        return jsonResponse(
          200,
          {
            ok: true,
            data: {
              serverTimeUtc: new Date().toISOString(),
              currency: CURRENCY,
              client: {
                userId: user.id,
                username: user.username,
                clientCode: profile.clientCode,
                fullName: profile.fullName,
                verificationStatus: profile.verificationStatus,
                accountNumber: profile.accountNumber,
                accountNumberMasked: maskAccountNumber(profile.accountNumber),
                routingNumber: profile.routingNumber,
                payoutMethodLabel: profile.payoutMethodLabel,
                lastLoginUtc: user.lastLoginUtc
              },
              balance,
              transactions
            }
          },
          isHttps
        );
      }

      if (method === "GET" && lowerPath === "/api/client/refunds") {
        const balance = computeBalance(db, session.userId);
        const payments = db.payments
          .filter((p) => p.clientId === session.userId && p.status === "COMPLETED")
          .sort((a, b) => String(b.paidAtUtc).localeCompare(String(a.paidAtUtc)))
          .map((p) => {
            const active = db.refundRequests.find(
              (r) =>
                r.paymentId === p.id &&
                r.clientId === session.userId &&
                (r.status === "PENDING_REVIEW" || r.status === "PROCESSING" || r.status === "COMPLETED")
            );
            return {
              id: p.id,
              referenceCode: p.referenceCode,
              serviceDescription: p.serviceDescription,
              amountCents: p.amountCents,
              paidAtUtc: p.paidAtUtc,
              eligible: !active,
              refundStatus: active ? active.status : "ELIGIBLE"
            };
          });

        const refundRequests = db.refundRequests
          .filter((r) => r.clientId === session.userId)
          .sort((a, b) => String(b.requestedAtUtc).localeCompare(String(a.requestedAtUtc)));

        return jsonResponse(
          200,
          {
            ok: true,
            data: {
              currency: CURRENCY,
              payoutDestination: `${profile.payoutMethodLabel} (Acct ${maskAccountNumber(profile.accountNumber)} / Routing ${profile.routingNumber})`,
              balance,
              payments,
              refundRequests
            }
          },
          isHttps
        );
      }

      if (method === "POST" && lowerPath === "/api/client/refunds") {
        const rawIds = Array.isArray(body.paymentIds) ? body.paymentIds.map((x) => String(x)) : [];
        const uniqueIds = [...new Set(rawIds)];
        if (uniqueIds.length === 0) {
          return jsonResponse(400, { ok: false, error: "Please select at least one payment to request a refund." }, isHttps);
        }
        const reason = String(body.reason || "").trim();
        if (!reason) {
          return jsonResponse(400, { ok: false, error: "Please provide a refund reason." }, isHttps);
        }
        const notes = String(body.notes || "").trim();

        const selectedPayments = [];
        for (const pid of uniqueIds) {
          const payment = db.payments.find((p) => p.id === pid && p.clientId === session.userId && p.status === "COMPLETED");
          if (!payment) {
            return jsonResponse(400, { ok: false, error: "One or more selected payments were not found or are ineligible." }, isHttps);
          }
          const already = db.refundRequests.find(
            (r) =>
              r.paymentId === pid &&
              r.clientId === session.userId &&
              (r.status === "PENDING_REVIEW" || r.status === "PROCESSING" || r.status === "COMPLETED")
          );
          if (already) {
            return jsonResponse(409, { ok: false, error: `Refund already requested or completed for payment ${payment.referenceCode}.` }, isHttps);
          }
          selectedPayments.push(payment);
        }

        const nowUtc = new Date().toISOString();
        const stamp = nowUtc.slice(2, 10).replace(/-/g, "");
        const destination = `${profile.payoutMethodLabel} • Routing ${profile.routingNumber}`;
        const created = [];

        for (const p of selectedPayments) {
          const req = {
            id: `ref_${crypto.randomBytes(5).toString("hex")}`,
            clientId: session.userId,
            paymentId: p.id,
            referenceCode: `P2F-REF-${stamp}-${101 + db.refundRequests.length}`,
            amountCents: p.amountCents,
            reason,
            notes,
            payoutDestination: destination,
            status: "PENDING_REVIEW",
            adminNotes: "",
            requestedAtUtc: nowUtc,
            updatedAtUtc: nowUtc,
            processedByAdminId: null
          };
          db.refundRequests.push(req);
          created.push(req);
        }

        addAudit(
          db,
          session.userId,
          session.username,
          "REFUND_REQUESTED",
          "REFUND",
          created.map((r) => r.id).join(","),
          `Requested refund for ${created.length} payment(s): ${reason}`,
          ip
        );
        await saveState(db);

        return jsonResponse(
          201,
          { ok: true, data: { created, balance: computeBalance(db, session.userId) } },
          isHttps
        );
      }

      if (method === "GET" && lowerPath === "/api/client/profile") {
        return jsonResponse(
          200,
          {
            ok: true,
            data: {
              username: user.username,
              role: user.role,
              isActive: user.isActive,
              lastLoginUtc: user.lastLoginUtc,
              createdAtUtc: user.createdAtUtc,
              profile
            }
          },
          isHttps
        );
      }

      if (method === "POST" && lowerPath === "/api/client/change-password") {
        const curr = String(body.currentPassword || "");
        const next = String(body.newPassword || "");
        const conf = String(body.confirmPassword || "");
        if (!curr || !next) return jsonResponse(400, { ok: false, error: "Current password and new password are required." }, isHttps);
        if (next !== conf) return jsonResponse(400, { ok: false, error: "New password and confirmation do not match." }, isHttps);
        const strengthErr = validatePasswordStrength(next);
        if (strengthErr) return jsonResponse(400, { ok: false, error: strengthErr }, isHttps);
        if (!verifyPassword(curr, user.passwordHash)) {
          addAudit(db, user.id, user.username, "PASSWORD_CHANGE_FAILED", "USER", user.id, "Current password mismatch.", ip);
          await saveState(db);
          return jsonResponse(401, { ok: false, error: "Current password is incorrect." }, isHttps);
        }
        if (curr === next) return jsonResponse(400, { ok: false, error: "New password must differ from current password." }, isHttps);

        user.passwordHash = hashPassword(next);
        addAudit(db, user.id, user.username, "PASSWORD_CHANGED", "USER", user.id, "User updated account password.", ip);
        await saveState(db);
        return jsonResponse(200, { ok: true, data: { message: "Password updated successfully." } }, isHttps);
      }
    }

    // Admin endpoints
    if (lowerPath.startsWith("/api/admin/")) {
      if (!session) return jsonResponse(401, { ok: false, error: "Authentication required." }, isHttps);
      if (session.role !== "ADMIN") return jsonResponse(403, { ok: false, error: "Administrator privileges required." }, isHttps);

      const db = await loadState();

      if (method === "GET" && lowerPath === "/api/admin/dashboard") {
        const clientUsers = db.users.filter((u) => u.role === "CLIENT");
        let totalEscrowPaidCents = 0;
        let totalPendingRefundsCents = 0;
        let totalCompletedRefundsCents = 0;

        const clients = clientUsers.map((u) => {
          const p = db.profiles.find((prof) => prof.userId === u.id) || null;
          const bal = computeBalance(db, u.id);
          totalEscrowPaidCents += bal.totalPaidCents;
          totalPendingRefundsCents += bal.pendingRefundCents;
          totalCompletedRefundsCents += bal.totalRefundedCents;
          return {
            userId: u.id,
            username: u.username,
            isActive: u.isActive,
            isLocked: Boolean(u.lockedUntilUtc),
            lastLoginUtc: u.lastLoginUtc,
            profile: p,
            balance: bal
          };
        });

        const refundRequests = [...db.refundRequests]
          .sort((a, b) => String(b.requestedAtUtc).localeCompare(String(a.requestedAtUtc)))
          .map((r) => {
            const cp = db.profiles.find((prof) => prof.userId === r.clientId);
            const pay = db.payments.find((pm) => pm.id === r.paymentId);
            return {
              ...r,
              clientName: cp ? cp.fullName : r.clientId,
              paymentRef: pay ? pay.referenceCode : r.paymentId
            };
          });

        const payments = [...db.payments]
          .sort((a, b) => String(b.paidAtUtc).localeCompare(String(a.paidAtUtc)))
          .map((p) => {
            const cp = db.profiles.find((prof) => prof.userId === p.clientId);
            return { ...p, clientName: cp ? cp.fullName : p.clientId };
          });

        const auditLogs = [...db.auditLogs]
          .sort((a, b) => String(b.createdAtUtc).localeCompare(String(a.createdAtUtc)))
          .slice(0, 50);

        return jsonResponse(
          200,
          {
            ok: true,
            data: {
              currency: CURRENCY,
              kpis: {
                totalClients: clientUsers.length,
                totalEscrowPaidCents,
                totalPendingRefundsCents,
                totalCompletedRefundsCents,
                pendingRefundRequestCount: db.refundRequests.filter(
                  (r) => r.status === "PENDING_REVIEW" || r.status === "PROCESSING"
                ).length
              },
              clients,
              refundRequests,
              payments,
              auditLogs
            }
          },
          isHttps
        );
      }

      if (method === "POST" && lowerPath === "/api/admin/clients") {
        const cleanUsername = String(body.username || "").trim().toLowerCase();
        const cleanName = String(body.fullName || "").trim();
        const pw = String(body.password || "");
        if (!cleanUsername || !cleanName) return jsonResponse(400, { ok: false, error: "Username and full name are required." }, isHttps);
        const strengthErr = validatePasswordStrength(pw);
        if (strengthErr) return jsonResponse(400, { ok: false, error: strengthErr }, isHttps);
        if (db.users.some((u) => (u.username || "").toLowerCase() === cleanUsername)) {
          return jsonResponse(409, { ok: false, error: "Username already exists." }, isHttps);
        }

        const nowUtc = new Date().toISOString();
        const userId = `usr_client_${crypto.randomBytes(4).toString("hex")}`;
        const acct =
          String(body.accountNumber || "").trim() ||
          `4092${String(Math.floor(10000000 + Math.random() * 89999999))}`;
        const routing = String(body.routingNumber || "").trim() || "021000021";
        const verStatus = body.verificationStatus === "PENDING" ? "PENDING" : "VERIFIED";

        db.users.push({
          id: userId,
          username: cleanUsername,
          passwordHash: hashPassword(pw),
          role: "CLIENT",
          isActive: true,
          failedAttempts: 0,
          lockedUntilUtc: null,
          lastLoginUtc: null,
          createdAtUtc: nowUtc
        });

        const profile = {
          id: `prof_${crypto.randomBytes(4).toString("hex")}`,
          userId,
          clientCode: `P2F-CL-${10483 + db.profiles.length}`,
          fullName: cleanName,
          email: String(body.email || "").trim(),
          phone: String(body.phone || "").trim(),
          verificationStatus: verStatus,
          verifiedAtUtc: verStatus === "VERIFIED" ? nowUtc : null,
          accountNumber: acct,
          routingNumber: routing,
          payoutMethodLabel: `Escrow Checking (${maskAccountNumber(acct)})`,
          updatedAtUtc: nowUtc
        };
        db.profiles.push(profile);
        addAudit(db, session.userId, session.username, "ADMIN_CREATE_CLIENT", "CLIENT", userId, `Created client account for ${cleanName} (${cleanUsername}).`, ip);
        await saveState(db);
        return jsonResponse(201, { ok: true, data: { userId, profile } }, isHttps);
      }

      if (method === "POST" && lowerPath === "/api/admin/clients/status") {
        const user = db.users.find((u) => u.id === body.clientUserId && u.role === "CLIENT");
        const profile = db.profiles.find((p) => p.userId === body.clientUserId);
        if (!user || !profile) return jsonResponse(404, { ok: false, error: "Client not found." }, isHttps);
        if (typeof body.isActive === "boolean") {
          user.isActive = body.isActive;
          if (body.isActive) {
            user.failedAttempts = 0;
            user.lockedUntilUtc = null;
          }
        }
        if (body.verificationStatus) {
          if (body.verificationStatus !== "VERIFIED" && body.verificationStatus !== "PENDING") {
            return jsonResponse(400, { ok: false, error: "Invalid verification status." }, isHttps);
          }
          profile.verificationStatus = body.verificationStatus;
          profile.verifiedAtUtc = body.verificationStatus === "VERIFIED" ? new Date().toISOString() : null;
          profile.updatedAtUtc = new Date().toISOString();
        }
        addAudit(db, session.userId, session.username, "ADMIN_UPDATE_CLIENT", "CLIENT", user.id, `Updated active=${user.isActive}, verification=${profile.verificationStatus}`, ip);
        await saveState(db);
        return jsonResponse(200, { ok: true, data: { isActive: user.isActive, verificationStatus: profile.verificationStatus } }, isHttps);
      }

      if (method === "POST" && lowerPath === "/api/admin/clients/reset-password") {
        const strengthErr = validatePasswordStrength(String(body.newPassword || ""));
        if (strengthErr) return jsonResponse(400, { ok: false, error: strengthErr }, isHttps);
        const user = db.users.find((u) => u.id === body.clientUserId && u.role === "CLIENT");
        if (!user) return jsonResponse(404, { ok: false, error: "Client not found." }, isHttps);
        user.passwordHash = hashPassword(String(body.newPassword));
        user.failedAttempts = 0;
        user.lockedUntilUtc = null;
        addAudit(db, session.userId, session.username, "ADMIN_RESET_PASSWORD", "CLIENT", user.id, `Admin reset password for ${user.username}`, ip);
        await saveState(db);
        return jsonResponse(200, { ok: true, data: { message: "Client password reset." } }, isHttps);
      }

      if (method === "POST" && lowerPath === "/api/admin/payments") {
        const amountCents = Number(body.amountCents || 0);
        const desc = String(body.serviceDescription || "").trim();
        if (!Number.isFinite(amountCents) || amountCents <= 0) return jsonResponse(400, { ok: false, error: "Payment amount must be greater than zero." }, isHttps);
        if (!desc) return jsonResponse(400, { ok: false, error: "Service description is required." }, isHttps);
        const client = db.users.find((u) => u.id === body.clientUserId && u.role === "CLIENT");
        if (!client) return jsonResponse(404, { ok: false, error: "Client not found." }, isHttps);

        const payment = {
          id: `pay_${crypto.randomBytes(5).toString("hex")}`,
          clientId: client.id,
          referenceCode: `P2F-TXN-${1001 + db.payments.length}`,
          serviceDescription: desc,
          amountCents: Math.round(amountCents),
          paidAtUtc: new Date().toISOString(),
          status: "COMPLETED",
          createdByAdminId: session.userId
        };
        db.payments.push(payment);
        addAudit(db, session.userId, session.username, "ADMIN_ADD_PAYMENT", "PAYMENT", payment.id, `Added $${(payment.amountCents / 100).toFixed(2)} payment for ${client.username}`, ip);
        await saveState(db);
        return jsonResponse(201, { ok: true, data: { payment, balance: computeBalance(db, client.id) } }, isHttps);
      }

      if (method === "POST" && lowerPath === "/api/admin/refunds/update") {
        const allowed = ["PENDING_REVIEW", "PROCESSING", "COMPLETED", "DECLINED"];
        if (!allowed.includes(body.status)) return jsonResponse(400, { ok: false, error: "Invalid refund status." }, isHttps);
        const req = db.refundRequests.find((r) => r.id === body.refundId);
        if (!req) return jsonResponse(404, { ok: false, error: "Refund request not found." }, isHttps);
        const prev = req.status;
        req.status = body.status;
        req.adminNotes = String(body.adminNotes || "").trim();
        req.updatedAtUtc = new Date().toISOString();
        req.processedByAdminId = session.userId;
        addAudit(db, session.userId, session.username, "ADMIN_UPDATE_REFUND", "REFUND", req.id, `Refund ${req.referenceCode} status ${prev} -> ${req.status}`, ip);
        await saveState(db);
        return jsonResponse(200, { ok: true, data: { refundRequest: req } }, isHttps);
      }

      if (method === "POST" && lowerPath === "/api/admin/refunds/reset") {
        const targetClient = String(body.clientUserId || "").trim();
        let removedCount = 0;
        if (!targetClient) {
          removedCount = db.refundRequests.length;
          db.refundRequests = [];
        } else {
          const before = db.refundRequests.length;
          db.refundRequests = db.refundRequests.filter((r) => r.clientId !== targetClient);
          removedCount = before - db.refundRequests.length;
        }
        addAudit(db, session.userId, session.username, "ADMIN_RESET_REFUNDS", "REFUND", targetClient || "ALL", `Cleared ${removedCount} refund request(s).`, ip);
        await saveState(db);
        return jsonResponse(200, { ok: true, data: { removedCount } }, isHttps);
      }

      if (method === "POST" && lowerPath === "/api/admin/change-password") {
        const curr = String(body.currentPassword || "");
        const next = String(body.newPassword || "");
        const conf = String(body.confirmPassword || "");
        const adminUser = db.users.find((u) => u.id === session.userId);
        if (!adminUser) return jsonResponse(404, { ok: false, error: "User not found." }, isHttps);
        if (!curr || !next) return jsonResponse(400, { ok: false, error: "Current password and new password are required." }, isHttps);
        if (next !== conf) return jsonResponse(400, { ok: false, error: "New password and confirmation do not match." }, isHttps);
        const strengthErr = validatePasswordStrength(next);
        if (strengthErr) return jsonResponse(400, { ok: false, error: strengthErr }, isHttps);
        if (!verifyPassword(curr, adminUser.passwordHash)) {
          return jsonResponse(401, { ok: false, error: "Current password is incorrect." }, isHttps);
        }
        adminUser.passwordHash = hashPassword(next);
        addAudit(db, adminUser.id, adminUser.username, "PASSWORD_CHANGED", "USER", adminUser.id, "Admin updated account password.", ip);
        await saveState(db);
        return jsonResponse(200, { ok: true, data: { message: "Password updated successfully." } }, isHttps);
      }
    }

    return jsonResponse(404, { ok: false, error: "API endpoint not found." }, isHttps);
  } catch (err) {
    console.error("Unhandled Pay2Fund Vercel error:", err);
    return jsonResponse(500, { ok: false, error: "Internal server error." }, isHttps);
  }
}

export async function GET(request) {
  return handleRequest(request);
}

export async function POST(request) {
  return handleRequest(request);
}
