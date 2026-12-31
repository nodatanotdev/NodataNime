# Akun Penonton NodataNime — Halaman Login & Database Gratis

Halaman login/daftar sudah terpasang langsung di NodataNime:

| Rute | Fungsi |
|---|---|
| `/login` atau `/masuk` | Form **Masuk** (tab Masuk/Daftar dalam satu halaman) |
| `/daftar` | Langsung membuka tab **Daftar** |
| Tombol **Masuk** di topbar beranda | Pintu masuk; setelah login berubah menjadi nama akun + menu (Koleksi Saya, Keluar) |

Setelah masuk, **Koleksi (watchlist)** dan **Riwayat tontonan** di browser otomatis
tersinkron ke database akun (`/api/auth/data`), jadi tetap ada saat ganti perangkat.

---

## Database yang dipakai — otomatis, gratis, tanpa SDK tambahan

Kode backend (`src/services/authStore.js`) memilih database secara otomatis dari
environment variable, dengan prioritas:

1. **Supabase** — bila `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (atau `SUPABASE_SECRET_KEY`) terisi.
2. **Appwrite** — bila `APPWRITE_ENDPOINT` + `APPWRITE_PROJECT_ID` + `APPWRITE_API_KEY` + `APPWRITE_DATABASE_ID` terisi.
3. **JSON lokal** — fallback zero-config (`data/auth-store.json`, atau `/tmp` di Vercel serverless).

`AUTH_DB_DRIVER=supabase|appwrite|local-json` dapat memaksa pilihan tertentu.
Driver cloud diakses lewat REST API bawaan (fetch Node.js), jadi tidak ada dependency baru.

### ✅ Yang sudah dibuat & disambungkan otomatis untuk project ini

Melalui konektor Supabase yang terhubung ke Arena, sudah dibuatkan:

- **Project Supabase `nodatanime`** (free tier, region `ap-southeast-1` / Singapore)
  - URL: `https://nngeccnipxgjcqxcslxv.supabase.co`
- **Migration `create_nodatanime_auth_tables`** (isi persis `docs/supabase-auth-schema.sql`):
  - `nn_users` — akun (email & username unik, `password_hash` scrypt)
  - `nn_sessions` — sesi login (token disimpan sebagai hash SHA-256)
  - `nn_user_data` — watchlist & riwayat tersinkron (jsonb)
  - Row Level Security aktif **tanpa policy publik**: browser tidak bisa membaca tabel ini sama sekali.
- **Env var di Vercel project `nodatanime`** (production + preview + development):
  - `SUPABASE_URL`
  - `SUPABASE_SERVICE_ROLE_KEY` (ditandai *sensitive* — hanya dibaca server, **jangan pernah di-commit ke Git**)
  - `AUTH_REQUIRE_CLOUD_DB=1` (produksi menolak fallback senyap ke database lokal)

Artinya: begitu branch ini di-merge/deploy, login langsung memakai Supabase sungguhan.
Status driver aktif selalu bisa dicek di `GET /api/auth/status` dan `GET /api/health` → `authDatabase`.

> Catatan lingkungan sandbox Arena: sandbox tidak punya akses keluar ke `supabase.co`,
> sehingga server preview di sandbox otomatis memakai driver JSON lokal (masih berfungsi penuh
> untuk mencoba login). Di Vercel (production/preview) driver Supabase yang aktif.
> Akun yang dibuat di preview sandbox tersimpan di file lokal sandbox, **bukan** di Supabase —
> daftar ulang di situs production untuk akun permanen di cloud.

### Menjalankan lokal dengan Supabase yang sama

```bash
cp .env.example .env
# Isi di .env:
#   SUPABASE_URL=https://nngeccnipxgjcqxcslxv.supabase.co
#   SUPABASE_SERVICE_ROLE_KEY=<kunci server dari Supabase Dashboard > Settings > API>
npm start
curl http://127.0.0.1:3000/api/auth/status
# -> "database": { "driver": "supabase", ... }
```

Project Supabase baru? Tempel isi `docs/supabase-auth-schema.sql` di
Supabase Dashboard → SQL Editor → Run, lalu isi env var di atas.

### Fallback & `AUTH_REQUIRE_CLOUD_DB`

Bila env cloud terisi tetapi database tidak terjangkau (mis. jaringan terputus),
server jatuh ke JSON lokal agar aplikasi tidak mati total. Di produksi Vercel kita set
`AUTH_REQUIRE_CLOUD_DB=1` sehingga kegagalan cloud menghasilkan `503` yang jelas, bukan
akun yang "hilang" di file sementara. Cek `fallbackLocal` pada `/api/auth/status`.

