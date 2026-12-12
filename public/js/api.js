(function (window) {
  "use strict";

  async function apiRequest(url, options) {
    const opts = Object.assign(
      {
        method: "GET",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" }
      },
      options || {}
    );

    const response = await fetch(url, opts);
    let payload = null;
    try {
      payload = await response.json();
    } catch (e) {
      payload = { ok: false, error: "Unexpected server response." };
    }

    if (response.status === 401 && window.location.pathname !== "/login") {
      window.location.href = "/login";
      throw new Error("Session expired.");
    }

    if (!response.ok || !payload.ok) {
      throw new Error(payload.error || "Request failed.");
    }
    return payload.data;
  }

  function formatUsd(cents) {
    const num = Number(cents || 0) / 100;
    return num.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function formatDateOnly(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "2-digit"
    });
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function statusBadge(status) {
    const s = String(status || "").toUpperCase();
    if (s === "VERIFIED" || s === "COMPLETED") {
      return '<span class="badge badge-success">' + escapeHtml(s.replace(/_/g, " ")) + "</span>";
    }
    if (s === "PENDING_REVIEW" || s === "PENDING") {
      return '<span class="badge badge-warning">Pending</span>';
    }
    if (s === "PROCESSING") {
      return '<span class="badge badge-warning">Processing</span>';
    }
    if (s === "DECLINED" || s === "LOCKED" || s === "INACTIVE") {
      return '<span class="badge badge-danger">' + escapeHtml(s.replace(/_/g, " ")) + "</span>";
    }
    if (s === "ELIGIBLE") {
      return '<span class="badge badge-info">Eligible</span>';
    }
    return '<span class="badge badge-neutral">' + escapeHtml(s === "NONE" ? "Paid" : s.replace(/_/g, " ")) + "</span>";
  }

  window.P2FApi = {
    request: apiRequest,
    formatUsd: formatUsd,
    formatDateTime: formatDateTime,
    formatDateOnly: formatDateOnly,
    escapeHtml: escapeHtml,
    statusBadge: statusBadge
  };
})(window);
