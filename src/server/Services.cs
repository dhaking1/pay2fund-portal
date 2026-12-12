using System;
using System.Collections.Generic;
using System.Linq;

namespace Pay2Fund
{
    public class ServiceResult
    {
        public int StatusCode { get; set; }
        public bool Ok { get; set; }
        public string Error { get; set; }
        public object Data { get; set; }

        public static ServiceResult Success(object data, int statusCode)
        {
            return new ServiceResult
            {
                StatusCode = statusCode,
                Ok = true,
                Error = null,
                Data = data
            };
        }

        public static ServiceResult Fail(string error, int statusCode)
        {
            return new ServiceResult
            {
                StatusCode = statusCode,
                Ok = false,
                Error = error,
                Data = null
            };
        }
    }

    public class BalanceSummary
    {
        public long totalPaidCents { get; set; }
        public long pendingRefundCents { get; set; }
        public long totalRefundedCents { get; set; }
        public long availableBalanceCents { get; set; }
        public long eligibleForRefundCents { get; set; }
        public int paymentCount { get; set; }
        public int pendingRefundCount { get; set; }
        public int completedRefundCount { get; set; }
    }

    public class PortalServices
    {
        private readonly JsonStore _store;
        private readonly AppConfig _config;
        private readonly byte[] _secret;

        public PortalServices(JsonStore store, AppConfig config, byte[] secret)
        {
            _store = store;
            _config = config;
            _secret = secret;
        }

        public BalanceSummary ComputeBalance(DatabaseState db, string clientId)
        {
            long totalPaid = 0L;
            int payCount = 0;
            for (int i = 0; i < db.payments.Count; i++)
            {
                PaymentRecord p = db.payments[i];
                if (p.clientId == clientId && p.status == "COMPLETED")
                {
                    totalPaid += p.amountCents;
                    payCount++;
                }
            }

            long pendingRefund = 0L;
            long totalRefunded = 0L;
            int pendingCount = 0;
            int completedCount = 0;
            for (int i = 0; i < db.refundRequests.Count; i++)
            {
                RefundRequestRecord r = db.refundRequests[i];
                if (r.clientId == clientId)
                {
                    if (r.status == "PENDING_REVIEW" || r.status == "PROCESSING")
                    {
                        pendingRefund += r.amountCents;
                        pendingCount++;
                    }
                    else if (r.status == "COMPLETED")
                    {
                        totalRefunded += r.amountCents;
                        completedCount++;
                    }
                }
            }

            long available = totalPaid - totalRefunded;
            if (available < 0L) available = 0L;

            long eligible = totalPaid - totalRefunded - pendingRefund;
            if (eligible < 0L) eligible = 0L;

            return new BalanceSummary
            {
                totalPaidCents = totalPaid,
                pendingRefundCents = pendingRefund,
                totalRefundedCents = totalRefunded,
                availableBalanceCents = available,
                eligibleForRefundCents = eligible,
                paymentCount = payCount,
                pendingRefundCount = pendingCount,
                completedRefundCount = completedCount
            };
        }

