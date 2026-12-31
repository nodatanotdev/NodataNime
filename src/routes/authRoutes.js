import { Router } from "express";
import {
  authStore,
  hashPassword,
  verifyPassword,
  DUMMY_PASSWORD_HASH,
  createSessionToken,
  hashSessionToken,
  getSessionTtlMs,
  toPublicUser,
} from "../services/authStore.js";
import { assertSameOriginJsonPost, resolveTrustedClientIp } from "./animeRoutes.js";

const SESSION_COOKIE = "nd_session";
const USERNAME_REGEX = /^[a-z0-9_]{3,24}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESERVED_USERNAME_REGEX =
  /^(admin|administrator|moderator|mod|official|system|root|staff|nodatanime|nodata|support|helpdesk)$/;

const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map();

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function assertRateLimit(key, maxPerMinute) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= RATE_WINDOW_MS) {
    bucket = { windowStart: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > maxPerMinute) {
    throw httpError(
      "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.",
      429
    );
  }
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) {
      if (now - v.windowStart >= RATE_WINDOW_MS) rateBuckets.delete(k);
    }
  }
}

function readStringField(body, field, { required = false, maxLen = 500 } = {}) {
  const raw = body?.[field];
  if (raw === undefined || raw === null || raw === "") {
    if (required) throw httpError(`Kolom '${field}' wajib diisi.`, 400);
    return "";
  }
  if (typeof raw !== "string") {
    throw httpError(`Format kolom '${field}' tidak valid.`, 400);
  }
  const value = raw.slice(0, maxLen);
  return value;
}

function sanitizeDisplayName(raw, fallback) {
  const cleaned = String(raw || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  return cleaned || fallback;
}

function normalizeUsername(raw) {
  const username = String(raw || "").trim().toLowerCase();
  if (!USERNAME_REGEX.test(username)) {
    throw httpError(
      "Username harus 3–24 karakter huruf kecil, angka, atau garis bawah (_).",
      400
    );
  }
  if (RESERVED_USERNAME_REGEX.test(username)) {
    throw httpError("Username tersebut dilindungi sistem. Gunakan username lain.", 400);
  }
  return username;
}

function normalizeEmail(raw) {
  const email = String(raw || "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    throw httpError("Format email tidak valid.", 400);
  }
  return email;
}

function validatePassword(raw) {
  const password = String(raw || "");
  if (password.length < 8 || password.length > 128) {
    throw httpError("Kata sandi harus 8–128 karakter.", 400);
  }
  return password;
}

function parseCookies(req) {
  const header = String(req.headers.cookie || "");
  const cookies = new Map();
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) cookies.set(name, value);
  }
  return cookies;
}

function getRequestSessionToken(req) {
  const authHeader = String(req.headers.authorization || "");
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return parseCookies(req).get(SESSION_COOKIE) || "";
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (forwardedProto === "https") return true;
  return Boolean(process.env.VERCEL);
}

