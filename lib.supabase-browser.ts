// Supabase for pages in the browser. Uses only the public key: the database
// rules (RLS) decide what each signed-in person can see.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | undefined;

export function supabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Login is not set up yet. Add the Supabase keys to .env.local.");
  return (client ??= createClient(url, key));
}

// Creates the account, or signs in if this email already has one.
// Returns false when Supabase wants the email address confirmed first.
export async function openAccount(email: string, password: string, details: Record<string, string>) {
  const { auth } = supabase();
  const made = await auth.signUp({ email, password, options: { data: details } });
  const exists = made.error?.code === "user_already_exists" || made.data.user?.identities?.length === 0;
  if (!exists) {
    if (made.error) throw new Error(made.error.message);
    return Boolean(made.data.session);
  }
  const { error } = await auth.signInWithPassword({ email, password });
  if (error) throw new Error("This email already has an account. Use its password, or sign in instead.");
  return true;
}

export type Clinic = { id: string; name: string; timezone: string; role: string };

// The clinics this person belongs to, and their role in each.
export async function myClinics(): Promise<Clinic[]> {
  const { data: auth } = await supabase().auth.getSession();
  if (!auth.session) return [];
  const { data, error } = await supabase().from("memberships")
    .select("role, clinics(id, name, timezone)")
    .eq("user_id", auth.session.user.id).order("created_at")
    .returns<{ role: string; clinics: Omit<Clinic, "role"> }[]>();
  if (error) throw new Error("Could not load your clinic. Please try again.");
  return data.map((m) => ({ ...m.clinics, role: m.role }));
}

export type JoinRequest = { clinic_name: string; role: string; declined: boolean };

// Clinics this person asked to join that have not confirmed them.
export async function myJoinRequests(): Promise<JoinRequest[]> {
  const { data, error } = await supabase().rpc("my_join_requests");
  if (error) throw new Error("Could not check your joining request. Please try again.");
  return data;
}

// Uses the code. The clinic must still confirm the person before they get in.
export async function joinClinic(code: string, fullName: string) {
  const { error } = await supabase().rpc("accept_staff_invite", { p_code: code, p_full_name: fullName });
  if (error) throw new Error(error.code === "P0001" ? error.message : "Could not join the clinic. Please try again.");
}

export async function createClinic(name: string, city: string, phone: string | null) {
  const { error } = await supabase().rpc("create_clinic", { p_name: name, p_city: city, p_phone: phone });
  if (error) throw new Error(error.code === "P0001" ? error.message : "Could not create the clinic. Please try again.");
}

export async function signOut() {
  await supabase().auth.signOut({ scope: "local" });
  window.location.href = "/login";
}
