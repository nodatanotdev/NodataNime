import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : IS_SERVERLESS
    ? path.join(os.tmpdir(), "nodatanime-data")
    : path.resolve(__dirname, "../../data");

const AUTH_STORE_PATH = path.join(DATA_DIR, "auth-store.json");
const scryptAsync = promisify(crypto.scrypt);

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

// Hash dummy berformat valid (salt & hash nol) agar jalur "user tidak ditemukan"
// tetap menjalankan scrypt dengan waktu yang sebanding (anti timing-enumeration).
const DUMMY_PASSWORD_HASH = `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(KEY_LEN).toString("base64")}`;

export function getSessionTtlMs() {
  const days = Number.parseInt(process.env.AUTH_SESSION_TTL_DAYS || "30", 10);
  const bounded = Number.isSafeInteger(days) && days >= 1 && days <= 90 ? days : 30;
  return bounded * 24 * 60 * 60 * 1000;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(String(password), salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${Buffer.from(derived).toString("base64")}`;
}

export async function verifyPassword(password, storedHash) {
  try {
    const parts = String(storedHash || "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const N = Number.parseInt(parts[1], 10);
    const r = Number.parseInt(parts[2], 10);
    const p = Number.parseInt(parts[3], 10);
    const salt = Buffer.from(parts[4], "base64");
    const expected = Buffer.from(parts[5], "base64");
    if (!expected.length || expected.length > 128) return false;
    const derived = Buffer.from(
      await scryptAsync(String(password), salt, expected.length, { N, r, p })
    );
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export { DUMMY_PASSWORD_HASH };

export function createSessionToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashSessionToken(token) {
  return crypto.createHash("sha256").update(String(token), "utf8").digest("hex");
}

export function toPublicUser(record) {
  if (!record) return null;
  return {
    id: record.id,
    email: record.email,
    username: record.username,
    displayName: record.display_name || record.username || "",
    createdAt: record.created_at || null,
    lastLoginAt: record.last_login_at || null,
  };
}

function dbError(message, statusCode = 502, code = "") {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function duplicateUserError() {
  return dbError("Email atau username sudah digunakan oleh akun lain.", 409, "DUPLICATE_USER");
}

async function fetchWithTimeout(url, opts = {}, ms = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Driver: JSON lokal (zero-config, selalu tersedia)                   */
/* ------------------------------------------------------------------ */

class LocalAuthDriver {
  constructor(filePath = AUTH_STORE_PATH) {
    this.name = "local-json";
    this._filePath = filePath;
    this._state = null;
  }

  get state() {
    if (!this._state) this._state = this._load();
    return this._state;
  }

  _load() {
    try {
      if (fs.existsSync(this._filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this._filePath, "utf8"));
        return {
          users: Array.isArray(parsed.users) ? parsed.users : [],
          sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
          userData: parsed.userData && typeof parsed.userData === "object" ? parsed.userData : {},
        };
      }
    } catch {
      // Fallback ke state kosong di memori bila file rusak/belum ada.
    }
    return { users: [], sessions: [], userData: {} };
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this._filePath), { recursive: true });
      const tmpPath = `${this._filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this._state, null, 2), "utf8");
      fs.renameSync(tmpPath, this._filePath);
    } catch {
      // Lingkungan read-only: state tetap hidup di memori proses.
    }
  }

  async findUserByEmail(email) {
    return this.state.users.find((u) => u.email === email) || null;
  }

  async findUserByUsername(username) {
    return this.state.users.find((u) => u.username === username) || null;
  }

  async findUserById(id) {
    return this.state.users.find((u) => u.id === id) || null;
  }

  async createUser(data) {
    if (
      this.state.users.some((u) => u.email === data.email || u.username === data.username)
    ) {
      throw duplicateUserError();
    }
    const now = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      email: data.email,
      username: data.username,
      display_name: data.display_name || "",
      password_hash: data.password_hash,
      created_at: now,
      last_login_at: null,
      updated_at: now,
    };
    this.state.users.push(record);
    this._save();
    return record;
  }

  async touchLastLogin(id) {
    const user = this.state.users.find((u) => u.id === id);
    if (user) {
      user.last_login_at = new Date().toISOString();
      user.updated_at = user.last_login_at;
      this._save();
    }
  }

  async createSession({ user_id, token_hash, expires_at }) {
    const record = {
      id: crypto.randomUUID(),
      user_id,
      token_hash,
      expires_at,
      created_at: new Date().toISOString(),
    };
    this.state.sessions.push(record);
    this._save();
    return record;
  }

  async findSessionByTokenHash(tokenHash) {
    const now = Date.now();
    this.state.sessions = this.state.sessions.filter(
      (s) => new Date(s.expires_at).getTime() > now
    );
    return this.state.sessions.find((s) => s.token_hash === tokenHash) || null;
  }

  async deleteSession(tokenHash) {
    const before = this.state.sessions.length;
    this.state.sessions = this.state.sessions.filter((s) => s.token_hash !== tokenHash);
    if (this.state.sessions.length !== before) this._save();
  }

  async getUserData(userId) {
    const row = this.state.userData[userId];
    if (!row) return { watchlist: [], history: [], updated_at: null };
    return JSON.parse(JSON.stringify(row));
  }

  async upsertUserData(userId, { watchlist, history }) {
    const row = {
      watchlist: watchlist ?? [],
      history: history ?? [],
      updated_at: new Date().toISOString(),
    };
    this.state.userData[userId] = row;
    this._save();
    return JSON.parse(JSON.stringify(row));
  }
}

