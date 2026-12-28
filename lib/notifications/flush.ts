// Server-only: sends queued booking emails through Gmail.
import { createClient } from "@supabase/supabase-js";
import { dispatch } from "@/lib/notifications/booking";
import { sendEmail } from "@/lib/notifications/email";

// Never throws: an email problem must not affect a saved booking.
export async function flushNotifications() {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, GMAIL_USER, GMAIL_APP_PASSWORD } = process.env;
  // Without credentials, rows stay queued and no attempt is used up.
  if (!url || !key || !GMAIL_USER || !GMAIL_APP_PASSWORD) {
    console.error("Email notifications are not configured");
    return null;
  }
  try {
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    return await dispatch(db, sendEmail);
  } catch {
    console.error("Email notification run failed");
    return null;
  }
}