        public ServiceResult Login(string username, string password, string ipAddress, out string sessionToken)
        {
            sessionToken = null;
            string cleanUser = (username ?? "").Trim().ToLowerInvariant();
            string cleanPass = password ?? "";

            if (string.IsNullOrEmpty(cleanUser) || string.IsNullOrEmpty(cleanPass))
            {
                return ServiceResult.Fail("Username and password are required.", 400);
            }

            string capturedToken = null;
            ServiceResult result = _store.Write(delegate(DatabaseState db)
            {
                UserRecord user = db.users.FirstOrDefault(delegate(UserRecord u)
                {
                    return (u.username ?? "").ToLowerInvariant() == cleanUser;
                });

                string nowUtc = DateTime.UtcNow.ToString("o");

                if (user == null)
                {
                    AddAudit(db, "anonymous", cleanUser, "LOGIN_FAILED", "AUTH", cleanUser, "Invalid credentials.", ipAddress);
                    return ServiceResult.Fail("Invalid username or password.", 401);
                }

                if (!user.isActive)
                {
                    AddAudit(db, user.id, user.username, "LOGIN_BLOCKED_INACTIVE", "USER", user.id, "Inactive account login attempt.", ipAddress);
                    return ServiceResult.Fail("This account is currently disabled. Contact support.", 403);
                }

                if (!string.IsNullOrEmpty(user.lockedUntilUtc))
                {
                    DateTime lockedUntil;
                    if (DateTime.TryParse(user.lockedUntilUtc, out lockedUntil) && lockedUntil.ToUniversalTime() > DateTime.UtcNow)
                    {
                        AddAudit(db, user.id, user.username, "LOGIN_BLOCKED_LOCKED", "USER", user.id, "Account temporarily locked.", ipAddress);
                        return ServiceResult.Fail("Account temporarily locked due to repeated failed sign-in attempts. Please try again later.", 423);
                    }
                    else
                    {
                        user.lockedUntilUtc = null;
                        user.failedAttempts = 0;
                    }
                }

                if (!SecurityService.VerifyPassword(cleanPass, user.passwordHash))
                {
                    user.failedAttempts = user.failedAttempts + 1;
                    if (user.failedAttempts >= _config.maxFailedLoginAttempts)
                    {
                        user.lockedUntilUtc = DateTime.UtcNow.AddMinutes(_config.lockoutMinutes).ToString("o");
                    }
                    AddAudit(db, user.id, user.username, "LOGIN_FAILED", "USER", user.id, "Bad password attempt #" + user.failedAttempts, ipAddress);
                    return ServiceResult.Fail("Invalid username or password.", 401);
                }

                user.failedAttempts = 0;
                user.lockedUntilUtc = null;
                user.lastLoginUtc = nowUtc;

                SessionPayload payload = new SessionPayload
                {
                    userId = user.id,
                    username = user.username,
                    role = user.role,
                    expiresAtUnix = SecurityService.GetUnixTimestamp() + (_config.sessionTtlMinutes * 60),
                    nonce = SecurityService.GenerateNonce()
                };
                capturedToken = SecurityService.SignSession(payload, _secret);

                AddAudit(db, user.id, user.username, "LOGIN_SUCCESS", "USER", user.id, "Signed in successfully.", ipAddress);

                Dictionary<string, object> data = new Dictionary<string, object>();
                data["user"] = new Dictionary<string, object>
                {
                    { "id", user.id },
                    { "username", user.username },
                    { "role", user.role }
                };
                data["redirectTo"] = user.role == "ADMIN" ? "/admin" : "/";
                return ServiceResult.Success(data, 200);
            });

            sessionToken = capturedToken;
            return result;
        }

        public void RecordLogout(SessionPayload session, string ipAddress)
        {
            if (session == null) return;
            _store.WriteAction(delegate(DatabaseState db)
            {
                AddAudit(db, session.userId, session.username, "LOGOUT", "USER", session.userId, "Signed out.", ipAddress);
            });
        }

        public ServiceResult GetClientOverview(string clientId)
        {
            return _store.Read(delegate(DatabaseState db)
            {
                UserRecord user = db.users.FirstOrDefault(delegate(UserRecord u) { return u.id == clientId; });
                ClientProfileRecord profile = db.profiles.FirstOrDefault(delegate(ClientProfileRecord p) { return p.userId == clientId; });
                if (user == null || profile == null)
                {
                    return ServiceResult.Fail("Client profile not found.", 404);
                }

                BalanceSummary balance = ComputeBalance(db, clientId);

                List<PaymentRecord> payments = db.payments
                    .Where(delegate(PaymentRecord p) { return p.clientId == clientId; })
                    .OrderByDescending(delegate(PaymentRecord p) { return p.paidAtUtc; })
                    .ToList();

                List<Dictionary<string, object>> txnRows = new List<Dictionary<string, object>>();
                for (int i = 0; i < payments.Count; i++)
                {
                    PaymentRecord p = payments[i];
                    RefundRequestRecord linkedRefund = db.refundRequests
                        .Where(delegate(RefundRequestRecord r) { return r.paymentId == p.id && r.clientId == clientId; })
                        .OrderByDescending(delegate(RefundRequestRecord r) { return r.requestedAtUtc; })
                        .FirstOrDefault();

                    Dictionary<string, object> row = new Dictionary<string, object>();
                    row["id"] = p.id;
                    row["referenceCode"] = p.referenceCode;
                    row["serviceDescription"] = p.serviceDescription;
                    row["amountCents"] = p.amountCents;
                    row["paidAtUtc"] = p.paidAtUtc;
                    row["status"] = p.status;
                    row["refundStatus"] = linkedRefund != null ? linkedRefund.status : "NONE";
                    row["refundRequestId"] = linkedRefund != null ? linkedRefund.id : null;
                    txnRows.Add(row);
                }

                Dictionary<string, object> data = new Dictionary<string, object>();
                data["serverTimeUtc"] = DateTime.UtcNow.ToString("o");
                data["currency"] = _config.currency;
                data["client"] = new Dictionary<string, object>
                {
                    { "userId", user.id },
                    { "username", user.username },
                    { "clientCode", profile.clientCode },
                    { "fullName", profile.fullName },
                    { "verificationStatus", profile.verificationStatus },
                    { "accountNumber", profile.accountNumber },
                    { "accountNumberMasked", SecurityService.MaskAccountNumber(profile.accountNumber) },
                    { "routingNumber", profile.routingNumber },
                    { "payoutMethodLabel", profile.payoutMethodLabel },
                    { "lastLoginUtc", user.lastLoginUtc }
                };
                data["balance"] = balance;
                data["transactions"] = txnRows;
                return ServiceResult.Success(data, 200);
            });
        }

