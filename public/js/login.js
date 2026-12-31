/* Halaman Masuk/Daftar NodataNime — logika tab, validasi & auth API */
(function () {
  "use strict";

  var loginForm = document.getElementById("loginForm");
  var registerForm = document.getElementById("registerForm");
  var tabLoginBtn = document.getElementById("tabLoginBtn");
  var tabRegisterBtn = document.getElementById("tabRegisterBtn");
  var authMsg = document.getElementById("authMsg");
  var alreadyLogged = document.getElementById("alreadyLogged");
  var authForms = document.getElementById("authForms");
  var alreadyUserName = document.getElementById("alreadyUserName");
  var alreadyAvatar = document.getElementById("alreadyAvatar");
  var logoutBtn = document.getElementById("logoutBtn");
  var dbStatusText = document.getElementById("dbStatusText");
  var loginSubmitBtn = document.getElementById("loginSubmitBtn");
  var registerSubmitBtn = document.getElementById("registerSubmitBtn");

  function safeNextPath() {
    try {
      var next = new URLSearchParams(window.location.search).get("next") || "";
      if (/^\/[^\s\\/]/.test(next) && !next.startsWith("//") && !next.includes("://")) {
        return next;
      }
    } catch (err) {
      /* abaikan */
    }
    return "/";
  }

  function showMessage(text, isSuccess) {
    if (!authMsg) return;
    authMsg.textContent = text;
    authMsg.classList.toggle("is-success", Boolean(isSuccess));
    authMsg.hidden = false;
  }

  function hideMessage() {
    if (!authMsg) return;
    authMsg.hidden = true;
    authMsg.textContent = "";
    authMsg.classList.remove("is-success");
  }

  function switchTab(mode) {
    var isRegister = mode === "register";
    if (loginForm) loginForm.hidden = isRegister;
    if (registerForm) registerForm.hidden = !isRegister;
    if (tabLoginBtn) {
      tabLoginBtn.classList.toggle("is-active", !isRegister);
      tabLoginBtn.setAttribute("aria-selected", String(!isRegister));
    }
    if (tabRegisterBtn) {
      tabRegisterBtn.classList.toggle("is-active", isRegister);
      tabRegisterBtn.setAttribute("aria-selected", String(isRegister));
    }
    hideMessage();
    var focusTarget = isRegister
      ? document.getElementById("registerUsername")
      : document.getElementById("loginIdentifier");
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  function setBusy(button, busy, busyText, normalText) {
    if (!button) return;
    button.disabled = busy;
    button.textContent = busy ? busyText : normalText;
  }

  async function postJson(path, payload) {
    var res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    var json = null;
    try {
      json = await res.json();
    } catch (err) {
      json = null;
    }
    if (!res.ok || !json || json.ok !== true) {
      var message =
        (json && json.message) || "Terjadi kesalahan. Silakan coba lagi.";
      var error = new Error(message);
      error.status = res.status;
      throw error;
    }
    return json.data;
  }

  function databaseLabel(db) {
    if (!db) return "Database akun tidak diketahui.";
    var name =
      db.driver === "supabase"
        ? "Supabase (cloud gratis)"
        : db.driver === "appwrite"
          ? "Appwrite (cloud gratis)"
          : "database lokal server";
    var text = "Tersimpan aman di " + name + ".";
    if (db.fallbackLocal) {
      text += " Cloud sedang tidak terjangkau, mode cadangan lokal aktif.";
    }
    return text;
  }

  function showAlreadyLogged(user) {
    if (!user) return;
    if (alreadyLogged) alreadyLogged.hidden = false;
    if (authForms) authForms.hidden = true;
    var display = user.displayName || user.username || "Penonton";
    if (alreadyUserName) alreadyUserName.textContent = display;
    if (alreadyAvatar) {
      alreadyAvatar.textContent = display.trim().charAt(0).toUpperCase() || "N";
    }
  }

  async function checkStatus() {
    try {
      var res = await fetch("/api/auth/status", { credentials: "same-origin" });
      var json = await res.json();
      if (json && json.ok && json.data) {
        if (dbStatusText) dbStatusText.textContent = databaseLabel(json.data.database);
        if (json.data.authenticated && json.data.user) {
          showAlreadyLogged(json.data.user);
        }
      }
    } catch (err) {
      if (dbStatusText) {
        dbStatusText.textContent =
          "Tidak dapat memeriksa database saat ini. Pastikan koneksi internet aktif.";
      }
    }
  }

  /* Tab Masuk/Daftar */
  if (tabLoginBtn) {
    tabLoginBtn.addEventListener("click", function () {
      switchTab("login");
    });
  }
  if (tabRegisterBtn) {
    tabRegisterBtn.addEventListener("click", function () {
      switchTab("register");
    });
  }
  document.querySelectorAll("[data-auth-goto]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      switchTab(btn.getAttribute("data-auth-goto") === "register" ? "register" : "login");
    });
  });

  /* Tampilkan/sembunyikan kata sandi */
  document.querySelectorAll("[data-toggle-password-for]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var target = document.getElementById(btn.getAttribute("data-toggle-password-for"));
      if (!target) return;
      var willShow = target.type === "password";
      target.type = willShow ? "text" : "password";
      btn.setAttribute("aria-label", willShow ? "Sembunyikan kata sandi" : "Tampilkan kata sandi");
      btn.title = willShow ? "Sembunyikan kata sandi" : "Tampilkan kata sandi";
      target.focus({ preventScroll: true });
    });
  });

  /* Form Masuk */
  if (loginForm) {
    loginForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      hideMessage();
      var identifier = document.getElementById("loginIdentifier").value.trim();
      var password = document.getElementById("loginPassword").value;
      if (!identifier || !password) {
        showMessage("Email/username dan kata sandi wajib diisi.");
        return;
      }
      setBusy(loginSubmitBtn, true, "Memeriksa…", "Masuk");
      try {
        var data = await postJson("/api/auth/login", { login: identifier, password: password });
        var name = (data.user && (data.user.displayName || data.user.username)) || "Penonton";
        showMessage("Berhasil masuk sebagai " + name + ". Mengalihkan…", true);
        setTimeout(function () {
          window.location.href = safeNextPath();
        }, 450);
      } catch (err) {
        showMessage(err.message || "Gagal masuk. Silakan coba lagi.");
        setBusy(loginSubmitBtn, false, "", "Masuk");
      }
    });
  }

  /* Form Daftar */
  if (registerForm) {
    registerForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      hideMessage();
      var displayName = document.getElementById("registerDisplayName").value.trim();
      var username = document.getElementById("registerUsername").value.trim();
      var email = document.getElementById("registerEmail").value.trim();
      var password = document.getElementById("registerPassword").value;
      var confirm = document.getElementById("registerPasswordConfirm").value;
      if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) {
        showMessage("Username harus 3–24 karakter huruf, angka, atau garis bawah (_).");
        return;
      }
      if (password !== confirm) {
        showMessage("Konfirmasi kata sandi tidak sama dengan kata sandi.");
        return;
      }
      setBusy(registerSubmitBtn, true, "Membuat akun…", "Buat Akun Gratis");
      try {
        var data = await postJson("/api/auth/register", {
          displayName: displayName,
          username: username,
          email: email,
          password: password,
        });
        var name = (data.user && (data.user.displayName || data.user.username)) || "Penonton";
        showMessage("Akun berhasil dibuat. Selamat datang, " + name + "!", true);
        setTimeout(function () {
          window.location.href = safeNextPath();
        }, 600);
      } catch (err) {
        showMessage(err.message || "Gagal membuat akun. Silakan coba lagi.");
        setBusy(registerSubmitBtn, false, "", "Buat Akun Gratis");
      }
    });
  }

  /* Keluar dari panel "sudah masuk" */
  if (logoutBtn) {
    logoutBtn.addEventListener("click", async function () {
      logoutBtn.disabled = true;
      try {
        await postJson("/api/auth/logout", {});
      } catch (err) {
        /* tetap lanjutkan tampilan keluar */
      }
      window.location.href = "/login";
    });
  }

  /* Mode awal: /daftar langsung ke tab Daftar */
  if (window.location.pathname === "/daftar") {
    switchTab("register");
  }

  checkStatus();
})();
