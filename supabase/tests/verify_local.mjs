// Full local check: node supabase/tests/verify_local.mjs   (needs Docker Desktop)
// Never resets a database and never connects to a hosted project.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const windows = process.platform === "win32";
function run(step, command, args, options = {}) {
  console.log(`\n== ${step}`);
  // npm and npx are .cmd files on Windows and need a shell. No argument has spaces.
  const r = spawnSync(command, args, { stdio: "inherit",
    shell: windows && ["npm", "npx"].includes(command), ...options });
  if (r.status !== 0) { console.error(`FAILED: ${step}`); process.exit(1); }
  return r;
}
// Pinned: newer major versions use a different config format.
const supabase = (...args) => ["--yes", "supabase@2.122.0", ...args];

if (!existsSync("node_modules")) run("Install packages", "npm", ["ci"]);
run("TypeScript", process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit", "--incremental", "false"]);
run("Route unit tests", process.execPath, ["--test", "supabase/tests/nixi_routes.test.mjs"]);
if (!existsSync("supabase/config.toml")) run("Create local config", "npx", supabase("init"));
run("Start local Supabase", "npx", supabase("start"));
run("Apply pending migrations (no reset)", "npx", supabase("migration", "up", "--local"));
run("Database tests", "npx", supabase("test", "db", "--local"));
const project = readFileSync("supabase/config.toml", "utf8").match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];
run("Concurrency tests", process.execPath, ["supabase/tests/concurrency.mjs"],
  { env: { ...process.env, DB_CONTAINER: `supabase_db_${project}` } });
const status = run("Read local keys", "npx", supabase("status", "-o", "env"),
  { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
// The values are passed to the tests only and are not printed.
const local = Object.fromEntries([...status.stdout.matchAll(/^(\w+)="?([^"\r\n]*)"?\r?$/gm)].map(m => [m[1], m[2]]));
run("Build and API tests", process.execPath, ["supabase/tests/with_app.mjs"], { env: { ...process.env,
  SUPABASE_URL: local.API_URL, ANON_KEY: local.ANON_KEY, SERVICE_ROLE_KEY: local.SERVICE_ROLE_KEY } });
console.log("\nAll local checks passed.");