        public ServiceResult GetClientRefunds(string clientId)
        {
            return _store.Read(delegate(DatabaseState db)
            {
                ClientProfileRecord profile = db.profiles.FirstOrDefault(delegate(ClientProfileRecord p) { return p.userId == clientId; });
                if (profile == null)
                {
                    return ServiceResult.Fail("Client profile not found.", 404);
                }

                BalanceSummary balance = ComputeBalance(db, clientId);

                List<PaymentRecord> payments = db.payments
                    .Where(delegate(PaymentRecord p) { return p.clientId == clientId && p.status == "COMPLETED"; })
                    .OrderByDescending(delegate(PaymentRecord p) { return p.paidAtUtc; })
                    .ToList();

                List<Dictionary<string, object>> paymentOptions = new List<Dictionary<string, object>>();
                for (int i = 0; i < payments.Count; i++)
                {
                    PaymentRecord p = payments[i];
                    RefundRequestRecord activeRefund = db.refundRequests.FirstOrDefault(delegate(RefundRequestRecord r)
                    {
                        return r.paymentId == p.id && r.clientId == clientId &&
                               (r.status == "PENDING_REVIEW" || r.status == "PROCESSING" || r.status == "COMPLETED");
                    });

                    Dictionary<string, object> opt = new Dictionary<string, object>();
                    opt["id"] = p.id;
                    opt["referenceCode"] = p.referenceCode;
                    opt["serviceDescription"] = p.serviceDescription;
                    opt["amountCents"] = p.amountCents;
                    opt["paidAtUtc"] = p.paidAtUtc;
                    opt["eligible"] = (activeRefund == null);
                    opt["refundStatus"] = activeRefund != null ? activeRefund.status : "ELIGIBLE";
                    paymentOptions.Add(opt);
                }

                List<RefundRequestRecord> requests = db.refundRequests
                    .Where(delegate(RefundRequestRecord r) { return r.clientId == clientId; })
                    .OrderByDescending(delegate(RefundRequestRecord r) { return r.requestedAtUtc; })
                    .ToList();

                Dictionary<string, object> data = new Dictionary<string, object>();
                data["currency"] = _config.currency;
                data["payoutDestination"] = profile.payoutMethodLabel + " (Acct " + SecurityService.MaskAccountNumber(profile.accountNumber) + " / Routing " + profile.routingNumber + ")";
                data["balance"] = balance;
                data["payments"] = paymentOptions;
                data["refundRequests"] = requests;
                return ServiceResult.Success(data, 200);
            });
        }

