(function () {
  "use strict";

  const form = document.getElementById("login-form");
  const usernameInput = document.getElementById("username");
  const passwordInput = document.getElementById("password");
  const toggleBtn = document.getElementById("toggle-pw");
  const submitBtn = document.getElementById("login-submit");
  const errorBox = document.getElementById("login-error");

  // Informational capability tabs on login screen
  const tabPills = document.querySelectorAll(".login-tab-pill");
  const infoPanels = {
    balance: document.getElementById("info-panel-balance"),
    refunds: document.getElementById("info-panel-refunds"),
    profile: document.getElementById("info-panel-profile")
  };

  tabPills.forEach(function (pill) {
    pill.addEventListener("click", function () {
      const key = pill.getAttribute("data-info-tab");
      tabPills.forEach(function (p) {
        const active = p === pill;
        p.classList.toggle("active", active);
        p.setAttribute("aria-selected", active ? "true" : "false");
      });
      Object.keys(infoPanels).forEach(function (k) {
        if (infoPanels[k]) {
          infoPanels[k].classList.toggle("hidden", k !== key);
        }
      });
    });
  });

  toggleBtn.addEventListener("click", function () {
    const isPassword = passwordInput.type === "password";
    passwordInput.type = isPassword ? "text" : "password";
    toggleBtn.textContent = isPassword ? "Hide" : "Show";
  });

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    errorBox.classList.add("hidden");
    errorBox.textContent = "";

    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    if (!username || !password) {
      errorBox.textContent = "Please enter both your username and password.";
      errorBox.classList.remove("hidden");
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Signing In...";

    try {
      const data = await window.P2FApi.request("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: username, password: password })
      });
      window.location.href = data.redirectTo || "/";
    } catch (err) {
      errorBox.textContent = err.message || "Unable to sign in.";
      errorBox.classList.remove("hidden");
      submitBtn.disabled = false;
      submitBtn.textContent = "Sign In";
    }
  });
})();