function sessionCookieValue(req, token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

function setSessionCookie(req, res, token) {
  const maxAge = Math.floor(getSessionTtlMs() / 1000);
  res.setHeader("Set-Cookie", sessionCookieValue(req, token, maxAge));
}

function clearSessionCookie(req, res) {
  res.setHeader("Set-Cookie", sessionCookieValue(req, "", 0));
}

async function issueSession(req, res, userRecord) {
  const token = createSessionToken();
  const expiresAt = new Date(Date.now() + getSessionTtlMs()).toISOString();
  await authStore.createSession({
    user_id: userRecord.id,
    token_hash: hashSessionToken(token),
    expires_at: expiresAt,
  });
  setSessionCookie(req, res, token);
  return token;
}

async function resolveRequestUser(req) {
  const token = getRequestSessionToken(req);
  if (!token) return null;
  const found = await authStore.findSessionUser(hashSessionToken(token));
  if (!found) return null;
  return { ...found, token, tokenHash: hashSessionToken(token) };
}

export async function requireAuth(req, _res, next) {
  try {
    const resolved = await resolveRequestUser(req);
    if (!resolved) {
      throw httpError("Silakan masuk terlebih dahulu untuk melanjutkan.", 401);
    }
    req.auth = {
      user: toPublicUser(resolved.user),
      userRecord: resolved.user,
      tokenHash: resolved.tokenHash,
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

function sanitizeUserDataArray(raw, fieldName, maxItems) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw httpError(`Kolom '${fieldName}' harus berupa daftar (array).`, 400);
  }
  const cleaned = [];
  for (const item of raw.slice(0, maxItems)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const safeItem = {};
    for (const [key, value] of Object.entries(item)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (typeof value === "string") safeItem[key] = value.slice(0, 1000);
      else if (typeof value === "number" || typeof value === "boolean" || value === null)
        safeItem[key] = value;
      else if (Array.isArray(value))
        safeItem[key] = value
          .filter((v) => typeof v === "string")
          .map((v) => v.slice(0, 200))
          .slice(0, 20);
      // Nilai nested lain (objek dalam objek) sengaja dibuang demi ukuran aman.
      if (JSON.stringify(safeItem).length > 4000) break;
    }
    cleaned.push(safeItem);
  }
  return cleaned;
}

export const authRouter = Router();

authRouter.get("/auth/status", async (req, res, next) => {
  try {
    const driver = await authStore.getDriverInfoAsync().catch(() => authStore.getDriverInfo());
    let user = null;
    try {
      const resolved = await resolveRequestUser(req);
      user = resolved ? toPublicUser(resolved.user) : null;
    } catch {
      user = null;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      statusCode: 200,
      data: {
        authenticated: Boolean(user),
        user,
        database: {
          driver: driver.driver,
          configuredDriver: driver.configuredDriver,
          cloudConfigured: driver.cloudConfigured,
          fallbackLocal: driver.fallbackLocal,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/auth/register", async (req, res, next) => {
  try {
    assertSameOriginJsonPost(req);
    const ip = resolveTrustedClientIp(req);
    assertRateLimit(`register:${ip}`, 10);

    const username = normalizeUsername(
      readStringField(req.body, "username", { required: true, maxLen: 24 })
    );
    const email = normalizeEmail(
      readStringField(req.body, "email", { required: true, maxLen: 254 })
    );
    const password = validatePassword(
      readStringField(req.body, "password", { required: true, maxLen: 128 })
    );
    const displayName = sanitizeDisplayName(
      readStringField(req.body, "displayName", { maxLen: 40 }),
      username
    );

    const existingByEmail = await authStore.findUserByEmail(email);
    const existingByUsername = await authStore.findUserByUsername(username);
    if (existingByEmail || existingByUsername) {
      throw httpError("Email atau username sudah digunakan oleh akun lain.", 409);
    }

    const passwordHash = await hashPassword(password);
    let record;
    try {
      record = await authStore.createUser({
        email,
        username,
        display_name: displayName,
        password_hash: passwordHash,
      });
    } catch (err) {
      if (err?.code === "DUPLICATE_USER") {
        throw httpError("Email atau username sudah digunakan oleh akun lain.", 409);
      }
      throw err;
    }

    await authStore.touchLastLogin(record.id).catch(() => {});
    await issueSession(req, res, record);

    res.setHeader("Cache-Control", "no-store");
    res.status(201).json({
      ok: true,
      statusCode: 201,
      data: { user: toPublicUser(record) },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/auth/login", async (req, res, next) => {
  try {
    assertSameOriginJsonPost(req);
    const ip = resolveTrustedClientIp(req);
    assertRateLimit(`login:${ip}`, 20);

    const identifierRaw =
      readStringField(req.body, "login", { maxLen: 254 }) ||
      readStringField(req.body, "email", { maxLen: 254 }) ||
      readStringField(req.body, "username", { maxLen: 254 });
    if (!identifierRaw) {
      throw httpError("Kolom email/username wajib diisi.", 400);
    }
    const password = readStringField(req.body, "password", {
      required: true,
      maxLen: 128,
    });

    const identifier = identifierRaw.trim().toLowerCase();
    const record = identifier.includes("@")
      ? await authStore.findUserByEmail(identifier)
      : await authStore.findUserByUsername(identifier);

    const isValid = await verifyPassword(
      password,
      record?.password_hash || DUMMY_PASSWORD_HASH
    );
    if (!record || !isValid) {
      throw httpError("Email/username atau kata sandi salah.", 401);
    }

    await authStore.touchLastLogin(record.id).catch(() => {});
    await issueSession(req, res, record);

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      statusCode: 200,
      data: { user: toPublicUser(record) },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/auth/logout", async (req, res, next) => {
  try {
    assertSameOriginJsonPost(req);
    const token = getRequestSessionToken(req);
    if (token) {
      await authStore.deleteSession(hashSessionToken(token)).catch(() => {});
    }
    clearSessionCookie(req, res);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      statusCode: 200,
      data: { message: "Berhasil keluar dari akun." },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/auth/me", requireAuth, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ok: true,
    statusCode: 200,
    data: { user: req.auth.user },
  });
});

authRouter.get("/auth/data", requireAuth, async (req, res, next) => {
  try {
    const data = await authStore.getUserData(req.auth.userRecord.id);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      statusCode: 200,
      data: {
        watchlist: data.watchlist || [],
        history: data.history || [],
        updatedAt: data.updated_at || null,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.put("/auth/data", requireAuth, async (req, res, next) => {
  try {
    assertSameOriginJsonPost(req);
    const incomingWatchlist = sanitizeUserDataArray(req.body?.watchlist, "watchlist", 100);
    const incomingHistory = sanitizeUserDataArray(req.body?.history, "history", 60);

    const existing = await authStore.getUserData(req.auth.userRecord.id);
    const saved = await authStore.upsertUserData(req.auth.userRecord.id, {
      watchlist: incomingWatchlist ?? existing.watchlist ?? [],
      history: incomingHistory ?? existing.history ?? [],
    });

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      statusCode: 200,
      data: {
        watchlist: saved.watchlist || [],
        history: saved.history || [],
        updatedAt: saved.updated_at || null,
      },
    });
  } catch (err) {
    next(err);
  }
});
