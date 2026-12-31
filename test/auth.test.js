import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe("Auth Penonton: halaman login, register/login, sesi cookie, sinkronisasi & database driver", () => {
  let server;
  let baseUrl;
  let tempDataDir;
  let hashPassword;
  let verifyPassword;
  let sessionToken;
  let authCookie;

  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nodatanime-auth-test-"));
    process.env.DATA_DIR = tempDataDir;
    // Paksa driver lokal untuk test deterministik tanpa jaringan cloud.
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.APPWRITE_ENDPOINT;
    delete process.env.APPWRITE_PROJECT_ID;
    delete process.env.APPWRITE_API_KEY;
    delete process.env.APPWRITE_DATABASE_ID;
    delete process.env.AUTH_DB_DRIVER;
    delete process.env.AUTH_REQUIRE_CLOUD_DB;

    const authModule = await import("../src/services/authStore.js");
    hashPassword = authModule.hashPassword;
    verifyPassword = authModule.verifyPassword;

    const { createApp } = await import("../src/app.js");
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  function postJson(pathname, body, extraHeaders = {}) {
    return fetch(`${baseUrl}${pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...extraHeaders },
      body: JSON.stringify(body),
    });
  }

  function extractCookie(res) {
    const setCookie = res.headers.get("set-cookie") || "";
    const match = setCookie.match(/nd_session=([^;]+)/);
    return { setCookie, token: match ? match[1] : "" };
  }

  it("hashes passwords with scrypt and verifies them without storing plaintext", async () => {
    const stored = await hashPassword("rahasia123");
    assert.match(stored, /^scrypt\$16384\$8\$1\$/);
    assert.equal(stored.includes("rahasia123"), false);
    assert.equal(await verifyPassword("rahasia123", stored), true);
    assert.equal(await verifyPassword("salah-pass", stored), false);
  });

  it("serves the login page at /login, /masuk and /daftar", async () => {
    for (const route of ["/login", "/masuk", "/daftar"]) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `rute ${route} harus 200`);
      const html = await res.text();
      assert.match(html, /id="loginForm"/);
      assert.match(html, /id="registerForm"/);
      assert.match(html, /\/js\/login\.js/);
      assert.doesNotMatch(html, /Koleksi tersinkron|Riwayat lintas perangkat|Tersimpan aman di/);
      assert.doesNotMatch(html, /nd-login-perks|nd-login-dbnote|dbStatusText/);
      assert.doesNotMatch(html, /on(error|click|load)\s*=/i);
    }
  });

  it("reports anonymous auth status with the local-json database driver in tests", async () => {
    const res = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.data.authenticated, false);
    assert.equal(body.data.user, null);
    assert.equal(body.data.database.driver, "local-json");
    assert.equal(body.data.database.cloudConfigured, false);
  });

  it("registers a new account, sets an HttpOnly session cookie, and never leaks the password hash", async () => {
    const res = await postJson("/api/auth/register", {
      username: "PenontonTes",
      email: "Penonton@Test.dev",
      password: "rahasia123",
      displayName: "Penonton Tes",
    });
    assert.equal(res.status, 201);
    const rawText = await res.clone().text();
    assert.equal(rawText.includes("scrypt$"), false);
    assert.equal(rawText.includes("password_hash"), false);
    assert.equal(rawText.includes("rahasia123"), false);

    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.data.user.username, "penontontes");
    assert.equal(body.data.user.email, "penonton@test.dev");
    assert.equal(body.data.user.displayName, "Penonton Tes");

    const { setCookie, token } = extractCookie(res);
    assert.match(setCookie, /nd_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Path=\//);
    assert.ok(token.length >= 32);
    sessionToken = token;
    authCookie = `nd_session=${token}`;
  });

  it("rejects duplicate accounts, reserved usernames, and short passwords", async () => {
    const duplicate = await postJson("/api/auth/register", {
      username: "beda_nama",
      email: "penonton@test.dev",
      password: "rahasia123",
    });
    assert.equal(duplicate.status, 409);

    const reserved = await postJson("/api/auth/register", {
      username: "admin",
      email: "lain@test.dev",
      password: "rahasia123",
    });
    assert.equal(reserved.status, 400);

    const shortPassword = await postJson("/api/auth/register", {
      username: "nama_lain",
      email: "lain2@test.dev",
      password: "abc",
    });
    assert.equal(shortPassword.status, 400);
  });

  it("blocks cross-origin registration attempts (CSRF guard)", async () => {
    const res = await postJson(
      "/api/auth/register",
      { username: "penyerang", email: "evil@test.dev", password: "rahasia123" },
      { Origin: "https://evil-client.example" }
    );
    assert.equal(res.status, 403);
  });

  it("serves /api/auth/me with the session cookie and with a Bearer token, and rejects anonymous access", async () => {
    const anon = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(anon.status, 401);

    const byCookie = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: authCookie },
    });
    assert.equal(byCookie.status, 200);
    const cookieBody = await byCookie.json();
    assert.equal(cookieBody.data.user.email, "penonton@test.dev");

    const byBearer = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    assert.equal(byBearer.status, 200);
  });

  it("syncs watchlist & history to the account database and validates payloads", async () => {
    const unauthenticated = await fetch(`${baseUrl}/api/auth/data`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ watchlist: [] }),
    });
    assert.equal(unauthenticated.status, 401);

    const invalid = await fetch(`${baseUrl}/api/auth/data`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: authCookie },
      body: JSON.stringify({ watchlist: "bukan-array" }),
    });
    assert.equal(invalid.status, 400);

    const putRes = await fetch(`${baseUrl}/api/auth/data`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: authCookie },
      body: JSON.stringify({
        watchlist: [{ slug: "1piece-sub-indo", title: "One Piece" }],
        history: [{ slug: "bleach-sub-indo", title: "Bleach" }],
      }),
    });
    assert.equal(putRes.status, 200);
    const putBody = await putRes.json();
    assert.equal(putBody.data.watchlist[0].slug, "1piece-sub-indo");

    const getRes = await fetch(`${baseUrl}/api/auth/data`, {
      headers: { Cookie: authCookie },
    });
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.data.watchlist.length, 1);
    assert.equal(getBody.data.history[0].slug, "bleach-sub-indo");
  });

  it("rejects wrong passwords and accepts login by username or email", async () => {
    const wrong = await postJson("/api/auth/login", {
      login: "penonton@test.dev",
      password: "bukan-password",
    });
    assert.equal(wrong.status, 401);

    const byUsername = await postJson("/api/auth/login", {
      login: "penontontes",
      password: "rahasia123",
    });
    assert.equal(byUsername.status, 200);
    const { token } = extractCookie(byUsername);
    assert.ok(token.length >= 32);

    const byEmail = await postJson("/api/auth/login", {
      email: "penonton@test.dev",
      password: "rahasia123",
    });
    assert.equal(byEmail.status, 200);
  });

  it("exposes the auth database driver on /api/health without credentials", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.authDatabase.driver, "local-json");
    assert.equal(JSON.stringify(body).includes("service_role"), false);
  });

  it("invalidates the server-side session on logout", async () => {
    const res = await postJson(
      "/api/auth/logout",
      {},
      { Cookie: authCookie }
    );
    assert.equal(res.status, 200);
    const { setCookie } = extractCookie(res);
    assert.match(setCookie, /Max-Age=0/);

    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: authCookie },
    });
    assert.equal(meAfterLogout.status, 401);
  });
});