        public ServiceResult SubmitRefundRequests(string clientId, string clientUsername, List<string> paymentIds, string reason, string notes, string ipAddress)
        {
            if (paymentIds == null || paymentIds.Count == 0)
            {
                return ServiceResult.Fail("Please select at least one payment to request a refund.", 400);
            }

            string cleanReason = (reason ?? "").Trim();
            if (string.IsNullOrEmpty(cleanReason))
            {
                return ServiceResult.Fail("Please provide a refund reason.", 400);
            }

            string cleanNotes = (notes ?? "").Trim();
            List<string> uniqueIds = paymentIds.Distinct().ToList();

            return _store.Write(delegate(DatabaseState db)
            {
                ClientProfileRecord profile = db.profiles.FirstOrDefault(delegate(ClientProfileRecord p) { return p.userId == clientId; });
                if (profile == null)
                {
                    return ServiceResult.Fail("Client profile not found.", 404);
                }

                List<PaymentRecord> selectedPayments = new List<PaymentRecord>();
                for (int i = 0; i < uniqueIds.Count; i++)
                {
                    string pid = uniqueIds[i];
                    PaymentRecord payment = db.payments.FirstOrDefault(delegate(PaymentRecord p)
                    {
                        return p.id == pid && p.clientId == clientId && p.status == "COMPLETED";
                    });
                    if (payment == null)
                    {
                        return ServiceResult.Fail("One or more selected payments were not found or are ineligible.", 400);
                    }

                    bool alreadyRequested = db.refundRequests.Any(delegate(RefundRequestRecord r)
                    {
                        return r.paymentId == pid && r.clientId == clientId &&
                               (r.status == "PENDING_REVIEW" || r.status == "PROCESSING" || r.status == "COMPLETED");
                    });
                    if (alreadyRequested)
                    {
                        return ServiceResult.Fail("Refund already requested or completed for payment " + payment.referenceCode + ".", 409);
                    }

                    selectedPayments.Add(payment);
                }

                string nowUtc = DateTime.UtcNow.ToString("o");
                string destination = profile.payoutMethodLabel + " • Routing " + profile.routingNumber;
                List<RefundRequestRecord> created = new List<RefundRequestRecord>();

                for (int i = 0; i < selectedPayments.Count; i++)
                {
                    PaymentRecord p = selectedPayments[i];
                    RefundRequestRecord req = new RefundRequestRecord
                    {
                        id = "ref_" + Guid.NewGuid().ToString("N").Substring(0, 10),
                        clientId = clientId,
                        paymentId = p.id,
                        referenceCode = "P2F-REF-" + DateTime.UtcNow.ToString("yyMMdd") + "-" + (db.refundRequests.Count + 101).ToString(),
                        amountCents = p.amountCents,
                        reason = cleanReason,
                        notes = cleanNotes,
                        payoutDestination = destination,
                        status = "PENDING_REVIEW",
                        adminNotes = "",
                        requestedAtUtc = nowUtc,
                        updatedAtUtc = nowUtc,
                        processedByAdminId = null
                    };
                    db.refundRequests.Add(req);
                    created.Add(req);
                }

                AddAudit(
                    db,
                    clientId,
                    clientUsername,
                    "REFUND_REQUESTED",
                    "REFUND",
                    string.Join(",", created.Select(delegate(RefundRequestRecord r) { return r.id; }).ToArray()),
                    "Requested refund for " + created.Count + " payment(s): " + cleanReason,
                    ipAddress
                );

                Dictionary<string, object> data = new Dictionary<string, object>();
                data["created"] = created;
                data["balance"] = ComputeBalance(db, clientId);
                return ServiceResult.Success(data, 201);
            });
        }

        public ServiceResult GetClientProfile(string clientId)
        {
            return _store.Read(delegate(DatabaseState db)
            {
                UserRecord user = db.users.FirstOrDefault(delegate(UserRecord u) { return u.id == clientId; });
                ClientProfileRecord profile = db.profiles.FirstOrDefault(delegate(ClientProfileRecord p) { return p.userId == clientId; });
                if (user == null || profile == null)
                {
                    return ServiceResult.Fail("Profile not found.", 404);
                }

                Dictionary<string, object> data = new Dictionary<string, object>();
                data["username"] = user.username;
                data["role"] = user.role;
                data["isActive"] = user.isActive;
                data["lastLoginUtc"] = user.lastLoginUtc;
                data["createdAtUtc"] = user.createdAtUtc;
                data["profile"] = profile;
                return ServiceResult.Success(data, 200);
            });
        }

