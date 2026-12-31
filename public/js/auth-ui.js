/* UI Akun di beranda NodataNime: tombol Masuk / menu akun + sinkronisasi
   Koleksi & Riwayat (localStorage) ke database akun di server. */
(function () {
  "use strict";

  var WATCHLIST_KEY = "nodatanime_watchlist_v1";
  var HISTORY_KEY = "nodatanime_history_v1";
  var CHAT_NICK_KEY = "nodatanime_chat_nick_v1";
  var WATCHLIST_CAP = 100;
  var HISTORY_CAP = 60;
  var SYNC_POLL_MS = 4000;

  var authWrap = document.getElementById("authWrap");
  var authTopBtn = document.getElementById("authTopBtn");
  var authTopBtnLabel = document.getElementById("authTopBtnLabel");
  var authTopAvatar = document.getElementById("authTopAvatar");
  var authTopUserIcon = document.getElementById("authTopUserIcon");
  var authMenu = document.getElementById("authMenu");
  var authMenuName = document.getElementById("authMenuName");
  var authMenuEmail = document.getElementById("authMenuEmail");
  var authLogoutBtn = document.getElementById("authLogoutBtn");

  if (!authTopBtn) return;

  var currentUser = null;
  var syncEnabled = false;
  var lastSyncedRaw = "";
  var syncTimer = null;
  var nickPrefilled = false;

  function readArray(key) {
    try {
      var raw = localStorage.getItem(key);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  }

  function writeArray(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* mode privat penuh: abaikan */
    }
  }

  function currentRawSnapshot() {
    try {
      return (
        (localStorage.getItem(WATCHLIST_KEY) || "[]") +
        "|" +
        (localStorage.getItem(HISTORY_KEY) || "[]")
      );
    } catch (err) {
      return "";
    }
  }

  function itemKey(item) {
    if (!item || typeof item !== "object") return "";
    var candidates = [item.slug, item.id, item.title, item.name];
    for (var i = 0; i < candidates.length; i++) {
      if (typeof candidates[i] === "string" && candidates[i].trim()) {
        return candidates[i].trim().toLowerCase();
      }
      if (typeof candidates[i] === "number") return String(candidates[i]);
    }
    return "";
  }

  function unionByKey(localItems, serverItems, cap) {
    var seen = new Set();
    var merged = [];
    var combined = localItems.concat(serverItems);
    combined.forEach(function (item) {
      var key = itemKey(item);
      if (!key || seen.has(key)) return;
      seen.add(key);
      merged.push(item);
    });
    return merged.slice(0, cap);
  }

  async function pushUserData(watchlist, history) {
    var res = await fetch("/api/auth/data", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ watchlist: watchlist, history: history }),
    });
    if (res.status === 401) {
      syncEnabled = false;
      return null;
    }
    if (!res.ok) return null;
    try {
      var json = await res.json();
      return json && json.data ? json.data : null;
    } catch (err) {
      return null;
    }
  }

  async function initialSync() {
    try {
      var res = await fetch("/api/auth/data", { credentials: "same-origin" });
      if (!res.ok) {
        syncEnabled = false;
        return;
      }
      var json = await res.json();
      var serverData = (json && json.data) || {};
      var localWatchlist = readArray(WATCHLIST_KEY);
      var localHistory = readArray(HISTORY_KEY);
      var mergedWatchlist = unionByKey(
        localWatchlist,
        Array.isArray(serverData.watchlist) ? serverData.watchlist : [],
        WATCHLIST_CAP
      );
      var mergedHistory = unionByKey(
        localHistory,
        Array.isArray(serverData.history) ? serverData.history : [],
        HISTORY_CAP
      );
      writeArray(WATCHLIST_KEY, mergedWatchlist);
      writeArray(HISTORY_KEY, mergedHistory);
      lastSyncedRaw = currentRawSnapshot();
      syncEnabled = true;
      await pushUserData(mergedWatchlist, mergedHistory);
      lastSyncedRaw = currentRawSnapshot();
    } catch (err) {
      syncEnabled = false;
    }
  }

  function startSyncPolling() {
    if (syncTimer) return;
    syncTimer = setInterval(function () {
      if (!syncEnabled || !currentUser) return;
      var raw = currentRawSnapshot();
      if (raw === lastSyncedRaw) return;
      var watchlist = readArray(WATCHLIST_KEY).slice(0, WATCHLIST_CAP);
      var history = readArray(HISTORY_KEY).slice(0, HISTORY_CAP);
      pushUserData(watchlist, history).then(function (saved) {
        if (saved) lastSyncedRaw = currentRawSnapshot();
      });
    }, SYNC_POLL_MS);
  }

  function prefillChatNickname(user) {
    if (nickPrefilled || !user) return;
    nickPrefilled = true;
    try {
      if (localStorage.getItem(CHAT_NICK_KEY)) return;
      var display = user.displayName || user.username || "";
      if (!display) return;
      localStorage.setItem(CHAT_NICK_KEY, display);
      var input = document.getElementById("commNicknameInput");
      if (input && !input.value) input.value = display;
    } catch (err) {
      /* abaikan */
    }
  }

  function closeMenu() {
    if (authMenu) authMenu.hidden = true;
    authTopBtn.setAttribute("aria-expanded", "false");
  }

  function applyUser(user) {
    currentUser = user;
    if (!user) {
      if (authTopBtnLabel) authTopBtnLabel.textContent = "Masuk";
      if (authTopAvatar) authTopAvatar.hidden = true;
      if (authTopUserIcon) authTopUserIcon.hidden = false;
      authTopBtn.title = "Masuk ke akun NodataNime";
      authTopBtn.setAttribute("aria-label", "Masuk ke akun NodataNime");
      authTopBtn.classList.remove("is-logged");
      closeMenu();
      return;
    }
    var display = user.displayName || user.username || "Penonton";
    if (authTopBtnLabel) authTopBtnLabel.textContent = display;
    if (authTopAvatar) {
      authTopAvatar.textContent = display.trim().charAt(0).toUpperCase() || "N";
      authTopAvatar.hidden = false;
    }
    if (authTopUserIcon) authTopUserIcon.hidden = true;
    authTopBtn.title = "Akun " + display;
    authTopBtn.setAttribute("aria-label", "Menu akun " + display);
    authTopBtn.classList.add("is-logged");
    if (authMenuName) authMenuName.textContent = display;
    if (authMenuEmail) authMenuEmail.textContent = user.email || "";
    prefillChatNickname(user);
    initialSync().then(startSyncPolling);
  }

  authTopBtn.addEventListener("click", function (event) {
    if (!currentUser) return; /* anon: biarkan menuju /login */
    event.preventDefault();
    if (!authMenu) return;
    var willOpen = authMenu.hidden;
    authMenu.hidden = !willOpen;
    authTopBtn.setAttribute("aria-expanded", String(willOpen));
  });

  document.addEventListener("click", function (event) {
    if (!currentUser || !authMenu || authMenu.hidden) return;
    if (authWrap && !authWrap.contains(event.target)) closeMenu();
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeMenu();
  });

  if (authLogoutBtn) {
    authLogoutBtn.addEventListener("click", async function () {
      authLogoutBtn.disabled = true;
      try {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
      } catch (err) {
        /* tetap muat ulang ke keadaan anon */
      }
      window.location.reload();
    });
  }

  fetch("/api/auth/status", { credentials: "same-origin" })
    .then(function (res) {
      return res.ok ? res.json() : null;
    })
    .then(function (json) {
      if (json && json.data && json.data.authenticated) {
        applyUser(json.data.user);
      }
    })
    .catch(function () {
      /* offline: tombol tetap "Masuk" */
    });
})();
