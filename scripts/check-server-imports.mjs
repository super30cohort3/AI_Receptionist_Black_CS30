// Fails when a client component imports a server-only module or reads a
// server-only environment variable. Run: node scripts/check-server-imports.mjs
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["app", "components", "lib"];
const SERVER_MODULES = [
  "lib.nixi-api",
  "lib.staff-api",
  "lib/notifications/",
  "lib/nixi-chat",
  "lib/nixi-admin",
  "lib/conversation-log",
  "lib/env.server",
  "lib/rate-limit",
  "lib/http-server",
];
const SECRET_ENV = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_ANON_KEY",
  "NIXI_API_KEY",
  "OTP_HMAC_SECRET",
  "RATE_LIMIT_SECRET",
  "GROQ_API_KEY",
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_VOICE_ID",
  "GMAIL_USER",
  "GMAIL_APP_PASSWORD",
  "CRON_SECRET",
];

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) yield full;
  }
}

const problems = [];
for (const dir of SCAN_DIRS) {
  for await (const file of walk(join(ROOT, dir))) {
    const source = await readFile(file, "utf8");
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const firstLines = source.split(/\r?\n/).slice(0, 5).join("\n");
    const isClient = /^\s*["']use client["']/.test(firstLines);

    if (rel.startsWith("app/api/") && isClient) {
      problems.push(`${rel}: API route must not be a client component`);
    }
    if (!isClient) continue;

    for (const mod of SERVER_MODULES) {
      const imported = new RegExp(`from\\s+["'][^"']*${mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(source);
      if (imported) problems.push(`${rel}: client component imports server-only module ${mod}`);
    }
    for (const name of SECRET_ENV) {
      if (new RegExp(`process\\.env\\.${name}\\b|process\\.env\\[["']${name}["']\\]`).test(source)) {
        problems.push(`${rel}: client component reads server-only env ${name}`);
      }
    }
  }
}

if (problems.length) {
  console.error("Server/client boundary check failed:");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log("Server/client boundary check passed.");