        public ServiceResult ChangePassword(string userId, string currentPassword, string newPassword, string confirmPassword, string ipAddress)
        {
            if (string.IsNullOrEmpty(currentPassword) || string.IsNullOrEmpty(newPassword))
            {
                return ServiceResult.Fail("Current password and new password are required.", 400);
            }

            if (newPassword != confirmPassword)
            {
                return ServiceResult.Fail("New password and confirmation do not match.", 400);
            }

            string strengthError = SecurityService.ValidatePasswordStrength(newPassword);
            if (strengthError != null)
            {
                return ServiceResult.Fail(strengthError, 400);
            }

            return _store.Write(delegate(DatabaseState db)
            {
                UserRecord user = db.users.FirstOrDefault(delegate(UserRecord u) { return u.id == userId; });
                if (user == null)
                {
                    return ServiceResult.Fail("User not found.", 404);
                }

                if (!SecurityService.VerifyPassword(currentPassword, user.passwordHash))
                {
                    AddAudit(db, user.id, user.username, "PASSWORD_CHANGE_FAILED", "USER", user.id, "Current password mismatch.", ipAddress);
                    return ServiceResult.Fail("Current password is incorrect.", 401);
                }

                if (currentPassword == newPassword)
                {
                    return ServiceResult.Fail("New password must differ from current password.", 400);
                }

                user.passwordHash = SecurityService.HashPassword(newPassword);
                AddAudit(db, user.id, user.username, "PASSWORD_CHANGED", "USER", user.id, "User updated account password.", ipAddress);

                return ServiceResult.Success(new Dictionary<string, object> { { "message", "Password updated successfully." } }, 200);
            });
        }

        public ServiceResult GetAdminDashboard()
        {
            return _store.Read(delegate(DatabaseState db)
            {
                List<UserRecord> clientUsers = db.users.Where(delegate(UserRecord u) { return u.role == "CLIENT"; }).ToList();
                List<Dictionary<string, object>> clientSummaries = new List<Dictionary<string, object>>();

                long totalEscrowPaid = 0L;
                long totalPendingRefunds = 0L;
                long totalCompletedRefunds = 0L;

                for (int i = 0; i < clientUsers.Count; i++)
                {
                    UserRecord u = clientUsers[i];
                    ClientProfileRecord p = db.profiles.FirstOrDefault(delegate(ClientProfileRecord prof) { return prof.userId == u.id; });
                    BalanceSummary bal = ComputeBalance(db, u.id);
                    totalEscrowPaid += bal.totalPaidCents;
                    totalPendingRefunds += bal.pendingRefundCents;
                    totalCompletedRefunds += bal.totalRefundedCents;

                    Dictionary<string, object> row = new Dictionary<string, object>();
                    row["userId"] = u.id;
                    row["username"] = u.username;
                    row["isActive"] = u.isActive;
                    row["isLocked"] = !string.IsNullOrEmpty(u.lockedUntilUtc);
                    row["lastLoginUtc"] = u.lastLoginUtc;
                    row["profile"] = p;
                    row["balance"] = bal;
                    clientSummaries.Add(row);
                }

                List<Dictionary<string, object>> allRefunds = new List<Dictionary<string, object>>();
                List<RefundRequestRecord> orderedRefunds = db.refundRequests
                    .OrderByDescending(delegate(RefundRequestRecord r) { return r.requestedAtUtc; })
                    .ToList();

                for (int i = 0; i < orderedRefunds.Count; i++)
                {
                    RefundRequestRecord r = orderedRefunds[i];
                    ClientProfileRecord cp = db.profiles.FirstOrDefault(delegate(ClientProfileRecord prof) { return prof.userId == r.clientId; });
                    PaymentRecord pay = db.payments.FirstOrDefault(delegate(PaymentRecord pm) { return pm.id == r.paymentId; });

                    Dictionary<string, object> rr = new Dictionary<string, object>();
                    rr["id"] = r.id;
                    rr["referenceCode"] = r.referenceCode;
                    rr["clientId"] = r.clientId;
                    rr["clientName"] = cp != null ? cp.fullName : r.clientId;
                    rr["paymentId"] = r.paymentId;
                    rr["paymentRef"] = pay != null ? pay.referenceCode : r.paymentId;
                    rr["amountCents"] = r.amountCents;
                    rr["reason"] = r.reason;
                    rr["notes"] = r.notes;
                    rr["payoutDestination"] = r.payoutDestination;
                    rr["status"] = r.status;
                    rr["adminNotes"] = r.adminNotes;
                    rr["requestedAtUtc"] = r.requestedAtUtc;
                    rr["updatedAtUtc"] = r.updatedAtUtc;
                    allRefunds.Add(rr);
                }

                List<Dictionary<string, object>> allPayments = new List<Dictionary<string, object>>();
                List<PaymentRecord> orderedPayments = db.payments
                    .OrderByDescending(delegate(PaymentRecord p) { return p.paidAtUtc; })
                    .ToList();

                for (int i = 0; i < orderedPayments.Count; i++)
                {
                    PaymentRecord p = orderedPayments[i];
                    ClientProfileRecord cp = db.profiles.FirstOrDefault(delegate(ClientProfileRecord prof) { return prof.userId == p.clientId; });
                    Dictionary<string, object> pr = new Dictionary<string, object>();
                    pr["id"] = p.id;
                    pr["clientId"] = p.clientId;
                    pr["clientName"] = cp != null ? cp.fullName : p.clientId;
                    pr["referenceCode"] = p.referenceCode;
                    pr["serviceDescription"] = p.serviceDescription;
                    pr["amountCents"] = p.amountCents;
                    pr["paidAtUtc"] = p.paidAtUtc;
                    pr["status"] = p.status;
                    allPayments.Add(pr);
                }

                List<AuditLogRecord> recentLogs = db.auditLogs
                    .OrderByDescending(delegate(AuditLogRecord a) { return a.createdAtUtc; })
                    .Take(50)
                    .ToList();

                Dictionary<string, object> kpis = new Dictionary<string, object>();
                kpis["totalClients"] = clientUsers.Count;
                kpis["totalEscrowPaidCents"] = totalEscrowPaid;
                kpis["totalPendingRefundsCents"] = totalPendingRefunds;
                kpis["totalCompletedRefundsCents"] = totalCompletedRefunds;
                kpis["pendingRefundRequestCount"] = db.refundRequests.Count(delegate(RefundRequestRecord r) { return r.status == "PENDING_REVIEW" || r.status == "PROCESSING"; });

                Dictionary<string, object> data = new Dictionary<string, object>();
                data["currency"] = _config.currency;
                data["kpis"] = kpis;
                data["clients"] = clientSummaries;
                data["refundRequests"] = allRefunds;
                data["payments"] = allPayments;
                data["auditLogs"] = recentLogs;
                return ServiceResult.Success(data, 200);
            });
        }

