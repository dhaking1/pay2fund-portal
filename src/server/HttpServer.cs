using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace Pay2Fund
{
    public class ParsedHttpRequest
    {
        public string Method { get; set; }
        public string Path { get; set; }
        public string QueryString { get; set; }
        public Dictionary<string, string> Headers { get; set; }
        public Dictionary<string, string> Cookies { get; set; }
        public string Body { get; set; }
        public string RemoteIp { get; set; }
    }

    public class PortalHttpServer
    {
        private const string SessionCookieName = "p2f_session";

        private readonly AppConfig _config;
        private readonly string _publicDir;
        private readonly PortalServices _services;
        private readonly byte[] _secret;
        private readonly JavaScriptSerializer _json;
        private TcpListener _listener;
        private volatile bool _running;

        public int BoundPort { get; private set; }

        public PortalHttpServer(AppConfig config, string publicDir, PortalServices services, byte[] secret)
        {
            _config = config;
            _publicDir = publicDir;
            _services = services;
            _secret = secret;
            _json = new JavaScriptSerializer();
            _json.MaxJsonLength = 10485760;
        }

        public void Start()
        {
            IPAddress ip = IPAddress.Parse(_config.host);
            _listener = new TcpListener(ip, _config.port);
            _listener.Start();
            BoundPort = ((IPEndPoint)_listener.LocalEndpoint).Port;
            _running = true;

            Thread acceptThread = new Thread(AcceptLoop);
            acceptThread.IsBackground = true;
            acceptThread.Start();
        }

        public void Stop()
        {
            _running = false;
            if (_listener != null)
            {
                try { _listener.Stop(); } catch { }
            }
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClientWrapper, client);
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private void HandleClientWrapper(object state)
        {
            TcpClient client = (TcpClient)state;
            try
            {
                using (client)
                {
                    client.ReceiveTimeout = 10000;
                    client.SendTimeout = 10000;
                    NetworkStream stream = client.GetStream();
                    string remoteIp = "127.0.0.1";
                    if (client.Client != null && client.Client.RemoteEndPoint is IPEndPoint)
                    {
                        remoteIp = ((IPEndPoint)client.Client.RemoteEndPoint).Address.ToString();
                    }

                    ParsedHttpRequest req = ReadHttpRequest(stream, remoteIp);
                    if (req == null)
                    {
                        return;
                    }

                    RouteRequest(req, stream);
                }
            }
            catch
            {
                // Ignore transient socket disconnects
            }
        }

        private ParsedHttpRequest ReadHttpRequest(NetworkStream stream, string remoteIp)
        {
            MemoryStream headerBuf = new MemoryStream();
            byte[] singleByte = new byte[1];
            int matchCount = 0;
            bool headersComplete = false;

            while (headerBuf.Length < 65536)
            {
                int read = stream.Read(singleByte, 0, 1);
                if (read <= 0) break;
                byte b = singleByte[0];
                headerBuf.WriteByte(b);

                if ((matchCount == 0 || matchCount == 2) && b == '\r') matchCount++;
                else if ((matchCount == 1 || matchCount == 3) && b == '\n') matchCount++;
                else if (b == '\r') matchCount = 1;
                else matchCount = 0;

                if (matchCount == 4)
                {
                    headersComplete = true;
                    break;
                }
            }

            if (!headersComplete) return null;

            string headerText = Encoding.ASCII.GetString(headerBuf.ToArray());
            string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
            if (lines.Length == 0) return null;

            string[] requestLine = lines[0].Split(' ');
            if (requestLine.Length < 2) return null;

            string method = requestLine[0].ToUpperInvariant();
            string rawTarget = requestLine[1];
            string path = rawTarget;
            string query = "";
            int qIdx = rawTarget.IndexOf('?');
            if (qIdx >= 0)
            {
                path = rawTarget.Substring(0, qIdx);
                query = rawTarget.Substring(qIdx + 1);
            }

            Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < lines.Length; i++)
            {
                if (string.IsNullOrEmpty(lines[i])) continue;
                int colon = lines[i].IndexOf(':');
                if (colon > 0)
                {
                    string k = lines[i].Substring(0, colon).Trim();
                    string v = lines[i].Substring(colon + 1).Trim();
                    headers[k] = v;
                }
            }

            int contentLength = 0;
            if (headers.ContainsKey("Content-Length"))
            {
                int.TryParse(headers["Content-Length"], out contentLength);
            }
            if (contentLength < 0 || contentLength > 2097152)
            {
                return null;
            }

            string body = "";
            if (contentLength > 0)
            {
                byte[] bodyBytes = new byte[contentLength];
                int totalRead = 0;
                while (totalRead < contentLength)
                {
                    int n = stream.Read(bodyBytes, totalRead, contentLength - totalRead);
                    if (n <= 0) break;
                    totalRead += n;
                }
                body = Encoding.UTF8.GetString(bodyBytes, 0, totalRead);
            }

            Dictionary<string, string> cookies = new Dictionary<string, string>();
            if (headers.ContainsKey("Cookie"))
            {
                string[] pairs = headers["Cookie"].Split(';');
                for (int i = 0; i < pairs.Length; i++)
                {
                    string pair = pairs[i].Trim();
                    int eq = pair.IndexOf('=');
                    if (eq > 0)
                    {
                        string ck = pair.Substring(0, eq).Trim();
                        string cv = pair.Substring(eq + 1).Trim();
                        cookies[ck] = cv;
                    }
                }
            }

            return new ParsedHttpRequest
            {
                Method = method,
                Path = path,
                QueryString = query,
                Headers = headers,
                Cookies = cookies,
                Body = body,
                RemoteIp = ResolveClientIp(headers, remoteIp)
            };
        }

        private string ResolveClientIp(Dictionary<string, string> headers, string socketIp)
        {
            if (!_config.trustProxyHeaders || headers == null)
            {
                return socketIp;
            }

            string candidate = null;
            if (headers.ContainsKey("CF-Connecting-IP") && !string.IsNullOrEmpty(headers["CF-Connecting-IP"]))
            {
                candidate = headers["CF-Connecting-IP"].Trim();
            }
            else if (headers.ContainsKey("X-Forwarded-For") && !string.IsNullOrEmpty(headers["X-Forwarded-For"]))
            {
                string raw = headers["X-Forwarded-For"];
                int comma = raw.IndexOf(',');
                candidate = (comma >= 0 ? raw.Substring(0, comma) : raw).Trim();
            }

            IPAddress parsed;
            if (!string.IsNullOrEmpty(candidate) && IPAddress.TryParse(candidate, out parsed))
            {
                return parsed.ToString();
            }
            return socketIp;
        }

        private bool IsHttpsRequest(ParsedHttpRequest req)
        {
            if (_config.secureCookies) return true;
            if (req != null && req.Headers != null && req.Headers.ContainsKey("X-Forwarded-Proto"))
            {
                return string.Equals(req.Headers["X-Forwarded-Proto"].Trim(), "https", StringComparison.OrdinalIgnoreCase);
            }
            return false;
        }

        private bool IsValidOriginForMutation(ParsedHttpRequest req)
        {
            if (req == null || req.Headers == null) return true;
            if (!req.Headers.ContainsKey("Origin")) return true;

            string origin = (req.Headers["Origin"] ?? "").Trim();
            if (string.IsNullOrEmpty(origin)) return true;

            if (_config.allowedOrigins != null)
            {
                for (int i = 0; i < _config.allowedOrigins.Length; i++)
                {
                    if (string.Equals(_config.allowedOrigins[i], origin, StringComparison.OrdinalIgnoreCase))
                    {
                        return true;
                    }
                }
            }

            if (!req.Headers.ContainsKey("Host")) return false;
            string hostHeader = req.Headers["Host"].Trim();
            Uri originUri;
            if (!Uri.TryCreate(origin, UriKind.Absolute, out originUri))
            {
                return false;
            }

            string originHostPort = originUri.IsDefaultPort
                ? originUri.Host
                : originUri.Host + ":" + originUri.Port.ToString();

            return string.Equals(originHostPort, hostHeader, StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(originUri.Authority, hostHeader, StringComparison.OrdinalIgnoreCase);
        }

        private SessionPayload GetAuthenticatedSession(ParsedHttpRequest req)
        {
            if (req.Cookies.ContainsKey(SessionCookieName))
            {
                return SecurityService.VerifySession(req.Cookies[SessionCookieName], _secret);
            }
            return null;
        }

        private void RouteRequest(ParsedHttpRequest req, NetworkStream stream)
        {
            SessionPayload session = GetAuthenticatedSession(req);
            string path = req.Path;

            // API Routes
            if (path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
            {
                HandleApi(req, session, stream);
                return;
            }

            // Static assets (/css/*, /js/*)
            if (path.StartsWith("/css/", StringComparison.OrdinalIgnoreCase) ||
                path.StartsWith("/js/", StringComparison.OrdinalIgnoreCase) ||
                path == "/favicon.ico")
            {
                ServeStaticFile(path, stream);
                return;
            }

            // Protected Page Routing
            if (path == "/login" || path == "/login.html")
            {
                if (session != null)
                {
                    SendRedirect(stream, session.role == "ADMIN" ? "/admin" : "/");
                    return;
                }
                ServeHtmlFile("login.html", stream);
                return;
            }

            if (path == "/admin" || path == "/admin.html")
            {
                if (session == null)
                {
                    SendRedirect(stream, "/login");
                    return;
                }
                if (session.role != "ADMIN")
                {
                    SendRedirect(stream, "/");
                    return;
                }
                ServeHtmlFile("admin.html", stream);
                return;
            }

            if (path == "/" || path == "/index.html")
            {
                if (session == null)
                {
                    SendRedirect(stream, "/login");
                    return;
                }
                if (session.role == "ADMIN")
                {
                    SendRedirect(stream, "/admin");
                    return;
                }
                ServeHtmlFile("index.html", stream);
                return;
            }

            SendText(stream, 404, "Not Found", "text/plain; charset=utf-8", "404 - Page Not Found");
        }

        private void HandleApi(ParsedHttpRequest req, SessionPayload session, NetworkStream stream)
        {
            string path = req.Path.ToLowerInvariant();
            string method = req.Method;

            if (method == "POST" && !IsValidOriginForMutation(req))
            {
                SendJson(stream, 403, new Dictionary<string, object> { { "ok", false }, { "error", "Cross-origin request blocked." } }, null);
                return;
            }

            if (method == "GET" && path == "/api/health")
            {
                SendJson(stream, 200, new Dictionary<string, object>
                {
                    { "ok", true },
                    { "appName", _config.appName },
                    { "environment", _config.environment }
                }, null);
                return;
            }

            if (method == "POST" && path == "/api/auth/login")
            {
                Dictionary<string, object> body = ParseJsonBody(req.Body);
                string username = GetString(body, "username");
                string password = GetString(body, "password");
                string token;
                ServiceResult res = _services.Login(username, password, req.RemoteIp, out token);
                string setCookie = null;
                if (res.Ok && !string.IsNullOrEmpty(token))
                {
                    setCookie = BuildSessionCookie(token, _config.sessionTtlMinutes * 60, IsHttpsRequest(req));
                }
                SendServiceResult(stream, res, setCookie);
                return;
            }

            if (method == "POST" && path == "/api/auth/logout")
            {
                _services.RecordLogout(session, req.RemoteIp);
                string clearCookie = BuildSessionCookie("", 0, IsHttpsRequest(req));
                SendJson(stream, 200, new Dictionary<string, object> { { "ok", true } }, clearCookie);
                return;
            }

            if (method == "GET" && path == "/api/auth/me")
            {
                if (session == null)
                {
                    SendJson(stream, 401, new Dictionary<string, object> { { "ok", false }, { "error", "Not authenticated." } }, null);
                    return;
                }
                SendJson(stream, 200, new Dictionary<string, object>
                {
                    { "ok", true },
                    { "user", new Dictionary<string, object> { { "id", session.userId }, { "username", session.username }, { "role", session.role } } }
                }, null);
                return;
            }

            // Authenticated Client Endpoints
            if (path.StartsWith("/api/client/"))
            {
                if (session == null)
                {
                    SendJson(stream, 401, new Dictionary<string, object> { { "ok", false }, { "error", "Authentication required." } }, null);
                    return;
                }
                if (session.role != "CLIENT")
                {
                    SendJson(stream, 403, new Dictionary<string, object> { { "ok", false }, { "error", "Client access only." } }, null);
                    return;
                }

                if (method == "GET" && path == "/api/client/overview")
                {
                    SendServiceResult(stream, _services.GetClientOverview(session.userId), null);
                    return;
                }
                if (method == "GET" && path == "/api/client/refunds")
                {
                    SendServiceResult(stream, _services.GetClientRefunds(session.userId), null);
                    return;
                }
                if (method == "POST" && path == "/api/client/refunds")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    List<string> paymentIds = GetStringList(body, "paymentIds");
                    string reason = GetString(body, "reason");
                    string notes = GetString(body, "notes");
                    SendServiceResult(stream, _services.SubmitRefundRequests(session.userId, session.username, paymentIds, reason, notes, req.RemoteIp), null);
                    return;
                }
                if (method == "GET" && path == "/api/client/profile")
                {
                    SendServiceResult(stream, _services.GetClientProfile(session.userId), null);
                    return;
                }
                if (method == "POST" && path == "/api/client/change-password")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    SendServiceResult(stream, _services.ChangePassword(
                        session.userId,
                        GetString(body, "currentPassword"),
                        GetString(body, "newPassword"),
                        GetString(body, "confirmPassword"),
                        req.RemoteIp
                    ), null);
                    return;
                }
            }

            // Authenticated Admin Endpoints
            if (path.StartsWith("/api/admin/"))
            {
                if (session == null)
                {
                    SendJson(stream, 401, new Dictionary<string, object> { { "ok", false }, { "error", "Authentication required." } }, null);
                    return;
                }
                if (session.role != "ADMIN")
                {
                    SendJson(stream, 403, new Dictionary<string, object> { { "ok", false }, { "error", "Administrator privileges required." } }, null);
                    return;
                }

                if (method == "GET" && path == "/api/admin/dashboard")
                {
                    SendServiceResult(stream, _services.GetAdminDashboard(), null);
                    return;
                }
                if (method == "POST" && path == "/api/admin/clients")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    SendServiceResult(stream, _services.AdminCreateClient(
                        session,
                        GetString(body, "username"),
                        GetString(body, "password"),
                        GetString(body, "fullName"),
                        GetString(body, "email"),
                        GetString(body, "phone"),
                        GetString(body, "accountNumber"),
                        GetString(body, "routingNumber"),
                        GetString(body, "verificationStatus"),
                        req.RemoteIp
                    ), null);
                    return;
                }
                if (method == "POST" && path == "/api/admin/clients/status")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    bool? isActive = GetNullableBool(body, "isActive");
                    SendServiceResult(stream, _services.AdminUpdateClientStatus(
                        session,
                        GetString(body, "clientUserId"),
                        isActive,
                        GetString(body, "verificationStatus"),
                        req.RemoteIp
                    ), null);
                    return;
                }
                if (method == "POST" && path == "/api/admin/clients/reset-password")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    SendServiceResult(stream, _services.AdminResetClientPassword(
                        session,
                        GetString(body, "clientUserId"),
                        GetString(body, "newPassword"),
                        req.RemoteIp
                    ), null);
                    return;
                }
                if (method == "POST" && path == "/api/admin/payments")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    long amountCents = GetLong(body, "amountCents");
                    SendServiceResult(stream, _services.AdminAddPayment(
                        session,
                        GetString(body, "clientUserId"),
                        amountCents,
                        GetString(body, "serviceDescription"),
                        req.RemoteIp
                    ), null);
                    return;
                }
                if (method == "POST" && path == "/api/admin/refunds/update")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    SendServiceResult(stream, _services.AdminUpdateRefundStatus(
                        session,
                        GetString(body, "refundId"),
                        GetString(body, "status"),
                        GetString(body, "adminNotes"),
                        req.RemoteIp
                    ), null);
                    return;
                }
                if (method == "POST" && path == "/api/admin/refunds/reset")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    SendServiceResult(stream, _services.AdminResetRefunds(
                        session,
                        GetString(body, "clientUserId"),
                        req.RemoteIp
                    ), null);
                    return;
                }
                if (method == "POST" && path == "/api/admin/change-password")
                {
                    Dictionary<string, object> body = ParseJsonBody(req.Body);
                    SendServiceResult(stream, _services.ChangePassword(
                        session.userId,
                        GetString(body, "currentPassword"),
                        GetString(body, "newPassword"),
                        GetString(body, "confirmPassword"),
                        req.RemoteIp
                    ), null);
                    return;
                }
            }

            SendJson(stream, 404, new Dictionary<string, object> { { "ok", false }, { "error", "API endpoint not found." } }, null);
        }

        private void ServeHtmlFile(string fileName, NetworkStream stream)
        {
            string fullPath = Path.Combine(_publicDir, fileName);
            if (!File.Exists(fullPath))
            {
                SendText(stream, 404, "Not Found", "text/plain; charset=utf-8", "Missing HTML file.");
                return;
            }
            byte[] bytes = File.ReadAllBytes(fullPath);
            SendBytes(stream, 200, "OK", "text/html; charset=utf-8", bytes, null, "no-store");
        }

        private void ServeStaticFile(string reqPath, NetworkStream stream)
        {
            if (reqPath == "/favicon.ico")
            {
                SendBytes(stream, 204, "No Content", "image/x-icon", new byte[0], null, "public, max-age=3600");
                return;
            }

            string rel = reqPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
            string fullPath = Path.GetFullPath(Path.Combine(_publicDir, rel));
            string rootFull = Path.GetFullPath(_publicDir);
            if (!fullPath.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
            {
                SendText(stream, 404, "Not Found", "text/plain; charset=utf-8", "File not found.");
                return;
            }

            string contentType = "application/octet-stream";
            if (fullPath.EndsWith(".css", StringComparison.OrdinalIgnoreCase)) contentType = "text/css; charset=utf-8";
            else if (fullPath.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) contentType = "application/javascript; charset=utf-8";
            else if (fullPath.EndsWith(".svg", StringComparison.OrdinalIgnoreCase)) contentType = "image/svg+xml";

            byte[] bytes = File.ReadAllBytes(fullPath);
            SendBytes(stream, 200, "OK", contentType, bytes, null, "no-cache");
        }

        private void SendServiceResult(NetworkStream stream, ServiceResult res, string setCookie)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["ok"] = res.Ok;
            if (res.Error != null) payload["error"] = res.Error;
            if (res.Data != null) payload["data"] = res.Data;
            SendJson(stream, res.StatusCode, payload, setCookie);
        }

        private void SendJson(NetworkStream stream, int statusCode, object payload, string setCookie)
        {
            string json = _json.Serialize(payload);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            SendBytes(stream, statusCode, GetStatusText(statusCode), "application/json; charset=utf-8", bytes, setCookie, "no-store");
        }

        private void SendText(NetworkStream stream, int statusCode, string statusText, string contentType, string body)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(body);
            SendBytes(stream, statusCode, statusText, contentType, bytes, null, "no-store");
        }

        private void SendRedirect(NetworkStream stream, string location)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("HTTP/1.1 302 Found\r\n");
            sb.Append("Location: ").Append(location).Append("\r\n");
            sb.Append("Cache-Control: no-store\r\n");
            sb.Append("Content-Length: 0\r\n");
            sb.Append("Connection: close\r\n\r\n");
            byte[] bytes = Encoding.ASCII.GetBytes(sb.ToString());
            stream.Write(bytes, 0, bytes.Length);
        }

        private void SendBytes(NetworkStream stream, int statusCode, string statusText, string contentType, byte[] body, string setCookie, string cacheControl)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(statusCode).Append(" ").Append(statusText).Append("\r\n");
            sb.Append("Content-Type: ").Append(contentType).Append("\r\n");
            sb.Append("Content-Length: ").Append(body.Length).Append("\r\n");
            sb.Append("Cache-Control: ").Append(cacheControl ?? "no-store").Append("\r\n");
            sb.Append("X-Frame-Options: DENY\r\n");
            sb.Append("X-Content-Type-Options: nosniff\r\n");
            sb.Append("Referrer-Policy: strict-origin-when-cross-origin\r\n");
            sb.Append("Permissions-Policy: camera=(), microphone=(), geolocation=()\r\n");
            sb.Append("Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'\r\n");
            if (_config.secureCookies)
            {
                sb.Append("Strict-Transport-Security: max-age=31536000; includeSubDomains\r\n");
            }
            if (!string.IsNullOrEmpty(setCookie))
            {
                sb.Append("Set-Cookie: ").Append(setCookie).Append("\r\n");
            }
            sb.Append("Connection: close\r\n\r\n");

            byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            if (body.Length > 0)
            {
                stream.Write(body, 0, body.Length);
            }
        }

        private string BuildSessionCookie(string token, int maxAgeSeconds, bool isSecure)
        {
            string secureAttr = isSecure ? "; Secure" : "";
            return string.Format("{0}={1}; Path=/; HttpOnly; SameSite=Lax; Max-Age={2}{3}", SessionCookieName, token, maxAgeSeconds, secureAttr);
        }

        private Dictionary<string, object> ParseJsonBody(string body)
        {
            if (string.IsNullOrEmpty(body)) return new Dictionary<string, object>();
            try
            {
                Dictionary<string, object> dict = _json.Deserialize<Dictionary<string, object>>(body);
                return dict ?? new Dictionary<string, object>();
            }
            catch
            {
                return new Dictionary<string, object>();
            }
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return "";
            return dict[key].ToString();
        }

        private static long GetLong(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return 0L;
            long val;
            if (long.TryParse(dict[key].ToString(), out val)) return val;
            return 0L;
        }

        private static bool? GetNullableBool(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return null;
            bool b;
            if (bool.TryParse(dict[key].ToString(), out b)) return b;
            return null;
        }

        private static List<string> GetStringList(Dictionary<string, object> dict, string key)
        {
            List<string> list = new List<string>();
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return list;
            object[] arr = dict[key] as object[];
            if (arr != null)
            {
                for (int i = 0; i < arr.Length; i++)
                {
                    if (arr[i] != null) list.Add(arr[i].ToString());
                }
                return list;
            }
            System.Collections.ArrayList al = dict[key] as System.Collections.ArrayList;
            if (al != null)
            {
                for (int i = 0; i < al.Count; i++)
                {
                    if (al[i] != null) list.Add(al[i].ToString());
                }
            }
            return list;
        }

        private static string GetStatusText(int code)
        {
            switch (code)
            {
                case 200: return "OK";
                case 201: return "Created";
                case 204: return "No Content";
                case 302: return "Found";
                case 400: return "Bad Request";
                case 401: return "Unauthorized";
                case 403: return "Forbidden";
                case 404: return "Not Found";
                case 409: return "Conflict";
                case 423: return "Locked";
                default: return "Internal Server Error";
            }
        }
    }
}
