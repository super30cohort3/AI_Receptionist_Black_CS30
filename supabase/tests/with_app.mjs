// Builds the app, runs api.mjs against it, then stops the whole server.
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";

if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(process.env.SUPABASE_URL ?? ""))
  throw new Error("SUPABASE_URL must be the local stack");
const next = "node_modules/next/dist/bin/next";
// Existing variables take priority over .env.local.
const env = { ...process.env, SUPABASE_SERVICE_ROLE_KEY: process.env.SERVICE_ROLE_KEY,
  SUPABASE_ANON_KEY: process.env.ANON_KEY,
  VERCEL: "1",
  // Throwaway values for this run only.
  NIXI_API_KEY: randomBytes(32).toString("hex"), OTP_HMAC_SECRET: randomBytes(32).toString("hex") };

// A build does not clash with a running "npm run dev".
if (spawnSync(process.execPath, [next, "build"], { env, stdio: "inherit" }).status !== 0) process.exit(1);

// Ask the system for a free port.
const port = await new Promise(done => {
  const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); });
});
const windows = process.platform === "win32";
const app = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)],
  { env, stdio: "inherit", detached: !windows });
let stopped = false;
function stop() {
  if (stopped || app.exitCode !== null) return;
  stopped = true;
  if (windows) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  else try { process.kill(-app.pid, "SIGTERM"); } catch {}
}
process.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

const url = `http://127.0.0.1:${port}`;
let ready = false;
for (let i = 0; i < 60 && !ready && app.exitCode === null; i++) {
  ready = await fetch(url).then(() => true, () => false);
  if (!ready) await new Promise(r => setTimeout(r, 1000));
}
if (!ready) { console.error("The app did not start."); process.exit(1); }

const test = spawn(process.execPath, ["supabase/tests/api.mjs"], { env: { ...env, APP_URL: url }, stdio: "inherit" });
const code = await new Promise(done => test.on("close", done));
process.exit(code ?? 1);