        public ServiceResult AdminCreateClient(
            SessionPayload admin,
            string username,
            string password,
            string fullName,
            string email,
            string phone,
            string accountNumber,
            string routingNumber,
            string verificationStatus,
            string ipAddress)
        {
            string cleanUsername = (username ?? "").Trim().ToLowerInvariant();
            string cleanName = (fullName ?? "").Trim();
            if (string.IsNullOrEmpty(cleanUsername) || string.IsNullOrEmpty(cleanName))
            {
                return ServiceResult.Fail("Username and full name are required.", 400);
            }

            string strengthErr = SecurityService.ValidatePasswordStrength(password);
            if (strengthErr != null)
            {
                return ServiceResult.Fail(strengthErr, 400);
            }

            string cleanAcct = (accountNumber ?? "").Trim();
            if (string.IsNullOrEmpty(cleanAcct))
            {
                cleanAcct = "4092" + Math.Abs(Guid.NewGuid().GetHashCode()).ToString().PadLeft(8, '0').Substring(0, 8);
            }
            string cleanRouting = string.IsNullOrEmpty((routingNumber ?? "").Trim()) ? "021000021" : routingNumber.Trim();
            string verStatus = verificationStatus == "PENDING" ? "PENDING" : "VERIFIED";

            return _store.Write(delegate(DatabaseState db)
            {
                bool exists = db.users.Any(delegate(UserRecord u) { return (u.username ?? "").ToLowerInvariant() == cleanUsername; });
                if (exists)
                {
                    return ServiceResult.Fail("Username already exists.", 409);
                }

                string nowUtc = DateTime.UtcNow.ToString("o");
                string userId = "usr_client_" + Guid.NewGuid().ToString("N").Substring(0, 8);

                UserRecord user = new UserRecord
                {
                    id = userId,
                    username = cleanUsername,
                    passwordHash = SecurityService.HashPassword(password),
                    role = "CLIENT",
                    isActive = true,
                    failedAttempts = 0,
                    lockedUntilUtc = null,
                    lastLoginUtc = null,
                    createdAtUtc = nowUtc
                };
                db.users.Add(user);

                ClientProfileRecord profile = new ClientProfileRecord
                {
                    id = "prof_" + Guid.NewGuid().ToString("N").Substring(0, 8),
                    userId = userId,
                    clientCode = "P2F-CL-" + (10483 + db.profiles.Count).ToString(),
                    fullName = cleanName,
                    email = (email ?? "").Trim(),
                    phone = (phone ?? "").Trim(),
                    verificationStatus = verStatus,
                    verifiedAtUtc = verStatus == "VERIFIED" ? nowUtc : null,
                    accountNumber = cleanAcct,
                    routingNumber = cleanRouting,
                    payoutMethodLabel = "Escrow Checking (" + SecurityService.MaskAccountNumber(cleanAcct) + ")",
                    updatedAtUtc = nowUtc
                };
                db.profiles.Add(profile);

                AddAudit(db, admin.userId, admin.username, "ADMIN_CREATE_CLIENT", "CLIENT", userId, "Created client account for " + cleanName + " (" + cleanUsername + ").", ipAddress);

                return ServiceResult.Success(new Dictionary<string, object> { { "userId", userId }, { "profile", profile } }, 201);
            });
        }