---

## Endpoint Auth

| Metode | Endpoint | Keterangan |
|---|---|---|
| `GET` | `/api/auth/status` | `{ authenticated, user, database: { driver, ... } }` |
| `POST` | `/api/auth/register` | `{ username, email, password, displayName? }` → `201` + cookie sesi |
| `POST` | `/api/auth/login` | `{ login, password }` (`login` boleh email atau username) → cookie sesi |
| `POST` | `/api/auth/logout` | Menghapus sesi di server + cookie |
| `GET` | `/api/auth/me` | User saat ini (401 bila belum masuk) |
| `GET` | `/api/auth/data` | Watchlist/riwayat tersinkron milik user |
| `PUT` | `/api/auth/data` | Simpan watchlist/riwayat (`{ watchlist, history }`) |

Autentikasi memakai cookie `HttpOnly` (`nd_session`, SameSite=Lax, Secure di HTTPS,
umur 30 hari / `AUTH_SESSION_TTL_DAYS`) atau `Authorization: Bearer <token>` untuk klien API.

---

## Keamanan

- Kata sandi di-hash **scrypt** (Node `crypto`, salt acak per akun) — tidak pernah disimpan plaintext.
- Token sesi acak 32 byte; di database hanya disimpan **hash SHA-256**-nya.
- Login gagal menjalankan scrypt juga untuk user yang tidak ada (anti timing-enumeration).
- `POST` auth wajib same-origin + `Content-Type: application/json` (proteksi CSRF seperti endpoint komunitas).
- Rate-limit per IP: register 10/menit, login 20/menit.
- Username huruf/angka/`_` 3–24 karakter; nama terlarang (`admin`, `nodatanime`, dll) ditolak.
- Service Worker **tidak pernah men-cache** `/api/auth/*`.
- Kunci `service_role` hanya di server (Vercel env *sensitive* / `.env` lokal yang di-gitignore) — jangan expose ke frontend.

Belum tersedia di versi ini: reset kata sandi via email & login sosial (OAuth). Endpoint sudah disiapkan strukturnya untuk ditambah bila perlu.

---

## Alternatif: Appwrite (gratis juga)

Bila ingin memakai Appwrite Cloud sebagai gantinya, buat sekali secara manual di
[cloud.appwrite.io](https://cloud.appwrite.io) (tidak ada konektor pembuatan akun Appwrite di Arena,
jadi langkah pembuatan project-nya harus oleh pemilik akun):

1. Buat **project** baru, salin `Project ID`.
2. **Database**: buat database (mis. id `nodatanime-db`), salin `Database ID`.
3. Buat 3 collection dengan atribut berikut (tanpa permission publik; API key server yang membaca):

   **`nn_users`**: `email` (string, 254, required), `username` (string, 24, required),
   `display_name` (string, 40), `password_hash` (string, 1024, required), `last_login_at` (string, 40)

   **`nn_sessions`**: `user_id` (string, 64, required), `token_hash` (string, 64, required),
   `expires_at` (string, 40, required)

   **`nn_user_data`**: `user_id` (string, 64, required, buat index unique),
   `watchlist` (string, 100000), `history` (string, 100000)

4. **API Keys**: buat key server dengan izin baca/tulis databases.
5. Isi env (Vercel / `.env`), dan kosongkan `SUPABASE_*` atau set `AUTH_DB_DRIVER=appwrite`:

   ```env
   APPWRITE_ENDPOINT=https://cloud.appwrite.io/v1
   APPWRITE_PROJECT_ID=<project-id>
   APPWRITE_DATABASE_ID=<database-id>
   APPWRITE_API_KEY=<server-api-key>
   AUTH_DB_DRIVER=appwrite
   ```

   ID collection di atas adalah default; bisa diganti lewat
   `APPWRITE_COLLECTION_USERS` / `APPWRITE_COLLECTION_SESSIONS` / `APPWRITE_COLLECTION_USER_DATA`.

---

## Test

```bash
npm test          # termasuk test/auth.test.js (44+ test, driver JSON lokal)
```

`test/auth.test.js` memverifikasi: hash scrypt, halaman `/login`, registrasi,
duplikat ditolak, username terlarang, CSRF lintas-origin, cookie sesi HttpOnly,
Bearer token, sinkronisasi watchlist/riwayat, dan invalidasi sesi saat logout.
