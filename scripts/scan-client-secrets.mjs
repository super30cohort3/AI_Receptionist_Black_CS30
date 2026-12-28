// Scans the built client bundle (.next/static) for secrets.
// Run after "npm run build": node scripts/scan-client-secrets.mjs
// Never prints secret values, only file names and the kind of match.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const STATIC = join(ROOT, ".next", "static");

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

const PATTERNS = [
  ["private key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Groq API key", /\bgsk_[A-Za-z0-9]{32,}\b/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ["Stripe key", /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/],
  ["OpenAI key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/],
  ["ElevenLabs header", /xi-api-key/i],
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
    else if (/\.(js|mjs|css|map|json|html|txt)$/.test(entry.name)) yield full;
  }
}

const findings = [];
let files = 0;

const envSecrets = SECRET_ENV
  .map((name) => [name, process.env[name]?.trim() ?? ""])
  .filter(([, value]) => value.length >= 8);

for await (const file of walk(STATIC)) {
  files++;
  const text = await readFile(file, "utf8");
  const rel = relative(ROOT, file).replace(/\\/g, "/");

  for (const [name, value] of envSecrets) {
    if (text.includes(value)) findings.push(`${rel}: contains the value of ${name}`);
  }
  for (const [kind, regex] of PATTERNS) {
    if (regex.test(text)) findings.push(`${rel}: looks like a ${kind}`);
  }
  for (const name of SECRET_ENV) {
    if (new RegExp(`(?<![A-Z0-9_])${name}(?![A-Z0-9_])`).test(text)) {
      findings.push(`${rel}: mentions server-only variable ${name}`);
    }
  }
  // Supabase service_role JWTs must never be in the browser bundle.
  const jwt = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
  for (const match of text.match(jwt) ?? []) {
    try {
      const payload = JSON.parse(Buffer.from(match.split(".")[1], "base64url").toString("utf8"));
      if (payload?.role === "service_role") {
        findings.push(`${rel}: contains a Supabase service_role token`);
      }
    } catch {
      // Not a decodable JWT; skip.
    }
  }
}

if (files === 0) {
  console.log("No .next/static bundle found. Run npm run build first.");
  process.exit(0);
}
if (findings.length) {
  console.error("Client bundle secret scan failed:");
  for (const f of findings) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`Client bundle secret scan passed (${files} files).`);
