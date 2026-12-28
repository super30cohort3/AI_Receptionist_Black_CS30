// Security helper tests. No Supabase needed.
// Run: node --test supabase/tests/security.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { guardJson, sameOrigin } from "../../lib/http-server.ts";
import { checkRateLimit, keyHash, requestIp } from "../../lib/rate-limit.ts";
import { validateServerEnv } from "../../lib/env.server.ts";

const jsonPost = (body, headers = {}) => new Request("https://nivara.example/api/register", {
  method: "POST",
  headers: { "Content-Type": "application/json", Host: "nivara.example", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

test("JSON guard rejects missing or wrong Content-Type", async () => {
  for (const value of [undefined, "text/plain", "application/x-www-form-urlencoded"]) {
    const req = new Request("https://nivara.example/api/register", {
      method: "POST",
      headers: value ? { "Content-Type": value, Host: "nivara.example" } : { Host: "nivara.example" },
      body: "{}",
    });
    assert.equal((await guardJson(req)).status, 415);
  }
});

test("JSON guard accepts application/json with charset", async () => {
  assert.equal(await guardJson(jsonPost({ ok: true }, { "Content-Type": "application/json; charset=utf-8" })), null);
});

test("JSON guard rejects oversized and malformed bodies", async () => {
  const big = jsonPost({ text: "x".repeat(2048) });
  assert.equal((await guardJson(big, 1024)).status, 413);
  const declared = jsonPost("{}", { "Content-Length": "999999" });
  assert.equal((await guardJson(declared, 1024)).status, 413);
  const malformed = jsonPost("{not json");
  const bad = await guardJson(malformed);
  assert.equal(bad, null); // Size/type are fine; the handler rejects bad JSON with 400.
});

test("cross-origin and malformed origins are refused", async () => {
  assert.equal(sameOrigin(new Request("https://nivara.example/x", {
    method: "POST", headers: { Host: "nivara.example", Origin: "https://evil.example" },
  })), false);
  assert.equal(sameOrigin(new Request("https://nivara.example/x", {
    method: "POST", headers: { Host: "nivara.example", Origin: "not a url" },
  })), false);
  assert.equal(sameOrigin(new Request("https://nivara.example/x", {
    method: "POST", headers: { Host: "nivara.example", Origin: "https://nivara.example" },
  })), true);
  const cross = await guardJson(jsonPost({}, { Origin: "https://evil.example" }));
  assert.equal(cross.status, 403);
});

test("rate-limit hashes are stable, keyed, and 64 hex characters", () => {
  const a = keyHash("secret-one-123456", "203.0.113.5");
  const b = keyHash("secret-one-123456", "203.0.113.5");
  const c = keyHash("secret-two-123456", "203.0.113.5");
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(!a.includes("203.0.113.5"));
});

test("forwarded IP headers are ignored without trusted infrastructure", () => {
  const req = new Request("https://nivara.example/x", {
    headers: { "x-forwarded-for": "198.51.100.9", "x-vercel-forwarded-for": "203.0.113.7" },
  });
  const saved = { ...process.env };
  try {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    delete process.env.TRUST_PROXY;
    process.env.NODE_ENV = "production";
    assert.equal(requestIp(req), "unknown");
    process.env.VERCEL = "1";
    assert.equal(requestIp(req), "203.0.113.7");
  } finally {
    for (const key of ["VERCEL", "VERCEL_ENV", "TRUST_PROXY", "NODE_ENV"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test("rate limiter fails safely without configuration", async () => {
  const saved = { ...process.env };
  try {
    delete process.env.RATE_LIMIT_SECRET;
    delete process.env.OTP_HMAC_SECRET;
    delete process.env.CRON_SECRET;
    const result = await checkRateLimit("test", "ip:1", 1, 60);
    assert.equal(result.allowed, true);
    assert.equal(result.unavailable, "not_configured");
  } finally {
    for (const key of ["RATE_LIMIT_SECRET", "OTP_HMAC_SECRET", "CRON_SECRET"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test("environment validation reports names only and catches public secrets", () => {
  const problems = validateServerEnv({
    NIXI_API_KEY: "short",
    OTP_HMAC_SECRET: "s".repeat(40),
    NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: "leaked",
  });
  assert.ok(problems.missing.includes("SUPABASE_URL"));
  assert.ok(problems.weak.includes("NIXI_API_KEY"));
  assert.ok(problems.weak.includes("NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY"));
  assert.ok(!problems.weak.join(" ").includes("s".repeat(40)));
});

test("no client component imports a server-only module", () => {
  const run = spawnSync(process.execPath, ["scripts/check-server-imports.mjs"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});
