(function () {
  "use strict";

  const api = window.P2FApi;
  let state = {
    overview: null,
    refunds: null,
    profile: null,
    showFullAccount: false,
    selectedPaymentIds: new Set(),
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
    if (tabName === "refund") loadRefunds();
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

  // Request for Refund Tab Rendering
  function updateRefundSelectionSummary() {
    const data = state.refunds;
    if (!data) return;

    let selectedCents = 0;
    let count = 0;
    let eligibleCount = 0;
    (data.payments || []).forEach(function (p) {
      if (p.eligible) {
        eligibleCount++;
        if (state.selectedPaymentIds.has(p.id)) {
          count++;
          selectedCents += Number(p.amountCents || 0);
        }
      }
    });

    const masterCb = document.getElementById("refund-select-all-cb");
    if (masterCb) {
      masterCb.disabled = eligibleCount === 0;
      masterCb.checked = eligibleCount > 0 && count === eligibleCount;
      masterCb.indeterminate = count > 0 && count < eligibleCount;
    }

    document.getElementById("selected-count").textContent = String(count);
    document.getElementById("selected-total").textContent = api.formatUsd(selectedCents);
    document.getElementById("submit-refund-btn").disabled = count === 0;
    const allBtn = document.getElementById("request-refund-all-btn");
    if (allBtn) {
      allBtn.disabled = eligibleCount === 0;
    }
  }

  function renderRefundStatusCell(status) {
    const s = String(status || "").toUpperCase();
    if (s === "PENDING_REVIEW" || s === "PENDING") {
      return api.statusBadge(s) + '<div class="refund-subnote">Refer to refund manager</div>';
    }
    return api.statusBadge(s);
  }

  function renderRefunds() {
    const data = state.refunds;
    if (!data) return;

    document.getElementById("refund-eligible-total").textContent = api.formatUsd(data.balance.eligibleForRefundCents);
    document.getElementById("refund-payout-destination").textContent = data.payoutDestination || "Verified Account";

    const requests = data.refundRequests || [];
    const pendingReqs = requests.filter(function (r) {
      return r.status === "PENDING_REVIEW" || r.status === "PENDING";
    });
    const statusBanner = document.getElementById("refund-status-banner");
    const statusSummary = document.getElementById("refund-status-summary");
    if (pendingReqs.length > 0) {
      let pendingSum = 0;
      pendingReqs.forEach(function (r) { pendingSum += Number(r.amountCents || 0); });
      statusSummary.textContent =
        pendingReqs.length + " pending refund request(s) totaling " + api.formatUsd(pendingSum) + ".";
      statusBanner.classList.remove("hidden");
    } else {
      statusBanner.classList.add("hidden");
    }

    const paymentsBody = document.getElementById("refund-payments-body");
    const payments = data.payments || [];
    if (payments.length === 0) {
      paymentsBody.innerHTML = '<tr><td colspan="5" class="empty-state-cell" style="color: var(--text-muted);">No payments found.</td></tr>';
    } else {
      paymentsBody.innerHTML = payments.map(function (p) {
        const checked = p.eligible && state.selectedPaymentIds.has(p.id) ? "checked" : "";
        const disabled = p.eligible ? "" : "disabled";
        return (
          "<tr>" +
          '<td data-label="Select"><input type="checkbox" class="refund-pay-cb" data-id="' + api.escapeHtml(p.id) + '" ' + checked + " " + disabled + " /></td>" +
          '<td data-label="Reference" class="tabular" style="font-weight: 600;">' + api.escapeHtml(p.referenceCode) + "</td>" +
          '<td data-label="Service">' + api.escapeHtml(p.serviceDescription) + "</td>" +
          '<td data-label="Refund Status">' + renderRefundStatusCell(p.refundStatus) + "</td>" +
          '<td data-label="Amount (USD)" class="text-right tabular" style="font-weight: 700;">' + api.formatUsd(p.amountCents) + "</td>" +
          "</tr>"
        );
      }).join("");

      paymentsBody.querySelectorAll(".refund-pay-cb").forEach(function (cb) {
        cb.addEventListener("change", function () {
          const id = cb.getAttribute("data-id");
          if (cb.checked) state.selectedPaymentIds.add(id);
          else state.selectedPaymentIds.delete(id);
          updateRefundSelectionSummary();
        });
      });
    }

    const historyBody = document.getElementById("refund-history-body");
    if (requests.length === 0) {
      historyBody.innerHTML = '<tr><td colspan="6" class="empty-state-cell" style="color: var(--text-muted);">No refund requests submitted yet.</td></tr>';
    } else {
      historyBody.innerHTML = requests.map(function (r) {
        return (
          "<tr>" +
          '<td data-label="Refund Ref" class="tabular" style="font-weight: 600;">' + api.escapeHtml(r.referenceCode) + "</td>" +
          '<td data-label="Reason">' + api.escapeHtml(r.reason) + "</td>" +
          '<td data-label="Destination">' + api.escapeHtml(r.payoutDestination) + "</td>" +
          '<td data-label="Status"><div>' + renderRefundStatusCell(r.status) + "</div></td>" +
          '<td data-label="Manager Notes" style="color: var(--text-secondary);">' + api.escapeHtml(r.adminNotes || "—") + "</td>" +
          '<td data-label="Amount (USD)" class="text-right tabular" style="font-weight: 700;">' + api.formatUsd(r.amountCents) + "</td>" +
          "</tr>"
        );
      }).join("");
    }

    updateRefundSelectionSummary();
  }

  document.getElementById("select-all-eligible-btn").addEventListener("click", function () {
    if (!state.refunds) return;
    (state.refunds.payments || []).forEach(function (p) {
      if (p.eligible) state.selectedPaymentIds.add(p.id);
    });
    renderRefunds();
  });

  document.getElementById("refund-select-all-cb").addEventListener("change", function (e) {
    if (!state.refunds) return;
    if (e.target.checked) {
      (state.refunds.payments || []).forEach(function (p) {
        if (p.eligible) state.selectedPaymentIds.add(p.id);
      });
    } else {
      state.selectedPaymentIds.clear();
    }
    renderRefunds();
  });

  document.getElementById("clear-selected-btn").addEventListener("click", function () {
    state.selectedPaymentIds.clear();
    renderRefunds();
  });

  async function submitRefundPaymentIds(paymentIds) {
    const alertBox = document.getElementById("refund-alert");
    alertBox.className = "alert hidden";
    if (!paymentIds || paymentIds.length === 0) return;

    const btn = document.getElementById("submit-refund-btn");
    const allBtn = document.getElementById("request-refund-all-btn");
    btn.disabled = true;
    btn.textContent = "Submitting...";
    if (allBtn) allBtn.disabled = true;

    try {
      const reason = document.getElementById("refund-reason").value;
      const notes = document.getElementById("refund-notes").value;
      const res = await api.request("/api/client/refunds", {
        method: "POST",
        body: JSON.stringify({ paymentIds: paymentIds, reason: reason, notes: notes })
      });
      state.selectedPaymentIds.clear();
      document.getElementById("refund-notes").value = "";
      alertBox.innerHTML = "<strong>Pending</strong><br>Refer to refund manager (" + res.created.length + " payment(s) submitted).";
      alertBox.className = "alert alert-info";
      await Promise.all([loadRefunds(), loadOverview()]);
    } catch (err) {
      alertBox.textContent = err.message || "Could not submit refund request.";
      alertBox.className = "alert alert-error";
    } finally {
      btn.textContent = "Submit Selected Refund";
      updateRefundSelectionSummary();
    }
  }

  document.getElementById("request-refund-all-btn").addEventListener("click", function () {
    if (!state.refunds) return;
    const allEligibleIds = (state.refunds.payments || [])
      .filter(function (p) { return p.eligible; })
      .map(function (p) { return p.id; });
    if (allEligibleIds.length === 0) return;
    submitRefundPaymentIds(allEligibleIds);
  });

  document.getElementById("refund-request-form").addEventListener("submit", function (e) {
    e.preventDefault();
    submitRefundPaymentIds(Array.from(state.selectedPaymentIds));
  });

  async function loadRefunds() {
    try {
      state.refunds = await api.request("/api/client/refunds");
      renderRefunds();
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
