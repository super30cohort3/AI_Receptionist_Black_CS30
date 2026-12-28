// Runs once when the Next.js server starts. Logs variable names only.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { validateServerEnv } = await import("./lib/env.server");
  const { missing, weak } = validateServerEnv();
  if (missing.length) {
    console.warn(`Server environment: required variables are not set: ${missing.join(", ")}`);
  }
  if (weak.length) {
    console.warn(`Server environment: fix these variables (short or wrongly public): ${weak.join(", ")}`);
  }
}
