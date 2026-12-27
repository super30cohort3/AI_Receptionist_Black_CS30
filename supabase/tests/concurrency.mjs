// Two database sessions act at once; exactly one must win. Commits test rows,
// so use a LOCAL database only. Set DB_CONTAINER (Supabase) or DB_URL (psql).
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";

const { DB_CONTAINER, DB_URL } = process.env;
let cmd;
if (DB_CONTAINER?.startsWith("supabase_db_"))
  cmd = ["docker", "exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-d", "postgres"];
else if (/@(127\.0\.0\.1|localhost):/.test(DB_URL ?? "")) cmd = ["psql", DB_URL];
else throw new Error("Set DB_CONTAINER or a local DB_URL");

const sql = text => new Promise((done, fail) => {
  const p = spawn(cmd[0], [...cmd.slice(1), "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"]);
  let out = "", err = "";
  p.stdout.on("data", d => (out += d));
  p.stderr.on("data", d => (err += d));
  p.on("error", fail);
  p.on("close", code => done({ code, out: out.trim(), err }));
  p.stdin.end(text);
});
const must = async text => {
  const r = await sql(text);
  if (r.code !== 0) throw new Error(r.err);
  return r.out;
};
const phone = () => `9${randomInt(100000000, 999999999)}`;
const [u, c, d, r1, r2] = [1, 2, 3, 4, 5].map(() => randomUUID());
const at = (days, h) => `((current_date + ${days} + time '${h}') at time zone 'Asia/Kolkata')`;

await must(`
insert into auth.users(id, email) values ('${u}', '${u}@t.test');
insert into public.clinics(id, name, city, created_by) values ('${c}','Race','Delhi','${u}');
insert into public.memberships(clinic_id, user_id, role) values ('${c}','${u}','owner');
insert into public.doctors(id, clinic_id, name) values ('${d}','${c}','R');
insert into public.doctor_availability(clinic_id, doctor_id, weekday, starts_at, ends_at)
  select '${c}','${d}', g, '00:00', '23:59' from generate_series(0,6) g;
insert into public.pending_changes(id, clinic_id, request_type, patient_name, patient_phone, doctor_id, proposed_start, proposed_end)
  values ('${r1}','${c}','new','P','${phone()}','${d}',${at(7, "12:00")},${at(7, "13:00")}),
         ('${r2}','${c}','new','Q','${phone()}','${d}',${at(7, "12:30")},${at(7, "13:30")});`);

let failed = false;
async function race(name, first, second) {
  const wrap = body => `begin;\n${body}\nselect pg_sleep(2);\ncommit;`;
  const results = await Promise.all([sql(wrap(first)), sql(wrap(second))]);
  const wins = results.filter(r => r.code === 0).length;
  if (wins !== 1) failed = true;
  console.log(`${wins === 1 ? "ok" : "not ok"} - ${name}: ${wins} of 2 succeeded`);
}
const approve = id => `select set_config('request.jwt.claim.sub', '${u}', true);
set local role authenticated;
select public.review_pending_change('${id}', 'accepted');`;
await race("overlapping approvals", approve(r1), approve(r2));
const request = () => `set local role service_role;
select public.create_new_request('${c}', 'S', '${phone()}', '${d}', ${at(8, "12:00")});`;
await race("same slot requested twice", request(), request());
const id = randomUUID();
await must(`insert into public.pending_changes(id, clinic_id, request_type, patient_name, patient_phone, doctor_id, proposed_start, proposed_end)
  values ('${id}','${c}','new','T','${phone()}','${d}',${at(9, "12:00")},${at(9, "13:00")});`);
await race("one request approved twice", approve(id), approve(id));
process.exit(failed ? 1 : 0);
