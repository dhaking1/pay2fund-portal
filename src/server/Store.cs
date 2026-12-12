using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace Pay2Fund
{
    public class JsonStore
    {
        private readonly string _dbPath;
        private readonly ReaderWriterLockSlim _lock = new ReaderWriterLockSlim();
        private readonly JavaScriptSerializer _serializer;
        private DatabaseState _state;

        public JsonStore(string dbPath)
        {
            _dbPath = dbPath;
            _serializer = new JavaScriptSerializer();
            _serializer.MaxJsonLength = 10485760;
            LoadOrInitialize();
        }

        public TResult Read<TResult>(Func<DatabaseState, TResult> reader)
        {
            _lock.EnterReadLock();
            try
            {
                return reader(_state);
            }
            finally
            {
                _lock.ExitReadLock();
            }
        }

        public TResult Write<TResult>(Func<DatabaseState, TResult> mutator)
        {
            _lock.EnterWriteLock();
            try
            {
                TResult result = mutator(_state);
                PersistUnsafe(_state);
                return result;
            }
            finally
            {
                _lock.ExitWriteLock();
            }
        }

        public void WriteAction(Action<DatabaseState> mutator)
        {
            _lock.EnterWriteLock();
            try
            {
                mutator(_state);
                PersistUnsafe(_state);
            }
            finally
            {
                _lock.ExitWriteLock();
            }
        }

        private void LoadOrInitialize()
        {
            string dir = Path.GetDirectoryName(_dbPath);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
            {
                Directory.CreateDirectory(dir);
            }

            if (File.Exists(_dbPath))
            {
                string raw = File.ReadAllText(_dbPath, Encoding.UTF8);
                if (!string.IsNullOrEmpty(raw))
                {
                    DatabaseState loaded = _serializer.Deserialize<DatabaseState>(raw);
                    if (loaded != null)
                    {
                        if (loaded.users == null) loaded.users = new List<UserRecord>();
                        if (loaded.profiles == null) loaded.profiles = new List<ClientProfileRecord>();
                        if (loaded.payments == null) loaded.payments = new List<PaymentRecord>();
                        if (loaded.refundRequests == null) loaded.refundRequests = new List<RefundRequestRecord>();
                        if (loaded.auditLogs == null) loaded.auditLogs = new List<AuditLogRecord>();
                        _state = loaded;
                        return;
                    }
                }
            }

            _state = CreateSeedState();
            PersistUnsafe(_state);
        }

        private void PersistUnsafe(DatabaseState state)
        {
            string tmpPath = _dbPath + ".tmp";
            string json = _serializer.Serialize(state);
            File.WriteAllText(tmpPath, json, Encoding.UTF8);
            File.Copy(tmpPath, _dbPath, true);
            File.Delete(tmpPath);
        }

        private DatabaseState CreateSeedState()
        {
            DatabaseState db = new DatabaseState();
            string now = DateTime.UtcNow.ToString("o");

            // 1. Seed Admin User
            string adminId = "usr_admin_001";
            db.users.Add(new UserRecord
            {
                id = adminId,
                username = "admin",
                passwordHash = SecurityService.HashPassword("Admin@Pay2Fund2026"),
                role = "ADMIN",
                isActive = true,
                failedAttempts = 0,
                lockedUntilUtc = null,
                lastLoginUtc = null,
                createdAtUtc = now
            });

            // 2. Seed Primary Client User: Mark Hinken
            string clientUserId = "usr_client_mh01";
            db.users.Add(new UserRecord
            {
                id = clientUserId,
                username = "mark.hinken",
                passwordHash = SecurityService.HashPassword("Mark@Pay2Fund2026"),
                role = "CLIENT",
                isActive = true,
                failedAttempts = 0,
                lockedUntilUtc = null,
                lastLoginUtc = null,
                createdAtUtc = now
            });

            string profileId = "prof_client_mh01";
            db.profiles.Add(new ClientProfileRecord
            {
                id = profileId,
                userId = clientUserId,
                clientCode = "P2F-CL-10482",
                fullName = "Mark Hinken",
                email = "mark.hinken@client.pay2fund.local",
                phone = "+1 (555) 284-9104",
                verificationStatus = "VERIFIED",
                verifiedAtUtc = now,
                accountNumber = "409281746350",
                routingNumber = "021000021",
                payoutMethodLabel = "Escrow Checking (•••• 6350)",
                updatedAtUtc = now
            });

            // 3. Seed Exact 12 USD Payments for Mark Hinken ($26,200.00 total)
            long[] amountsCents = new long[]
            {
                170000L, // $1,700
                100000L, // $1,000
                200000L, // $2,000
                250000L, // $2,500
                150000L, // $1,500
                150000L, // $1,500
                100000L, // $1,000
                100000L, // $1,000
                180000L, // $1,800
                120000L, // $1,200
                600000L, // $6,000
                500000L  // $5,000
            };

            string[] serviceDescriptions = new string[]
            {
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
            };

            DateTime baseDate = new DateTime(2026, 10, 14, 15, 30, 0, DateTimeKind.Utc);
            for (int i = 0; i < amountsCents.Length; i++)
            {
                string txnNum = (1001 + i).ToString();
                db.payments.Add(new PaymentRecord
                {
                    id = "pay_mh_" + (i + 1).ToString("D2"),
                    clientId = clientUserId,
                    referenceCode = "P2F-TXN-" + txnNum,
                    serviceDescription = serviceDescriptions[i],
                    amountCents = amountsCents[i],
                    paidAtUtc = baseDate.AddDays(i * 4).ToString("o"),
                    status = "COMPLETED",
                    createdByAdminId = adminId
                });
            }

            db.auditLogs.Add(new AuditLogRecord
            {
                id = "aud_seed_001",
                actorUserId = adminId,
                actorUsername = "admin",
                action = "SYSTEM_SEED",
                targetType = "CLIENT",
                targetId = clientUserId,
                details = "Initialized Pay2Fund Escort Services ledger for Mark Hinken with 12 payments ($26,200.00).",
                ipAddress = "127.0.0.1",
                createdAtUtc = now
            });

            return db;
        }
    }
}