/* ------------------------------------------------------------------ */
/* Driver: Supabase (PostgREST via REST, tanpa SDK tambahan)           */
/* Kunci service_role/secret HANYA dipakai di server (tidak pernah     */
/* dikirim ke browser). Tabel wajib RLS aktif tanpa policy publik.     */
/* ------------------------------------------------------------------ */

class SupabaseAuthDriver {
  constructor({ url, apiKey }) {
    this.name = "supabase";
    this._url = String(url).replace(/\/+$/, "");
    this._apiKey = apiKey;
  }

  _headers(extra = {}) {
    return {
      apikey: this._apiKey,
      Authorization: `Bearer ${this._apiKey}`,
      Accept: "application/json",
      ...extra,
    };
  }

  async _request(pathname, { method = "GET", body, prefer } = {}) {
    let res;
    try {
      res = await fetchWithTimeout(`${this._url}/rest/v1/${pathname}`, {
        method,
        headers: this._headers({
          "Content-Type": "application/json",
          ...(prefer ? { Prefer: prefer } : {}),
        }),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw dbError("Database cloud (Supabase) tidak terjangkau. Coba lagi sesaat lagi.", 502);
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      if (res.status === 409 || json?.code === "23505") throw duplicateUserError();
      throw dbError("Database cloud (Supabase) mengembalikan kesalahan.", 502);
    }
    return json;
  }

  _one(pathname) {
    return this._request(pathname).then((rows) => (Array.isArray(rows) ? rows[0] || null : rows));
  }

  async findUserByEmail(email) {
    const q = new URLSearchParams({ select: "*", email: `eq.${email}`, limit: "1" });
    return this._one(`nn_users?${q}`);
  }

  async findUserByUsername(username) {
    const q = new URLSearchParams({ select: "*", username: `eq.${username}`, limit: "1" });
    return this._one(`nn_users?${q}`);
  }

  async findUserById(id) {
    const q = new URLSearchParams({ select: "*", id: `eq.${id}`, limit: "1" });
    return this._one(`nn_users?${q}`);
  }

  async createUser(data) {
    const rows = await this._request("nn_users", {
      method: "POST",
      prefer: "return=representation",
      body: {
        email: data.email,
        username: data.username,
        display_name: data.display_name || "",
        password_hash: data.password_hash,
      },
    });
    return Array.isArray(rows) ? rows[0] : rows;
  }

  async touchLastLogin(id) {
    const now = new Date().toISOString();
    await this._request(`nn_users?${new URLSearchParams({ id: `eq.${id}` })}`, {
      method: "PATCH",
      body: { last_login_at: now, updated_at: now },
    });
  }

  async createSession({ user_id, token_hash, expires_at }) {
    const rows = await this._request("nn_sessions", {
      method: "POST",
      prefer: "return=representation",
      body: { user_id, token_hash, expires_at },
    });
    return Array.isArray(rows) ? rows[0] : rows;
  }

  async findSessionByTokenHash(tokenHash) {
    const q = new URLSearchParams({
      select: "*",
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${new Date().toISOString()}`,
      limit: "1",
    });
    return this._one(`nn_sessions?${q}`);
  }

  async deleteSession(tokenHash) {
    await this._request(
      `nn_sessions?${new URLSearchParams({ token_hash: `eq.${tokenHash}` })}`,
      { method: "DELETE" }
    );
  }

  async getUserData(userId) {
    const q = new URLSearchParams({
      select: "*",
      user_id: `eq.${userId}`,
      limit: "1",
    });
    const row = await this._one(`nn_user_data?${q}`);
    if (!row) return { watchlist: [], history: [], updated_at: null };
    return {
      watchlist: Array.isArray(row.watchlist) ? row.watchlist : [],
      history: Array.isArray(row.history) ? row.history : [],
      updated_at: row.updated_at || null,
    };
  }

  async upsertUserData(userId, { watchlist, history }) {
    const rows = await this._request("nn_user_data?on_conflict=user_id", {
      method: "POST",
      prefer: "return=representation,resolution=merge-duplicates",
      body: {
        user_id: userId,
        watchlist: watchlist ?? [],
        history: history ?? [],
        updated_at: new Date().toISOString(),
      },
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return {
      watchlist: row?.watchlist ?? watchlist ?? [],
      history: row?.history ?? history ?? [],
      updated_at: row?.updated_at ?? null,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Driver: Appwrite (REST Database API, tanpa SDK tambahan)            */
/* Memerlukan: project + database + 3 collection (nn_users,            */
/* nn_sessions, nn_user_data) yang dibuat pemilik akun — lihat         */
/* docs/AUTH_LOGIN_DAN_DB.md.                                          */
/* ------------------------------------------------------------------ */

class AppwriteAuthDriver {
  constructor({ endpoint, projectId, apiKey, databaseId, collections }) {
    this.name = "appwrite";
    this._endpoint = String(endpoint).replace(/\/+$/, "");
    this._projectId = projectId;
    this._apiKey = apiKey;
    this._databaseId = databaseId;
    this._collections = collections;
  }

  _headers(extra = {}) {
    return {
      "X-Appwrite-Project": this._projectId,
      "X-Appwrite-Key": this._apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...extra,
    };
  }

  _collectionPath(collection) {
    return `${this._endpoint}/databases/${this._databaseId}/collections/${this._collections[collection]}/documents`;
  }

  async _request(pathname, { method = "GET", body } = {}) {
    let res;
    try {
      res = await fetchWithTimeout(pathname, {
        method,
        headers: this._headers(),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw dbError("Database cloud (Appwrite) tidak terjangkau. Coba lagi sesaat lagi.", 502);
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      if (res.status === 409 || json?.type === "document_conflict") throw duplicateUserError();
      throw dbError("Database cloud (Appwrite) mengembalikan kesalahan.", 502);
    }
    return json;
  }

  _normalizeDoc(doc) {
    if (!doc) return null;
    const { $id, $createdAt, $updatedAt, ...rest } = doc;
    return { id: $id, created_at: $createdAt, updated_at: $updatedAt, ...rest };
  }

  async _listFirst(collection, queries) {
    const qs = new URLSearchParams({ queries: JSON.stringify(queries) });
    const json = await this._request(`${this._collectionPath(collection)}?${qs}`);
    const docs = Array.isArray(json?.documents) ? json.documents : [];
    return docs[0] ? this._normalizeDoc(docs[0]) : null;
  }

  _equal(field, value) {
    return `equal("${field}", ["${String(value).replace(/"/g, "")}"])`;
  }

  async findUserByEmail(email) {
    return this._listFirst("users", [this._equal("email", email), "limit(1)"]);
  }

  async findUserByUsername(username) {
    return this._listFirst("users", [this._equal("username", username), "limit(1)"]);
  }

  async findUserById(id) {
    const doc = await this._request(
      `${this._endpoint}/databases/${this._databaseId}/collections/${this._collections.users}/documents/${encodeURIComponent(id)}`
    );
    return this._normalizeDoc(doc);
  }

  async createUser(data) {
    const doc = await this._request(this._collectionPath("users"), {
      method: "POST",
      body: {
        documentId: `u_${crypto.randomBytes(9).toString("hex")}`,
        data: {
          email: data.email,
          username: data.username,
          display_name: data.display_name || "",
          password_hash: data.password_hash,
          last_login_at: null,
        },
      },
    });
    return this._normalizeDoc(doc);
  }

  async touchLastLogin(id) {
    await this._request(
      `${this._endpoint}/databases/${this._databaseId}/collections/${this._collections.users}/documents/${encodeURIComponent(id)}`,
      { method: "PUT", body: { data: { last_login_at: new Date().toISOString() } } }
    );
  }

  async createSession({ user_id, token_hash, expires_at }) {
    const doc = await this._request(this._collectionPath("sessions"), {
      method: "POST",
      body: {
        documentId: `s_${crypto.randomBytes(9).toString("hex")}`,
        data: { user_id, token_hash, expires_at },
      },
    });
    return this._normalizeDoc(doc);
  }

  async findSessionByTokenHash(tokenHash) {
    const session = await this._listFirst("sessions", [
      this._equal("token_hash", tokenHash),
      "limit(1)",
    ]);
    if (!session) return null;
    if (new Date(session.expires_at).getTime() <= Date.now()) return null;
    return session;
  }

  async deleteSession(tokenHash) {
    const session = await this._listFirst("sessions", [
      this._equal("token_hash", tokenHash),
      "limit(1)",
    ]);
    if (!session) return;
    await this._request(
      `${this._endpoint}/databases/${this._databaseId}/collections/${this._collections.sessions}/documents/${encodeURIComponent(session.id)}`,
      { method: "DELETE" }
    );
  }

  async getUserData(userId) {
    const row = await this._listFirst("userData", [this._equal("user_id", userId), "limit(1)"]);
    if (!row) return { watchlist: [], history: [], updated_at: null };
    const parseArray = (raw) => {
      try {
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    return {
      watchlist: parseArray(row.watchlist),
      history: parseArray(row.history),
      updated_at: row.updated_at || null,
    };
  }

  async upsertUserData(userId, { watchlist, history }) {
    const payload = {
      user_id: userId,
      watchlist: JSON.stringify(watchlist ?? []).slice(0, 100000),
      history: JSON.stringify(history ?? []).slice(0, 100000),
    };
    const existing = await this._listFirst("userData", [
      this._equal("user_id", userId),
      "limit(1)",
    ]);
    if (existing) {
      await this._request(
        `${this._endpoint}/databases/${this._databaseId}/collections/${this._collections.userData}/documents/${encodeURIComponent(existing.id)}`,
        { method: "PUT", body: { data: payload } }
      );
    } else {
      await this._request(this._collectionPath("userData"), {
        method: "POST",
        body: { documentId: `d_${crypto.randomBytes(9).toString("hex")}`, data: payload },
      });
    }
    return { watchlist: watchlist ?? [], history: history ?? [], updated_at: new Date().toISOString() };
  }
}

/* ------------------------------------------------------------------ */
/* AuthStore facade: pilih driver otomatis dari environment            */
/* Prioritas: AUTH_DB_DRIVER > Supabase > Appwrite > JSON lokal        */
/* ------------------------------------------------------------------ */

export class AuthStore {
  constructor(env = process.env) {
    this._env = env;
    this._driver = null;
    this._resolving = null;
    this._activeDriver = null;
    this._fallbackFrom = null;
  }

  _supabaseConfig() {
    const url = this._env.SUPABASE_URL || "";
    const apiKey = this._env.SUPABASE_SERVICE_ROLE_KEY || this._env.SUPABASE_SECRET_KEY || "";
    return url && apiKey ? { url, apiKey } : null;
  }

  _appwriteConfig() {
    const endpoint = this._env.APPWRITE_ENDPOINT || "";
    const projectId = this._env.APPWRITE_PROJECT_ID || "";
    const apiKey = this._env.APPWRITE_API_KEY || "";
    const databaseId = this._env.APPWRITE_DATABASE_ID || "";
    if (!endpoint || !projectId || !apiKey || !databaseId) return null;
    return {
      endpoint,
      projectId,
      apiKey,
      databaseId,
      collections: {
        users: this._env.APPWRITE_COLLECTION_USERS || "nn_users",
        sessions: this._env.APPWRITE_COLLECTION_SESSIONS || "nn_sessions",
        userData: this._env.APPWRITE_COLLECTION_USER_DATA || "nn_user_data",
      },
    };
  }

  configuredDriverName() {
    const forced = String(this._env.AUTH_DB_DRIVER || "").trim().toLowerCase();
    if (forced === "supabase" && this._supabaseConfig()) return "supabase";
    if (forced === "appwrite" && this._appwriteConfig()) return "appwrite";
    if (forced === "local-json" || forced === "local") return "local-json";
    if (this._supabaseConfig()) return "supabase";
    if (this._appwriteConfig()) return "appwrite";
    return "local-json";
  }

  getDriverInfo() {
    const configured = this.configuredDriverName();
    return {
      driver: this._activeDriver || configured,
      configuredDriver: configured,
      cloudConfigured: configured !== "local-json",
      fallbackLocal: Boolean(this._fallbackFrom),
      fallbackFrom: this._fallbackFrom,
    };
  }

  _requireCloud() {
    return ["1", "true", "yes"].includes(
      String(this._env.AUTH_REQUIRE_CLOUD_DB || "").trim().toLowerCase()
    );
  }

  async _probeSupabase(config) {
    const url = `${String(config.url).replace(/\/+$/, "")}/rest/v1/nn_users?select=id&limit=0`;
    await fetchWithTimeout(
      url,
      {
        headers: {
          apikey: config.apiKey,
          Authorization: `Bearer ${config.apiKey}`,
          Accept: "application/json",
        },
      },
      4000
    );
  }

  async _probeAppwrite(config) {
    const driver = new AppwriteAuthDriver(config);
    await fetchWithTimeout(
      `${driver._collectionPath("users")}?queries=${encodeURIComponent(JSON.stringify(["limit(1)"]))}`,
      { headers: driver._headers() },
      4000
    );
  }

  async _resolveDriver() {
    if (this._driver) return this._driver;
    if (this._resolving) return this._resolving;
    this._resolving = (async () => {
      const configured = this.configuredDriverName();
      try {
        if (configured === "supabase") {
          const config = this._supabaseConfig();
          await this._probeSupabase(config);
          this._driver = new SupabaseAuthDriver(config);
        } else if (configured === "appwrite") {
          const config = this._appwriteConfig();
          await this._probeAppwrite(config);
          this._driver = new AppwriteAuthDriver(config);
        } else {
          this._driver = new LocalAuthDriver(
            this._env.DATA_DIR
              ? path.join(path.resolve(this._env.DATA_DIR), "auth-store.json")
              : AUTH_STORE_PATH
          );
        }
      } catch (err) {
        if (configured !== "local-json" && !this._requireCloud()) {
          // DB cloud tidak terjangkau dari lingkungan ini (mis. sandbox
          // tanpa akses internet keluar): tetap layani login via JSON
          // lokal agar aplikasi tidak mati total. Di produksi set
          // AUTH_REQUIRE_CLOUD_DB=1 untuk menolak fallback senyap.
          this._fallbackFrom = configured;
          this._driver = new LocalAuthDriver(
            this._env.DATA_DIR
              ? path.join(path.resolve(this._env.DATA_DIR), "auth-store.json")
              : AUTH_STORE_PATH
          );
        } else if (configured !== "local-json") {
          throw dbError(
            "Database cloud terkonfigurasi tetapi tidak terjangkau. Periksa koneksi/env database Anda.",
            503
          );
        } else {
          throw err;
        }
      }
      this._activeDriver = this._driver.name;
      return this._driver;
    })();
    try {
      return await this._resolving;
    } finally {
      if (!this._driver) this._resolving = null;
    }
  }

  async getDriverInfoAsync() {
    await this._resolveDriver();
    return this.getDriverInfo();
  }

  async findUserByEmail(email) {
    return (await this._resolveDriver()).findUserByEmail(email);
  }

  async findUserByUsername(username) {
    return (await this._resolveDriver()).findUserByUsername(username);
  }

  async findUserById(id) {
    return (await this._resolveDriver()).findUserById(id);
  }

  async createUser(data) {
    return (await this._resolveDriver()).createUser(data);
  }

  async touchLastLogin(id) {
    return (await this._resolveDriver()).touchLastLogin(id);
  }

  async createSession(data) {
    return (await this._resolveDriver()).createSession(data);
  }

  async deleteSession(tokenHash) {
    return (await this._resolveDriver()).deleteSession(tokenHash);
  }

  async findSessionUser(tokenHash) {
    const driver = await this._resolveDriver();
    const session = await driver.findSessionByTokenHash(tokenHash);
    if (!session) return null;
    const user = await driver.findUserById(session.user_id);
    if (!user) return null;
    return { session, user };
  }

  async getUserData(userId) {
    return (await this._resolveDriver()).getUserData(userId);
  }

  async upsertUserData(userId, data) {
    return (await this._resolveDriver()).upsertUserData(userId, data);
  }
}

export const authStore = new AuthStore();
