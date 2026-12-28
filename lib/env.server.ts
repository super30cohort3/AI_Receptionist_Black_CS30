// Server-only environment validation. Never import from a client component.
// Logs variable NAMES only; never log or return values.
if (typeof window !== "undefined") {
  throw new Error("Server environment module was imported in the browser.");
}

export const REQUIRED_SERVER_ENV = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_ANON_KEY",
  "NIXI_API_KEY",
  "OTP_HMAC_SECRET",
] as const;

export const OPTIONAL_SERVER_ENV = [
  "RATE_LIMIT_SECRET",
  "GROQ_API_KEY",
  "GROQ_MODEL",
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_VOICE_ID",
  "GMAIL_USER",
  "GMAIL_APP_PASSWORD",
  "EMAIL_FROM",
  "CRON_SECRET",
] as const;

// Public variables. Only the Supabase URL and publishable/anon key belong here.
export const PUBLIC_BROWSER_ENV = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const;

// Secrets that must never use the NEXT_PUBLIC_ prefix.
export const NEVER_PUBLIC_ENV = [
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
  "EMAIL_FROM",
  "CRON_SECRET",
] as const;

const MIN_LENGTH: Record<string, number> = {
  SUPABASE_URL: 12,
  SUPABASE_SERVICE_ROLE_KEY: 20,
  SUPABASE_ANON_KEY: 20,
  NIXI_API_KEY: 32,
  OTP_HMAC_SECRET: 32,
  CRON_SECRET: 16,
};

export function envValue(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

// Reports missing or too-short required variables by name only.
export function validateServerEnv(env: NodeJS.ProcessEnv = process.env) {
  const missing: string[] = [];
  const weak: string[] = [];
  for (const name of REQUIRED_SERVER_ENV) {
    const value = env[name]?.trim();
    if (!value) missing.push(name);
    else if (value.length < (MIN_LENGTH[name] ?? 1)) weak.push(name);
  }
  for (const name of NEVER_PUBLIC_ENV) {
    if (env[`NEXT_PUBLIC_${name}`]?.trim()) weak.push(`NEXT_PUBLIC_${name}`);
  }
  return { missing, weak };
}