        public ServiceResult AdminUpdateClientStatus(SessionPayload admin, string clientUserId, bool? isActive, string verificationStatus, string ipAddress)
        {
            return _store.Write(delegate(DatabaseState db)
            {
                UserRecord user = db.users.FirstOrDefault(delegate(UserRecord u) { return u.id == clientUserId && u.role == "CLIENT"; });
                ClientProfileRecord profile = db.profiles.FirstOrDefault(delegate(ClientProfileRecord p) { return p.userId == clientUserId; });
                if (user == null || profile == null)
                {
                    return ServiceResult.Fail("Client not found.", 404);
                }

                string nowUtc = DateTime.UtcNow.ToString("o");
                if (isActive.HasValue)
                {
                    user.isActive = isActive.Value;
                    if (isActive.Value)
                    {
                        user.failedAttempts = 0;
                        user.lockedUntilUtc = null;
                    }
                }

                if (!string.IsNullOrEmpty(verificationStatus))
                {
                    if (verificationStatus != "VERIFIED" && verificationStatus != "PENDING")
                    {
                        return ServiceResult.Fail("Invalid verification status.", 400);
                    }
                    profile.verificationStatus = verificationStatus;
                    profile.verifiedAtUtc = verificationStatus == "VERIFIED" ? nowUtc : null;
                    profile.updatedAtUtc = nowUtc;
                }

                AddAudit(db, admin.userId, admin.username, "ADMIN_UPDATE_CLIENT", "CLIENT", clientUserId, "Updated active=" + user.isActive + ", verification=" + profile.verificationStatus, ipAddress);
                return ServiceResult.Success(new Dictionary<string, object> { { "isActive", user.isActive }, { "verificationStatus", profile.verificationStatus } }, 200);
            });
        }

        public ServiceResult AdminResetClientPassword(SessionPayload admin, string clientUserId, string newPassword, string ipAddress)
        {
            string strengthErr = SecurityService.ValidatePasswordStrength(newPassword);
            if (strengthErr != null)
            {
                return ServiceResult.Fail(strengthErr, 400);
            }

            return _store.Write(delegate(DatabaseState db)
            {
                UserRecord user = db.users.FirstOrDefault(delegate(UserRecord u) { return u.id == clientUserId && u.role == "CLIENT"; });
                if (user == null)
                {
                    return ServiceResult.Fail("Client not found.", 404);
                }

                user.passwordHash = SecurityService.HashPassword(newPassword);
                user.failedAttempts = 0;
                user.lockedUntilUtc = null;
                AddAudit(db, admin.userId, admin.username, "ADMIN_RESET_PASSWORD", "CLIENT", clientUserId, "Admin reset password for " + user.username, ipAddress);
                return ServiceResult.Success(new Dictionary<string, object> { { "message", "Client password reset." } }, 200);
            });
        }

