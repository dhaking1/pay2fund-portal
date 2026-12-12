(function () {
  "use strict";

  const api = window.P2FApi;
  let state = {
    overview: null,
    profile: null,
    showFullAccount: false,
    activeTab: "home"
  };

  // Tab Navigation
  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabPanels = document.querySelectorAll(".tab-panel");

  function switchTab(tabName) {
    state.activeTab = tabName;
    tabBtns.forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === tabName);
    });
    tabPanels.forEach(function (panel) {
      panel.classList.toggle("hidden", panel.id !== "tab-" + tabName);
    });

    if (tabName === "home") loadOverview();
    if (tabName === "profile") loadProfile();
  }

  tabBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      switchTab(btn.getAttribute("data-tab"));
    });
  });

  // Logout
  document.getElementById("logout-btn").addEventListener("click", async function () {
    try {
      await api.request("/api/auth/logout", { method: "POST", body: "{}" });
    } catch (e) {
      // Ignore logout errors and redirect
    }
    window.location.href = "/login";
  });

  // Home Overview Rendering
  function renderOverview() {
    const data = state.overview;
    if (!data) return;

    const c = data.client;
    const b = data.balance;

    document.getElementById("header-client-pill").innerHTML =
      api.escapeHtml(c.fullName) + " &middot; " + api.escapeHtml(c.verificationStatus);
    document.getElementById("hero-client-name").textContent = c.fullName;
    document.getElementById("hero-last-updated").textContent = "Updated " + api.formatDateTime(data.serverTimeUtc);

    document.getElementById("hero-available-balance").textContent = api.formatUsd(b.availableBalanceCents);
    document.getElementById("metric-total-paid").textContent = api.formatUsd(b.totalPaidCents);
    document.getElementById("metric-pending-refunds").textContent = api.formatUsd(b.pendingRefundCents);
    document.getElementById("metric-total-refunded").textContent = api.formatUsd(b.totalRefundedCents);

    document.getElementById("acct-client-name").textContent = c.fullName;
    document.getElementById("acct-client-code").textContent = c.clientCode;
    document.getElementById("routing-number-display").textContent = c.routingNumber;
    document.getElementById("account-verified-badge").innerHTML = api.statusBadge(c.verificationStatus);
    document.getElementById("acct-number-display").textContent = state.showFullAccount
      ? c.accountNumber
      : c.accountNumberMasked;
    document.getElementById("toggle-acct-btn").textContent = state.showFullAccount ? "Hide" : "Show";

    renderTransactionTable();
  }

  function renderTransactionTable() {
    const data = state.overview;
    if (!data) return;

    const query = (document.getElementById("txn-search").value || "").trim().toLowerCase();
    const txns = (data.transactions || []).filter(function (t) {
      if (!query) return true;
      return (
        String(t.referenceCode || "").toLowerCase().includes(query) ||
        String(t.serviceDescription || "").toLowerCase().includes(query) ||
        String(t.refundStatus || "").toLowerCase().includes(query)
      );
    });

    const tbody = document.getElementById("txn-table-body");
    if (txns.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-state-cell" style="color: var(--text-muted);">No matching transactions found.</td></tr>';
      document.getElementById("txn-count").textContent = "0";
      document.getElementById("txn-total-sum").textContent = "$0.00";
      return;
    }

    let sumCents = 0;
    const rowsHtml = txns.map(function (t) {
      sumCents += Number(t.amountCents || 0);
      return (
        "<tr>" +
        '<td data-label="Reference" class="tabular" style="font-weight: 600; color: var(--brand-navy);">' + api.escapeHtml(t.referenceCode) + "</td>" +
        '<td data-label="Service">' + api.escapeHtml(t.serviceDescription) + "</td>" +
        '<td data-label="Payment Status">' + api.statusBadge(t.status) + "</td>" +
        '<td data-label="Refund Status">' + api.statusBadge(t.refundStatus) + "</td>" +
        '<td data-label="Amount (USD)" class="text-right tabular" style="font-weight: 700;">' + api.formatUsd(t.amountCents) + "</td>" +
        "</tr>"
      );
    }).join("");

    tbody.innerHTML = rowsHtml;
    document.getElementById("txn-count").textContent = String(txns.length);
    document.getElementById("txn-total-sum").textContent = api.formatUsd(sumCents);
  }

  document.getElementById("txn-search").addEventListener("input", renderTransactionTable);

  document.getElementById("toggle-acct-btn").addEventListener("click", function () {
    state.showFullAccount = !state.showFullAccount;
    renderOverview();
  });

  function copyWithFeedback(btn, text) {
    if (!text || !navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(function () {
      const orig = btn.textContent;
      btn.textContent = "Copied";
      setTimeout(function () { btn.textContent = orig; }, 1400);
    });
  }

  document.getElementById("copy-acct-btn").addEventListener("click", function () {
    if (state.overview) copyWithFeedback(this, state.overview.client.accountNumber);
  });

  document.getElementById("copy-routing-btn").addEventListener("click", function () {
    if (state.overview) copyWithFeedback(this, state.overview.client.routingNumber);
  });

  document.getElementById("refresh-overview-btn").addEventListener("click", loadOverview);

  async function loadOverview() {
    try {
      state.overview = await api.request("/api/client/overview");
      renderOverview();
    } catch (err) {
      console.error(err);
    }
  }

  // Profile & Security Tab
  function renderProfile() {
    const data = state.profile;
    if (!data || !data.profile) return;
    const p = data.profile;

    document.getElementById("profile-verified-badge").innerHTML = api.statusBadge(p.verificationStatus);
    document.getElementById("prof-full-name").textContent = p.fullName;
    document.getElementById("prof-username").textContent = data.username;
    document.getElementById("prof-client-code").textContent = p.clientCode;
    document.getElementById("prof-account-number").textContent = p.accountNumber;
    document.getElementById("prof-routing-number").textContent = p.routingNumber;
    document.getElementById("prof-payout-label").textContent = p.payoutMethodLabel || "—";
    document.getElementById("prof-last-login").textContent = api.formatDateTime(data.lastLoginUtc);
  }

  async function loadProfile() {
    try {
      state.profile = await api.request("/api/client/profile");
      renderProfile();
    } catch (err) {
      console.error(err);
    }
  }

  document.getElementById("change-password-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    const alertBox = document.getElementById("password-alert");
    alertBox.className = "alert hidden";

    const currentPassword = document.getElementById("current-password").value;
    const newPassword = document.getElementById("new-password").value;
    const confirmPassword = document.getElementById("confirm-password").value;

    const btn = document.getElementById("change-password-btn");
    btn.disabled = true;
    btn.textContent = "Updating...";

    try {
      const res = await api.request("/api/client/change-password", {
        method: "POST",
        body: JSON.stringify({
          currentPassword: currentPassword,
          newPassword: newPassword,
          confirmPassword: confirmPassword
        })
      });
      document.getElementById("change-password-form").reset();
      alertBox.textContent = res.message || "Password updated successfully.";
      alertBox.className = "alert alert-success";
    } catch (err) {
      alertBox.textContent = err.message || "Unable to update password.";
      alertBox.className = "alert alert-error";
    } finally {
      btn.disabled = false;
      btn.textContent = "Update Password";
    }
  });

  // Initial load + 12-second live balance refresh when on Home tab
  loadOverview();
  setInterval(function () {
    if (state.activeTab === "home") {
      loadOverview();
    }
  }, 12000);
})();
