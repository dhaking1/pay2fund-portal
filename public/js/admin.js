(function () {
  "use strict";

  const api = window.P2FApi;
  let dashboard = null;

  const tabBtns = document.querySelectorAll(".tab-btn");
  const panels = document.querySelectorAll(".tab-panel");

  tabBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      const target = btn.getAttribute("data-tab");
      tabBtns.forEach(function (b) { b.classList.toggle("active", b === btn); });
      panels.forEach(function (p) { p.classList.toggle("hidden", p.id !== "admin-tab-" + target); });
    });
  });

  function showGlobalAlert(message, isError) {
    const box = document.getElementById("admin-global-alert");
    box.textContent = message;
    box.className = "alert " + (isError ? "alert-error" : "alert-success");
  }

  document.getElementById("admin-logout-btn").addEventListener("click", async function () {
    try { await api.request("/api/auth/logout", { method: "POST", body: "{}" }); } catch (e) {}
    window.location.href = "/login";
  });

  document.getElementById("admin-refresh-btn").addEventListener("click", loadDashboard);

  document.getElementById("admin-reset-refunds-btn").addEventListener("click", async function () {
    if (!window.confirm("Reset and clear all client refund requests? Client balances and payments will return to pre-refund state.")) {
      return;
    }
    try {
      const res = await api.request("/api/admin/refunds/reset", {
        method: "POST",
        body: JSON.stringify({})
      });
      showGlobalAlert("Cleared " + (res.removedCount || 0) + " refund request(s).", false);
      await loadDashboard();
    } catch (err) {
      showGlobalAlert(err.message || "Failed to reset refund requests.", true);
    }
  });

  function renderDashboard() {
    if (!dashboard) return;
    const k = dashboard.kpis;
    document.getElementById("kpi-clients").textContent = String(k.totalClients || 0);
    document.getElementById("kpi-paid").textContent = api.formatUsd(k.totalEscrowPaidCents);
    document.getElementById("kpi-pending").textContent = api.formatUsd(k.totalPendingRefundsCents);
    document.getElementById("kpi-completed").textContent = api.formatUsd(k.totalCompletedRefundsCents);

    renderRefundQueue();
    renderClientsAndPayments();
    renderAuditLogs();
  }

  function renderRefundQueue() {
    const tbody = document.getElementById("admin-refunds-body");
    const refunds = dashboard.refundRequests || [];
    if (refunds.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="color: var(--text-muted);">No refund requests in queue.</td></tr>';
      return;
    }

    tbody.innerHTML = refunds.map(function (r) {
      const statuses = ["PENDING_REVIEW", "PROCESSING", "COMPLETED", "DECLINED"];
      const optionsHtml = statuses.map(function (st) {
        const sel = st === r.status ? "selected" : "";
        return '<option value="' + st + '" ' + sel + ">" + st.replace(/_/g, " ") + "</option>";
      }).join("");

      return (
        "<tr>" +
        '<td class="tabular" style="font-weight: 600;">' + api.escapeHtml(r.referenceCode) + "<br><small style='color:var(--text-muted)'>" + api.escapeHtml(api.formatDateTime(r.requestedAtUtc)) + "</small></td>" +
        "<td>" + api.escapeHtml(r.clientName) + "</td>" +
        '<td class="tabular">' + api.escapeHtml(r.paymentRef) + "</td>" +
        "<td><strong>" + api.escapeHtml(r.reason) + "</strong><br><small style='color:var(--text-secondary)'>" + api.escapeHtml(r.notes || "No notes") + "</small></td>" +
        '<td class="tabular" style="font-weight: 700;">' + api.formatUsd(r.amountCents) + "</td>" +
        "<td>" + api.statusBadge(r.status) + "</td>" +
        '<td><div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">' +
        '<select class="form-control refund-status-sel" data-id="' + api.escapeHtml(r.id) + '" style="width:150px; padding:6px 8px; font-size:12px;">' + optionsHtml + "</select>" +
        '<input type="text" class="form-control refund-note-inp" data-id="' + api.escapeHtml(r.id) + '" value="' + api.escapeHtml(r.adminNotes || "") + '" placeholder="Admin note" style="width:140px; padding:6px 8px; font-size:12px;" />' +
        '<button type="button" class="btn btn-primary btn-sm save-refund-btn" data-id="' + api.escapeHtml(r.id) + '">Save</button>' +
        "</div></td>" +
        "</tr>"
      );
    }).join("");

    tbody.querySelectorAll(".save-refund-btn").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        const id = btn.getAttribute("data-id");
        const sel = tbody.querySelector('.refund-status-sel[data-id="' + id + '"]');
        const inp = tbody.querySelector('.refund-note-inp[data-id="' + id + '"]');
        btn.disabled = true;
        try {
          await api.request("/api/admin/refunds/update", {
            method: "POST",
            body: JSON.stringify({ refundId: id, status: sel.value, adminNotes: inp.value })
          });
          showGlobalAlert("Refund status updated.", false);
          await loadDashboard();
        } catch (err) {
          showGlobalAlert(err.message, true);
          btn.disabled = false;
        }
      });
    });
  }

  function renderClientsAndPayments() {
    const clients = dashboard.clients || [];
    const clientSelect = document.getElementById("pay-client-select");
    clientSelect.innerHTML = clients.map(function (c) {
      const name = c.profile ? c.profile.fullName : c.username;
      return '<option value="' + api.escapeHtml(c.userId) + '">' + api.escapeHtml(name + " (" + c.username + ")") + "</option>";
    }).join("");

    const tbody = document.getElementById("admin-clients-body");
    tbody.innerHTML = clients.map(function (c) {
      const p = c.profile || {};
      const b = c.balance || {};
      const nextVer = p.verificationStatus === "VERIFIED" ? "PENDING" : "VERIFIED";
      const nextActive = !c.isActive;
      return (
        "<tr>" +
        "<td><strong>" + api.escapeHtml(p.fullName || c.username) + "</strong><br><small style='color:var(--text-muted)'>" + api.escapeHtml(c.username) + " &middot; " + api.escapeHtml(p.clientCode || "") + "</small></td>" +
        '<td class="tabular">' + api.escapeHtml(p.accountNumber || "—") + "<br><small style='color:var(--text-muted)'>Routing: " + api.escapeHtml(p.routingNumber || "—") + "</small></td>" +
        '<td class="tabular" style="font-weight:700;">' + api.formatUsd(b.availableBalanceCents) + "</td>" +
        '<td class="tabular">' + api.formatUsd(b.pendingRefundCents) + "</td>" +
        "<td>" + api.statusBadge(p.verificationStatus) + "</td>" +
        "<td>" + api.statusBadge(c.isActive ? "VERIFIED" : "INACTIVE") + "</td>" +
        '<td><div style="display:flex; gap:6px; flex-wrap:wrap;">' +
        '<button type="button" class="btn btn-secondary btn-sm toggle-ver-btn" data-id="' + api.escapeHtml(c.userId) + '" data-next="' + nextVer + '">' + (p.verificationStatus === "VERIFIED" ? "Set Pending" : "Verify") + "</button>" +
        '<button type="button" class="btn btn-secondary btn-sm toggle-act-btn" data-id="' + api.escapeHtml(c.userId) + '" data-next="' + nextActive + '">' + (c.isActive ? "Disable" : "Enable") + "</button>" +
        '<button type="button" class="btn btn-secondary btn-sm reset-pw-btn" data-id="' + api.escapeHtml(c.userId) + '" data-user="' + api.escapeHtml(c.username) + '">Reset PW</button>' +
        "</div></td>" +
        "</tr>"
      );
    }).join("");

    tbody.querySelectorAll(".toggle-ver-btn").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        try {
          await api.request("/api/admin/clients/status", {
            method: "POST",
            body: JSON.stringify({ clientUserId: btn.getAttribute("data-id"), verificationStatus: btn.getAttribute("data-next") })
          });
          showGlobalAlert("Client verification updated.", false);
          await loadDashboard();
        } catch (err) {
          showGlobalAlert(err.message, true);
        }
      });
    });

    tbody.querySelectorAll(".toggle-act-btn").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        try {
          await api.request("/api/admin/clients/status", {
            method: "POST",
            body: JSON.stringify({ clientUserId: btn.getAttribute("data-id"), isActive: btn.getAttribute("data-next") === "true" })
          });
          showGlobalAlert("Client account status updated.", false);
          await loadDashboard();
        } catch (err) {
          showGlobalAlert(err.message, true);
        }
      });
    });

    tbody.querySelectorAll(".reset-pw-btn").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        const uname = btn.getAttribute("data-user");
        const npw = window.prompt("Enter new password for " + uname + " (min 8 chars, upper, lower, digit):");
        if (!npw) return;
        try {
          await api.request("/api/admin/clients/reset-password", {
            method: "POST",
            body: JSON.stringify({ clientUserId: btn.getAttribute("data-id"), newPassword: npw })
          });
          showGlobalAlert("Password reset for " + uname + ".", false);
        } catch (err) {
          showGlobalAlert(err.message, true);
        }
      });
    });

    const payBody = document.getElementById("admin-payments-body");
    const payments = dashboard.payments || [];
    payBody.innerHTML = payments.map(function (p) {
      return (
        "<tr>" +
        '<td class="tabular" style="font-weight:600;">' + api.escapeHtml(p.referenceCode) + "</td>" +
        "<td>" + api.escapeHtml(p.clientName) + "</td>" +
        "<td>" + api.escapeHtml(api.formatDateOnly(p.paidAtUtc)) + "</td>" +
        "<td>" + api.escapeHtml(p.serviceDescription) + "</td>" +
        "<td>" + api.statusBadge(p.status) + "</td>" +
        '<td class="text-right tabular" style="font-weight:700;">' + api.formatUsd(p.amountCents) + "</td>" +
        "</tr>"
      );
    }).join("");
  }

  function renderAuditLogs() {
    const tbody = document.getElementById("admin-audit-body");
    const logs = dashboard.auditLogs || [];
    tbody.innerHTML = logs.map(function (l) {
      return (
        "<tr>" +
        "<td>" + api.escapeHtml(api.formatDateTime(l.createdAtUtc)) + "</td>" +
        "<td>" + api.escapeHtml(l.actorUsername) + "</td>" +
        '<td><span class="badge badge-info">' + api.escapeHtml(l.action) + "</span></td>" +
        "<td>" + api.escapeHtml(l.targetType + " (" + l.targetId + ")") + "</td>" +
        "<td>" + api.escapeHtml(l.details) + "</td>" +
        "</tr>"
      );
    }).join("");
  }

  document.getElementById("admin-add-payment-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    const clientUserId = document.getElementById("pay-client-select").value;
    const usdVal = parseFloat(document.getElementById("pay-amount-usd").value);
    const amountCents = Math.round(usdVal * 100);
    const serviceDescription = document.getElementById("pay-description").value;

    try {
      await api.request("/api/admin/payments", {
        method: "POST",
        body: JSON.stringify({ clientUserId: clientUserId, amountCents: amountCents, serviceDescription: serviceDescription })
      });
      document.getElementById("admin-add-payment-form").reset();
      showGlobalAlert("Payment added to client ledger.", false);
      await loadDashboard();
    } catch (err) {
      showGlobalAlert(err.message, true);
    }
  });

  document.getElementById("admin-create-client-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    try {
      await api.request("/api/admin/clients", {
        method: "POST",
        body: JSON.stringify({
          fullName: document.getElementById("new-client-name").value,
          username: document.getElementById("new-client-username").value,
          password: document.getElementById("new-client-password").value,
          verificationStatus: document.getElementById("new-client-verification").value,
          email: document.getElementById("new-client-email").value,
          phone: document.getElementById("new-client-phone").value,
          accountNumber: document.getElementById("new-client-acct").value,
          routingNumber: document.getElementById("new-client-routing").value
        })
      });
      document.getElementById("admin-create-client-form").reset();
      document.getElementById("new-client-routing").value = "021000021";
      showGlobalAlert("Client account created.", false);
      await loadDashboard();
    } catch (err) {
      showGlobalAlert(err.message, true);
    }
  });

  document.getElementById("admin-password-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    try {
      await api.request("/api/admin/change-password", {
        method: "POST",
        body: JSON.stringify({
          currentPassword: document.getElementById("admin-curr-pw").value,
          newPassword: document.getElementById("admin-new-pw").value,
          confirmPassword: document.getElementById("admin-conf-pw").value
        })
      });
      document.getElementById("admin-password-form").reset();
      showGlobalAlert("Admin password updated.", false);
    } catch (err) {
      showGlobalAlert(err.message, true);
    }
  });

  async function loadDashboard() {
    try {
      dashboard = await api.request("/api/admin/dashboard");
      renderDashboard();
    } catch (err) {
      showGlobalAlert(err.message || "Unable to load admin dashboard.", true);
    }
  }

  loadDashboard();
})();