        public ServiceResult AdminAddPayment(SessionPayload admin, string clientUserId, long amountCents, string serviceDescription, string ipAddress)
        {
            if (amountCents <= 0)
            {
                return ServiceResult.Fail("Payment amount must be greater than zero.", 400);
            }
            string desc = (serviceDescription ?? "").Trim();
            if (string.IsNullOrEmpty(desc))
            {
                return ServiceResult.Fail("Service description is required.", 400);
            }

            return _store.Write(delegate(DatabaseState db)
            {
                UserRecord client = db.users.FirstOrDefault(delegate(UserRecord u) { return u.id == clientUserId && u.role == "CLIENT"; });
                if (client == null)
                {
                    return ServiceResult.Fail("Client not found.", 404);
                }

                PaymentRecord payment = new PaymentRecord
                {
                    id = "pay_" + Guid.NewGuid().ToString("N").Substring(0, 10),
                    clientId = clientUserId,
                    referenceCode = "P2F-TXN-" + (1001 + db.payments.Count).ToString(),
                    serviceDescription = desc,
                    amountCents = amountCents,
                    paidAtUtc = DateTime.UtcNow.ToString("o"),
                    status = "COMPLETED",
                    createdByAdminId = admin.userId
                };
                db.payments.Add(payment);

                AddAudit(db, admin.userId, admin.username, "ADMIN_ADD_PAYMENT", "PAYMENT", payment.id, "Added $" + (amountCents / 100.0).ToString("N2") + " payment for " + client.username, ipAddress);
                return ServiceResult.Success(new Dictionary<string, object> { { "payment", payment }, { "balance", ComputeBalance(db, clientUserId) } }, 201);
            });
        }

        public ServiceResult AdminUpdateRefundStatus(SessionPayload admin, string refundId, string newStatus, string adminNotes, string ipAddress)
        {
            if (newStatus != "PENDING_REVIEW" && newStatus != "PROCESSING" && newStatus != "COMPLETED" && newStatus != "DECLINED")
            {
                return ServiceResult.Fail("Invalid refund status.", 400);
            }

            return _store.Write(delegate(DatabaseState db)
            {
                RefundRequestRecord req = db.refundRequests.FirstOrDefault(delegate(RefundRequestRecord r) { return r.id == refundId; });
                if (req == null)
                {
                    return ServiceResult.Fail("Refund request not found.", 404);
                }

                string prevStatus = req.status;
                req.status = newStatus;
                req.adminNotes = (adminNotes ?? "").Trim();
                req.updatedAtUtc = DateTime.UtcNow.ToString("o");
                req.processedByAdminId = admin.userId;

                AddAudit(db, admin.userId, admin.username, "ADMIN_UPDATE_REFUND", "REFUND", req.id, "Refund " + req.referenceCode + " status " + prevStatus + " -> " + newStatus, ipAddress);
                return ServiceResult.Success(new Dictionary<string, object> { { "refundRequest", req } }, 200);
            });
        }

        public ServiceResult AdminResetRefunds(SessionPayload admin, string clientUserId, string ipAddress)
        {
            return _store.Write(delegate(DatabaseState db)
            {
                int removed = 0;
                if (string.IsNullOrEmpty(clientUserId))
                {
                    removed = db.refundRequests.Count;
                    db.refundRequests.Clear();
                }
                else
                {
                    removed = db.refundRequests.RemoveAll(delegate(RefundRequestRecord r) { return r.clientId == clientUserId; });
                }

                AddAudit(db, admin.userId, admin.username, "ADMIN_RESET_REFUNDS", "REFUND", clientUserId ?? "ALL", "Cleared " + removed + " refund request(s).", ipAddress);
                return ServiceResult.Success(new Dictionary<string, object> { { "removedCount", removed } }, 200);
            });
        }

        private void AddAudit(DatabaseState db, string actorId, string actorUsername, string action, string targetType, string targetId, string details, string ipAddress)
        {
            db.auditLogs.Add(new AuditLogRecord
            {
                id = "aud_" + Guid.NewGuid().ToString("N").Substring(0, 10),
                actorUserId = actorId,
                actorUsername = actorUsername,
                action = action,
                targetType = targetType,
                targetId = targetId,
                details = details,
                ipAddress = ipAddress ?? "127.0.0.1",
                createdAtUtc = DateTime.UtcNow.ToString("o")
            });
        }
    }
}
