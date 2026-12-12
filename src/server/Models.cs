using System;
using System.Collections.Generic;

namespace Pay2Fund
{
    public class AppConfig
    {
        public string appName { get; set; }
        public string environment { get; set; }
        public string host { get; set; }
        public int port { get; set; }
        public int sessionTtlMinutes { get; set; }
        public int maxFailedLoginAttempts { get; set; }
        public int lockoutMinutes { get; set; }
        public string currency { get; set; }
        public bool secureCookies { get; set; }
        public bool trustProxyHeaders { get; set; }
        public string[] allowedOrigins { get; set; }

        public AppConfig()
        {
            appName = "Pay2Fund Escort Services";
            environment = "development";
            host = "127.0.0.1";
            port = 3000;
            sessionTtlMinutes = 120;
            maxFailedLoginAttempts = 5;
            lockoutMinutes = 15;
            currency = "USD";
            secureCookies = false;
            trustProxyHeaders = false;
            allowedOrigins = new string[0];
        }
    }

    public class UserRecord
    {
        public string id { get; set; }
        public string username { get; set; }
        public string passwordHash { get; set; }
        public string role { get; set; }
        public bool isActive { get; set; }
        public int failedAttempts { get; set; }
        public string lockedUntilUtc { get; set; }
        public string lastLoginUtc { get; set; }
        public string createdAtUtc { get; set; }
    }

    public class ClientProfileRecord
    {
        public string id { get; set; }
        public string userId { get; set; }
        public string clientCode { get; set; }
        public string fullName { get; set; }
        public string email { get; set; }
        public string phone { get; set; }
        public string verificationStatus { get; set; }
        public string verifiedAtUtc { get; set; }
        public string accountNumber { get; set; }
        public string routingNumber { get; set; }
        public string payoutMethodLabel { get; set; }
        public string updatedAtUtc { get; set; }
    }

    public class PaymentRecord
    {
        public string id { get; set; }
        public string clientId { get; set; }
        public string referenceCode { get; set; }
        public string serviceDescription { get; set; }
        public long amountCents { get; set; }
        public string paidAtUtc { get; set; }
        public string status { get; set; }
        public string createdByAdminId { get; set; }
    }

    public class RefundRequestRecord
    {
        public string id { get; set; }
        public string clientId { get; set; }
        public string paymentId { get; set; }
        public string referenceCode { get; set; }
        public long amountCents { get; set; }
        public string reason { get; set; }
        public string notes { get; set; }
        public string payoutDestination { get; set; }
        public string status { get; set; }
        public string adminNotes { get; set; }
        public string requestedAtUtc { get; set; }
        public string updatedAtUtc { get; set; }
        public string processedByAdminId { get; set; }
    }

    public class AuditLogRecord
    {
        public string id { get; set; }
        public string actorUserId { get; set; }
        public string actorUsername { get; set; }
        public string action { get; set; }
        public string targetType { get; set; }
        public string targetId { get; set; }
        public string details { get; set; }
        public string ipAddress { get; set; }
        public string createdAtUtc { get; set; }
    }

    public class DatabaseState
    {
        public List<UserRecord> users { get; set; }
        public List<ClientProfileRecord> profiles { get; set; }
        public List<PaymentRecord> payments { get; set; }
        public List<RefundRequestRecord> refundRequests { get; set; }
        public List<AuditLogRecord> auditLogs { get; set; }

        public DatabaseState()
        {
            users = new List<UserRecord>();
            profiles = new List<ClientProfileRecord>();
            payments = new List<PaymentRecord>();
            refundRequests = new List<RefundRequestRecord>();
            auditLogs = new List<AuditLogRecord>();
        }
    }

    public class SessionPayload
    {
        public string userId { get; set; }
        public string username { get; set; }
        public string role { get; set; }
        public long expiresAtUnix { get; set; }
        public string nonce { get; set; }
    }
}
