using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace Pay2Fund
{
    public static class SecurityService
    {
        private const int SaltSize = 16;
        private const int KeySize = 32;
        private const int DefaultIterations = 100000;

        public static string HashPassword(string password)
        {
            if (string.IsNullOrEmpty(password))
            {
                throw new ArgumentException("Password cannot be empty.");
            }

            byte[] salt = new byte[SaltSize];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(salt);
            }

            byte[] hash;
            using (Rfc2898DeriveBytes pbkdf2 = new Rfc2898DeriveBytes(password, salt, DefaultIterations))
            {
                hash = pbkdf2.GetBytes(KeySize);
            }

            return string.Format(
                "pbkdf2${0}${1}${2}",
                DefaultIterations,
                Convert.ToBase64String(salt),
                Convert.ToBase64String(hash)
            );
        }

        public static bool VerifyPassword(string password, string storedHash)
        {
            if (string.IsNullOrEmpty(password) || string.IsNullOrEmpty(storedHash))
            {
                return false;
            }

            string[] parts = storedHash.Split('$');
            if (parts.Length != 4 || parts[0] != "pbkdf2")
            {
                return false;
            }

            int iterations;
            if (!int.TryParse(parts[1], out iterations) || iterations < 10000)
            {
                return false;
            }

            byte[] salt;
            byte[] expectedHash;
            try
            {
                salt = Convert.FromBase64String(parts[2]);
                expectedHash = Convert.FromBase64String(parts[3]);
            }
            catch
            {
                return false;
            }

            byte[] actualHash;
            using (Rfc2898DeriveBytes pbkdf2 = new Rfc2898DeriveBytes(password, salt, iterations))
            {
                actualHash = pbkdf2.GetBytes(expectedHash.Length);
            }

            return FixedTimeEquals(actualHash, expectedHash);
        }

        public static string ValidatePasswordStrength(string password)
        {
            if (string.IsNullOrEmpty(password) || password.Length < 8)
            {
                return "Password must be at least 8 characters long.";
            }

            bool hasUpper = false;
            bool hasLower = false;
            bool hasDigit = false;
            for (int i = 0; i < password.Length; i++)
            {
                char c = password[i];
                if (char.IsUpper(c)) hasUpper = true;
                else if (char.IsLower(c)) hasLower = true;
                else if (char.IsDigit(c)) hasDigit = true;
            }

            if (!hasUpper || !hasLower || !hasDigit)
            {
                return "Password must include uppercase, lowercase, and numeric characters.";
            }

            return null;
        }

        public static byte[] LoadOrCreateSecret(string secretPath)
        {
            string dir = Path.GetDirectoryName(secretPath);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
            {
                Directory.CreateDirectory(dir);
            }

            if (File.Exists(secretPath))
            {
                string existing = File.ReadAllText(secretPath, Encoding.UTF8).Trim();
                if (!string.IsNullOrEmpty(existing))
                {
                    try
                    {
                        byte[] decoded = Convert.FromBase64String(existing);
                        if (decoded.Length >= 32)
                        {
                            return decoded;
                        }
                    }
                    catch
                    {
                        // Regenerate if corrupt
                    }
                }
            }

            byte[] key = new byte[32];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(key);
            }
            File.WriteAllText(secretPath, Convert.ToBase64String(key), Encoding.UTF8);
            return key;
        }

        public static string SignSession(SessionPayload payload, byte[] secret)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            string json = serializer.Serialize(payload);
            string encodedPayload = Base64UrlEncode(Encoding.UTF8.GetBytes(json));
            byte[] sigBytes;
            using (HMACSHA256 hmac = new HMACSHA256(secret))
            {
                sigBytes = hmac.ComputeHash(Encoding.UTF8.GetBytes(encodedPayload));
            }
            string encodedSig = Base64UrlEncode(sigBytes);
            return encodedPayload + "." + encodedSig;
        }

        public static SessionPayload VerifySession(string token, byte[] secret)
        {
            if (string.IsNullOrEmpty(token))
            {
                return null;
            }

            int dotIdx = token.IndexOf('.');
            if (dotIdx <= 0 || dotIdx >= token.Length - 1)
            {
                return null;
            }

            string encodedPayload = token.Substring(0, dotIdx);
            string encodedSig = token.Substring(dotIdx + 1);

            byte[] expectedSig;
            using (HMACSHA256 hmac = new HMACSHA256(secret))
            {
                expectedSig = hmac.ComputeHash(Encoding.UTF8.GetBytes(encodedPayload));
            }

            byte[] actualSig;
            try
            {
                actualSig = Base64UrlDecode(encodedSig);
            }
            catch
            {
                return null;
            }

            if (!FixedTimeEquals(actualSig, expectedSig))
            {
                return null;
            }

            try
            {
                string json = Encoding.UTF8.GetString(Base64UrlDecode(encodedPayload));
                JavaScriptSerializer serializer = new JavaScriptSerializer();
                SessionPayload payload = serializer.Deserialize<SessionPayload>(json);
                if (payload == null || string.IsNullOrEmpty(payload.userId))
                {
                    return null;
                }

                long nowUnix = GetUnixTimestamp();
                if (payload.expiresAtUnix <= nowUnix)
                {
                    return null;
                }

                return payload;
            }
            catch
            {
                return null;
            }
        }

        public static string GenerateNonce()
        {
            byte[] bytes = new byte[16];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            return Base64UrlEncode(bytes);
        }

        public static long GetUnixTimestamp()
        {
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            return (long)(DateTime.UtcNow - epoch).TotalSeconds;
        }

        public static string MaskAccountNumber(string accountNumber)
        {
            if (string.IsNullOrEmpty(accountNumber))
            {
                return "••••";
            }
            if (accountNumber.Length <= 4)
            {
                return accountNumber;
            }
            string last4 = accountNumber.Substring(accountNumber.Length - 4);
            return "•••• •••• " + last4;
        }

        private static bool FixedTimeEquals(byte[] a, byte[] b)
        {
            if (a == null || b == null || a.Length != b.Length)
            {
                return false;
            }
            int diff = 0;
            for (int i = 0; i < a.Length; i++)
            {
                diff |= (a[i] ^ b[i]);
            }
            return diff == 0;
        }

        private static string Base64UrlEncode(byte[] input)
        {
            return Convert.ToBase64String(input).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }

        private static byte[] Base64UrlDecode(string input)
        {
            string s = input.Replace('-', '+').Replace('_', '/');
            switch (s.Length % 4)
            {
                case 2: s += "=="; break;
                case 3: s += "="; break;
            }
            return Convert.FromBase64String(s);
        }
    }
}
