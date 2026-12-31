import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Loader .env minimal (tanpa dependency): variabel yang sudah ada di
// environment proses SELALU menang atas file .env. Di Vercel, env diisi
// dari dashboard sehingga file ini tidak berpengaruh sama sekali.
function loadDotEnvFile(filePath) {
  let content;
  try {
    if (!fs.existsSync(filePath)) return;
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex < 1) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

const serverDir = path.dirname(fileURLToPath(import.meta.url));
loadDotEnvFile(path.join(serverDir, "../.env"));
loadDotEnvFile(path.join(process.cwd(), ".env"));

const { createApp } = await import("./app.js");

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT) || 3000;

const app = createApp();

const server = app.listen(PORT, HOST, () => {
  console.log(`[NodataNime] Server aktif dan siap di http://${HOST}:${PORT}`);
});

function shutdown(signal) {
  console.log(`[NodataNime] Menerima sinyal ${signal}, menutup koneksi dengan aman...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => {
    process.exit(0);
  }, 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
