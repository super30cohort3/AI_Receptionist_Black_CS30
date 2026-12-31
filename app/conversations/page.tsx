"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import StaffPage from "@/components/StaffPage";
import { type Clinic, supabase } from "@/lib.supabase-browser";

type Status = "active" | "inactive" | "completed" | "escalated";
type Row = {
  id: string;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  language: "hindi" | "roman" | null;
  channel: string;
  status: Status;
  started_at: string;
  last_message_at: string;
  message_count: number;
  last_message: string;
  last_sender: string | null;
  has_appointment: boolean;
  request_status: string | null;
  appointment_id: string | null;
};
type Msg = {
  id: string;
  sender_type: "customer" | "nixi" | "system" | "human_agent";
  content: string;
  message_type: "text" | "booking_form" | "system_event";
  channel: string;
  metadata: Record<string, unknown>;
  reply_to_message_id: string | null;
  created_at: string;
};
type RequestInfo = {
  id: string; request_type: string; status: string;
  patient_name: string | null; patient_phone: string | null; patient_email: string | null;
  proposed_start: string | null; created_at: string; reviewed_at: string | null;
};
type AppointmentInfo = {
  id: string; starts_at: string; status: string; created_at: string;
  doctor: string | null; service: string | null;
};
type Detail = {
  id: string;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  customer_id: string | null;
  status: Status;
  language: "hindi" | "roman" | null;
  channel: string;
  started_at: string;
  last_message_at: string;
  message_count: number;
  request: RequestInfo | null;
  appointment: AppointmentInfo | null;
};
type DetailData = { conversation: Detail; messages: Msg[]; has_more: boolean };

const PAGE = 25;
const MESSAGE_PAGE = 50;
const DAY = 86_400_000;

const STATUS_LABEL: Record<Status, string> = {
  active: "Active", inactive: "Inactive", completed: "Completed", escalated: "Escalated",
};
const STATUS_CLASS: Record<Status, string> = {
  active: "bg-lime text-ink",
  inactive: "bg-blush text-deep",
  completed: "bg-deep text-white",
  escalated: "bg-rose text-ink",
};
const LANGUAGE_LABEL: Record<"hindi" | "roman", string> = {
  hindi: "Hindi (Devanagari)",
  roman: "English / Hinglish (Roman)",
};

// ---------- Clinic-timezone dates for the date presets ----------

function localDate(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(ms));
}
function tzOffsetMs(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(ms / 1000) * 1000;
}
function zonedStart(date: string, timeZone: string) {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - tzOffsetMs(guess, timeZone);
  return guess - tzOffsetMs(first, timeZone);
}
function addDays(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY).toISOString().slice(0, 10);
}

type Preset = "all" | "today" | "yesterday" | "last7" | "last30" | "custom";
type Filters = {
  search: string; status: string; language: string; hasAppointment: boolean;
  preset: Preset; customFrom: string; customTo: string; sort: "recent" | "oldest" | "messages";
};

function dateRange(filters: Filters, timeZone: string): { from: string | null; to: string | null } {
  const now = Date.now();
  const today = localDate(now, timeZone);
  const iso = (ms: number) => new Date(ms).toISOString();
  switch (filters.preset) {
    case "today": return { from: iso(zonedStart(today, timeZone)), to: iso(zonedStart(addDays(today, 1), timeZone)) };
    case "yesterday": return { from: iso(zonedStart(addDays(today, -1), timeZone)), to: iso(zonedStart(today, timeZone)) };
    case "last7": return { from: iso(zonedStart(addDays(today, -6), timeZone)), to: iso(zonedStart(addDays(today, 1), timeZone)) };
    case "last30": return { from: iso(zonedStart(addDays(today, -29), timeZone)), to: iso(zonedStart(addDays(today, 1), timeZone)) };
    case "custom": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(filters.customFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(filters.customTo)) {
        return { from: null, to: null };
      }
      const start = filters.customFrom <= filters.customTo ? filters.customFrom : filters.customTo;
      const end = filters.customFrom <= filters.customTo ? filters.customTo : filters.customFrom;
      const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY) + 1;
      if (days > 366) return { from: null, to: null };
      return { from: iso(zonedStart(start, timeZone)), to: iso(zonedStart(addDays(end, 1), timeZone)) };
    }
    default: return { from: null, to: null };
  }
}

export default function ConversationsPage() {
  return <StaffPage>{(clinic) => <Conversations clinic={clinic} />}</StaffPage>;
}

function Conversations({ clinic }: { clinic: Clinic }) {
  const manager = clinic.role === "owner" || clinic.role === "admin";
  const [filters, setFilters] = useState<Filters>({
    search: "", status: "", language: "", hasAppointment: false,
    preset: "all", customFrom: "", customTo: "", sort: "recent",
  });
  const [searchText, setSearchText] = useState("");
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<DetailData>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [olderError, setOlderError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [live, setLive] = useState(false);
  const [tick, setTick] = useState(0);
  const listSeq = useRef(0);
  const detailSeq = useRef(0);
  const nudgeTimer = useRef<number | undefined>(undefined);
  const bottomRef = useRef<HTMLDivElement>(null);

  const showDate = useCallback((iso: string) =>
    new Date(iso).toLocaleDateString("en-IN", { timeZone: clinic.timezone, dateStyle: "medium" }),
  [clinic.timezone]);
  const showClock = useCallback((iso: string) =>
    new Date(iso).toLocaleTimeString("en-IN", { timeZone: clinic.timezone, hour: "numeric", minute: "2-digit" }),
  [clinic.timezone]);
  const showFull = useCallback((iso: string) =>
    new Date(iso).toLocaleString("en-IN", { timeZone: clinic.timezone, dateStyle: "medium", timeStyle: "short" }),
  [clinic.timezone]);

  // Keep the search box responsive but do not query on every key press.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((f) => (f.search === searchText.trim() ? f : { ...f, search: searchText.trim() }));
      setPage(0);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  // Realtime nudges are collected into one refresh.
  const ping = useCallback(() => {
    window.clearTimeout(nudgeTimer.current);
    nudgeTimer.current = window.setTimeout(() => setTick((t) => t + 1), 400);
  }, []);
  useEffect(() => () => window.clearTimeout(nudgeTimer.current), []);

  const update = (patch: Partial<Filters>) => { setFilters((f) => ({ ...f, ...patch })); setPage(0); };

  // ---------- Conversation list (server-side search, filter, sort, page) ----------
  const loadList = useCallback(async (silent: boolean) => {
    if (!manager) return;
    const seq = ++listSeq.current;
    if (!silent) setListLoading(true);
    const range = dateRange(filters, clinic.timezone);
    const { data, error } = await supabase().rpc("admin_list_conversations", {
      p_clinic_id: clinic.id,
      p_search: filters.search || null,
      p_status: filters.status || null,
      p_language: filters.language || null,
      p_has_appointment: filters.hasAppointment ? true : null,
      p_from: range.from,
      p_to: range.to,
      p_sort: filters.sort,
      p_limit: PAGE,
      p_offset: page * PAGE,
    });
    if (seq !== listSeq.current) return;
    if (error) {
      setListError(error.code === "P0001" ? error.message : "Could not load the conversations. Check your internet and try again.");
      setListLoading(false);
      return;
    }
    const result = (data ?? { total: 0, conversations: [] }) as { total: number; conversations: Row[] };
    setListError("");
    setRows(result.conversations);
    setTotal(result.total);
    setListLoading(false);
  }, [clinic.id, clinic.timezone, filters, manager, page]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadList(false), 0);
    return () => window.clearTimeout(timer);
  }, [loadList]);

  useEffect(() => {
    if (tick === 0) return;
    void loadList(true);
  }, [tick, loadList]);

  // ---------- Selected conversation ----------
  const loadDetail = useCallback(async (id: string, silent: boolean, before?: Msg) => {
    if (!id) return;
    const seq = ++detailSeq.current;
    if (before) setLoadingOlder(true);
    else if (!silent) { setDetailLoading(true); setDetailError(""); setOlderError(""); }
    const { data, error } = await supabase().rpc("admin_get_conversation", {
      p_clinic_id: clinic.id,
      p_conversation_id: id,
      p_limit: MESSAGE_PAGE,
      p_before: before?.created_at ?? null,
      p_before_id: before?.id ?? null,
    });
    if (seq !== detailSeq.current) return;
    if (error) {
      const message = error.code === "P0001" ? error.message : "Could not load this conversation. Please try again.";
      if (before) setOlderError(message);
      else {
        setDetailError(message);
        setDetail(undefined);
      }
      setDetailLoading(false);
      setLoadingOlder(false);
      return;
    }
    const next = data as DetailData;
    setDetailError("");
    setOlderError("");
    setDetail((current) => {
      if (!current || current.conversation.id !== id || !before) return next;
      if (!silent) return next;
      // Silent refresh: keep older messages already loaded and merge new ones.
      const seen = new Set(current.messages.map((m) => m.id));
      const added = next.messages.filter((m) => !seen.has(m.id));
      if (!added.length && next.conversation.message_count === current.conversation.message_count) {
        return { ...current, conversation: next.conversation };
      }
      const merged = [...current.messages, ...added].sort((a, b) =>
        a.created_at === b.created_at ? a.id.localeCompare(b.id) : a.created_at.localeCompare(b.created_at));
      return { ...next, messages: merged };
    });
    if (before) {
      setDetail((current) => current && current.conversation.id === id
        ? { ...current, has_more: next.has_more, conversation: next.conversation }
        : current);
    }
    setDetailLoading(false);
    setLoadingOlder(false);
  }, [clinic.id]);

  useEffect(() => {
    if (!selectedId) { setDetail(undefined); setDetailError(""); return; }
    void loadDetail(selectedId, false);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    if (tick === 0 || !selectedId) return;
    void loadDetail(selectedId, true);
  }, [tick, selectedId, loadDetail]);

  // Open a conversation from a link such as /conversations?c=<id>.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("c");
    if (id && /^[0-9a-f-]{36}$/i.test(id)) setSelectedId(id);
  }, []);

  // ---------- Realtime + fallback polling ----------
  useEffect(() => {
    if (!manager) return;
    let client: ReturnType<typeof supabase>;
    try { client = supabase(); } catch { return; }
    const channel = client.channel(`conversations:${clinic.id}`)
      .on("postgres_changes",
        { event: "*", schema: "public", table: "conversations", filter: `clinic_id=eq.${clinic.id}` },
        ping)
      .subscribe((status) => setLive(status === "SUBSCRIBED"));
    return () => { void client.removeChannel(channel); };
  }, [clinic.id, manager, ping]);

  useEffect(() => {
    if (!manager || !selectedId) return;
    let client: ReturnType<typeof supabase>;
    try { client = supabase(); } catch { return; }
    const channel = client.channel(`conversation:${selectedId}`)
      .on("postgres_changes",
        { event: "*", schema: "public", table: "conversation_messages", filter: `conversation_id=eq.${selectedId}` },
        ping)
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [selectedId, manager, ping]);

  // Polling keeps the page usable when Realtime is unavailable.
  useEffect(() => {
    if (!manager || live) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((t) => t + 1);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [live, manager]);

  const lastMessageId = detail?.messages.at(-1)?.id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [selectedId, lastMessageId]);

  const pages = Math.max(1, Math.ceil(total / PAGE));
  const range = useMemo(() => dateRange(filters, clinic.timezone), [filters, clinic.timezone]);
  const customInvalid = filters.preset === "custom" && !range.from;

  if (!manager) {
    return <p className="card mt-6 p-10 text-lg">Only the clinic&apos;s owner or an admin can view conversations.</p>;
  }

  const status = detail?.conversation.status;
  const request = detail?.conversation.request;
  const appointment = detail?.conversation.appointment;

  function select(id: string) {
    setSelectedId(id);
    setDetail(undefined);
    setOlderError("");
  }

  function backToList() {
    setSelectedId("");
    setDetail(undefined);
    setDetailError("");
  }

  return <>
    <header className="mt-6 flex items-end justify-between gap-6 overflow-hidden rounded-[2rem] bg-blush px-6 md:px-12">
      <div className="self-center py-8">
        <h1 className="text-4xl font-extrabold leading-tight text-deep md:text-5xl">Conversations</h1>
        <p className="mt-2 text-lg md:text-xl">Real chats between customers and Nixi on the website.</p>
      </div>
      <img src="/nixi.jpg" alt="" className="hidden h-40 w-32 rounded-t-full object-cover object-top md:block" />
    </header>

    <section className="card grid gap-3 p-4 md:p-6" aria-label="Search and filters">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[14rem] flex-1 font-semibold text-deep">Search
          <input type="search" className="field mt-1 font-normal" placeholder="Name, phone or email"
            value={searchText} maxLength={100} onChange={(e) => setSearchText(e.target.value)} />
        </label>
        <label className="font-semibold text-deep">Status
          <select className="field mt-1" value={filters.status} onChange={(e) => update({ status: e.target.value })}>
            <option value="">All statuses</option>
            <option value="active">Active (message in last 30 min)</option>
            <option value="inactive">Inactive</option>
            <option value="completed">Completed (appointment created)</option>
            <option value="escalated">Escalated to human</option>
          </select>
        </label>
        <label className="font-semibold text-deep">Language
          <select className="field mt-1" value={filters.language} onChange={(e) => update({ language: e.target.value })}>
            <option value="">All languages</option>
            <option value="hindi">Hindi (Devanagari)</option>
            <option value="roman">English / Hinglish (Roman)</option>
          </select>
        </label>
        <label className="font-semibold text-deep">Sort
          <select className="field mt-1" value={filters.sort} onChange={(e) => update({ sort: e.target.value as Filters["sort"] })}>
            <option value="recent">Most recent</option>
            <option value="oldest">Oldest</option>
            <option value="messages">Most messages</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {([["all", "All time"], ["today", "Today"], ["yesterday", "Yesterday"], ["last7", "Last 7 days"], ["last30", "Last 30 days"], ["custom", "Custom dates"]] as [Preset, string][]).map(([key, label]) => (
          <button key={key} type="button" onClick={() => update({ preset: key })}
            aria-pressed={filters.preset === key}
            className={`rounded-full px-3 py-1 text-sm font-bold transition ${filters.preset === key ? "bg-deep text-white" : "bg-blush text-deep hover:bg-dusty/60"}`}>
            {label}
          </button>
        ))}
        <label className="ml-1 flex items-center gap-2 font-semibold text-deep">
          <input type="checkbox" checked={filters.hasAppointment}
            onChange={(e) => update({ hasAppointment: e.target.checked })} />
          Only with an appointment
        </label>
      </div>
      {filters.preset === "custom" && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="font-semibold text-deep">From <input type="date" className="field !w-auto" value={filters.customFrom}
            onChange={(e) => update({ customFrom: e.target.value })} /></label>
          <label className="font-semibold text-deep">To <input type="date" className="field !w-auto" value={filters.customTo}
            onChange={(e) => update({ customTo: e.target.value })} /></label>
          {customInvalid && <span className="text-sm text-deep">Choose both dates. The range must be 366 days or fewer.</span>}
        </div>
      )}
      <p className="text-xs leading-snug text-ink/70">
        Status: <strong>Active</strong> means a message in the last 30 minutes. <strong>Completed</strong> means the linked booking request was accepted. <strong>Escalated</strong> is set only by a human handoff (not built yet). A quiet chat is not marked abandoned or completed.
        {" "}{live ? "Live updates are on." : "Updates every 30 seconds."}
      </p>
    </section>

    {listError && <p role="alert" className="rounded-3xl bg-blush p-5 font-bold text-deep">{listError}</p>}

    <div className="grid items-start gap-4 lg:grid-cols-[23rem_minmax(0,1fr)]">
      {/* LEFT: conversation list */}
      <section aria-label="Conversation list"
        className={`card min-w-0 p-3 md:p-4 ${selectedId ? "hidden lg:block" : ""}`}>
        <div className="flex items-center justify-between gap-2 px-2 pb-2">
          <h2 className="text-xl font-extrabold text-deep">All conversations{!listLoading && ` (${total})`}</h2>
          <button type="button" className="text-sm font-bold text-deep underline" onClick={() => void loadList(false)}>Refresh</button>
        </div>
        {listLoading && <p className="p-4 text-lg">Loading conversations...</p>}
        {!listLoading && rows.length === 0 && (
          <div className="p-4">
            <p className="text-lg font-bold text-deep">No conversations found. Customer interactions handled by Nixi will appear here.</p>
            <p className="mt-2 text-sm text-ink/70">
              {filters.search || filters.status || filters.language || filters.hasAppointment || filters.preset !== "all"
                ? "No chats match the current search or filters."
                : "Chats from before transcript logging was switched on were not saved. New chats appear here as soon as a customer messages Nixi."}
            </p>
          </div>
        )}
        <div className="grid gap-1.5">
          {rows.map((r) => (
            <button key={r.id} type="button" onClick={() => select(r.id)}
              aria-current={selectedId === r.id ? "true" : undefined}
              className={`grid gap-1 rounded-2xl px-3 py-2.5 text-left transition ${selectedId === r.id ? "bg-deep text-white" : "bg-white hover:bg-blush/60"}`}>
              <div className="flex items-start justify-between gap-2">
                <span className="break-words text-base font-extrabold">{r.customer_name || "Customer name not given"}</span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  selectedId === r.id ? "bg-white/20 text-white" : STATUS_CLASS[r.status]}`}>
                  {STATUS_LABEL[r.status]}
                </span>
              </div>
              {(r.customer_phone || r.customer_email) && (
                <span className={`text-xs ${selectedId === r.id ? "text-white/80" : "text-ink/70"}`}>
                  {[r.customer_phone, r.customer_email].filter(Boolean).join(" · ")}
                </span>
              )}
              <span className={`line-clamp-2 text-sm ${selectedId === r.id ? "text-white/90" : "text-ink/85"}`}>
                {r.last_sender === "nixi" ? "Nixi: " : r.last_sender === "customer" ? "Customer: " : r.last_sender === "system" ? "System: " : ""}
                {r.last_message || "No messages"}
              </span>
              <span className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-semibold ${selectedId === r.id ? "text-white/75" : "text-ink/60"}`}>
                <span>{showDate(r.last_message_at)}</span>
                <span>· {r.message_count} message{r.message_count === 1 ? "" : "s"}</span>
                {r.language && <span>· {LANGUAGE_LABEL[r.language]}</span>}
                {r.has_appointment && <span className="rounded-full bg-lime px-1.5 text-ink">Appointment</span>}
              </span>
            </button>
          ))}
        </div>
        {total > PAGE && (
          <div className="flex items-center justify-between gap-2 px-2 pt-3 text-sm font-semibold text-deep">
            <button type="button" className="btn !px-4 !py-1.5 text-sm disabled:opacity-40"
              disabled={page === 0 || listLoading} onClick={() => setPage((p) => Math.max(0, p - 1))}>← Previous</button>
            <span>Page {page + 1} of {pages}</span>
            <button type="button" className="btn !px-4 !py-1.5 text-sm disabled:opacity-40"
              disabled={page + 1 >= pages || listLoading} onClick={() => setPage((p) => p + 1)}>Next →</button>
          </div>
        )}
      </section>

      {/* RIGHT: conversation viewer */}
      <section aria-label="Conversation viewer"
        className={`card min-w-0 p-4 md:p-6 ${selectedId ? "" : "hidden lg:block"}`}>
        {!selectedId && (
          <div className="grid min-h-[18rem] place-items-center p-6 text-center">
            <div>
              <p className="text-xl font-extrabold text-deep">Select a conversation</p>
              <p className="mt-2 text-lg">Pick a chat on the left to read the full interaction between the customer and Nixi.</p>
            </div>
          </div>
        )}
        {selectedId && (
          <>
            <div className="mb-3 flex items-center justify-between gap-3">
              <button type="button" onClick={backToList} className="rounded-full bg-blush px-4 py-1.5 font-bold text-deep lg:hidden">
                ← Back to list
              </button>
              <button type="button" className="text-sm font-bold text-deep underline lg:hidden" onClick={() => void loadDetail(selectedId, false)}>Refresh</button>
            </div>
            {detailLoading && <p className="p-4 text-lg">Loading conversation...</p>}
            {detailError && <p role="alert" className="rounded-3xl bg-blush p-5 font-bold text-deep">{detailError}</p>}
            {detail && (
              <>
                <header className="border-b border-blush pb-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="break-words text-2xl font-extrabold text-deep">{detail.conversation.customer_name || "Customer name not given"}</h2>
                      <p className="mt-0.5 text-sm text-ink/70">
                        Conversation ID: <span className="select-all font-mono text-xs">{detail.conversation.id}</span>
                      </p>
                    </div>
                    {status && <span className={`rounded-full px-3 py-1 text-sm font-bold ${STATUS_CLASS[status]}`}>{STATUS_LABEL[status]}</span>}
                  </div>

                  <div className="mt-3 grid gap-3 text-sm md:grid-cols-3">
                    <div className="rounded-2xl bg-white p-3">
                      <p className="text-xs font-bold uppercase tracking-wide text-deep/70">Customer</p>
                      <p className="mt-1"><span className="text-ink/60">Name: </span>{detail.conversation.customer_name || "Not given"}</p>
                      <p><span className="text-ink/60">Phone: </span>{detail.conversation.customer_phone || "Not given"}</p>
                      <p className="break-words"><span className="text-ink/60">Email: </span>{detail.conversation.customer_email || "Not given"}</p>
                      <p className="break-all font-mono text-xs"><span className="font-sans text-ink/60">Customer ID: </span>{detail.conversation.customer_id || "No patient record yet"}</p>
                    </div>
                    <div className="rounded-2xl bg-white p-3">
                      <p className="text-xs font-bold uppercase tracking-wide text-deep/70">Conversation</p>
                      <p><span className="text-ink/60">Started: </span>{showFull(detail.conversation.started_at)}</p>
                      <p><span className="text-ink/60">Last activity: </span>{showFull(detail.conversation.last_message_at)}</p>
                      <p><span className="text-ink/60">Messages: </span>{detail.conversation.message_count}</p>
                      <p><span className="text-ink/60">Span: </span>{detail.conversation.message_count > 1
                        ? `${Math.max(0, Math.round((Date.parse(detail.conversation.last_message_at) - Date.parse(detail.conversation.started_at)) / 60000))} min (first to last message)`
                        : "Not available"}</p>
                      <p><span className="text-ink/60">Language: </span>{detail.conversation.language ? LANGUAGE_LABEL[detail.conversation.language] : "Not detected"}</p>
                      <p><span className="text-ink/60">Channel: </span>Website chat</p>
                    </div>
                    <div className="rounded-2xl bg-white p-3">
                      <p className="text-xs font-bold uppercase tracking-wide text-deep/70">Appointment</p>
                      {appointment ? <>
                        <p><span className="text-ink/60">Service: </span>{appointment.service || "No service chosen"}</p>
                        <p><span className="text-ink/60">Doctor: </span>{appointment.doctor || "Not listed"}</p>
                        <p><span className="text-ink/60">Requested for: </span>{showFull(request?.proposed_start ?? appointment.starts_at)}</p>
                        <p><span className="text-ink/60">Status: </span>{appointment.status}</p>
                        <p><span className="text-ink/60">Booked on: </span>{showFull(appointment.created_at)}</p>
                        <p className="break-all font-mono text-xs"><span className="font-sans text-ink/60">Appointment ID: </span>{appointment.id}</p>
                        <a href="/bookings" className="mt-1 inline-block font-bold text-deep underline">Open the Bookings page →</a>
                      </> : request ? <>
                        <p>Booking request: <strong>{request.status}</strong></p>
                        <p><span className="text-ink/60">Requested for: </span>{request.proposed_start ? showFull(request.proposed_start) : "Not available"}</p>
                        <p><span className="text-ink/60">Sent: </span>{showFull(request.created_at)}</p>
                        <p className="mt-1 text-ink/70">No appointment yet. Staff must accept the request first.</p>
                        <a href="/virtual" className="mt-1 inline-block font-bold text-deep underline">Open the Requests page →</a>
                      </> : <p className="mt-1 text-ink/70">No booking request or appointment was created in this conversation.</p>}
                    </div>
                  </div>
                </header>

                <div role="log" aria-label="Conversation transcript"
                  className="mt-4 flex max-h-[70svh] min-h-[16rem] flex-col gap-3 overflow-y-auto rounded-2xl bg-cream/70 p-3 md:p-4">
                  {detail.has_more && (
                    <button type="button" className="mx-auto rounded-full border-2 border-rose px-4 py-1.5 text-sm font-bold text-deep disabled:opacity-50"
                      disabled={loadingOlder}
                      onClick={() => {
                        const oldest = detail.messages[0];
                        if (oldest) void loadDetail(detail.conversation.id, false, oldest);
                      }}>
                      {loadingOlder ? "Loading older messages..." : "Load older messages"}
                    </button>
                  )}
                  {olderError && <p role="alert" className="text-center text-sm font-bold text-deep">{olderError}</p>}
                  {detail.messages.length === 0 && <p className="p-4 text-center text-lg">No messages in this conversation.</p>}
                  {detail.messages.map((m) => {
                    const time = showClock(m.created_at);
                    const full = showFull(m.created_at);
                    if (m.sender_type === "system") {
                      return (
                        <div key={m.id} className="mx-auto max-w-[90%] rounded-full bg-blush px-3 py-1 text-center text-xs font-semibold text-deep">
                          <span className="font-extrabold">System event</span> · {full} · {m.content}
                        </div>
                      );
                    }
                    const isNixi = m.sender_type === "nixi";
                    const name = isNixi ? "Nixi · AI receptionist"
                      : m.sender_type === "human_agent" ? "Staff member"
                      : detail.conversation.customer_name || "Customer";
                    const bookingForm = isNixi && m.message_type === "booking_form";
                    const meta = m.metadata as Record<string, unknown>;
                    return (
                      <div key={m.id} className={`flex max-w-[90%] items-end gap-2 ${isNixi ? "self-end flex-row-reverse" : "self-start"}`}>
                        {isNixi && <img src="/nixi.jpg" alt="" className="mb-1 h-8 w-8 shrink-0 rounded-full object-cover object-top" />}
                        <div className={`min-w-0 rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${
                          isNixi ? "bg-deep text-white" : "border border-blush bg-white text-ink"}`}>
                          <p className={`mb-0.5 text-[11px] font-bold ${isNixi ? "text-white/80" : "text-deep/75"}`}>
                            {name} · <time dateTime={m.created_at} title={full}>{time}</time>
                          </p>
                          <p className="whitespace-pre-wrap break-words">{m.content}</p>
                          {bookingForm && typeof meta.doctor === "string" && (
                            <p className={`mt-1.5 rounded-xl px-2 py-1 text-xs ${isNixi ? "bg-white/15" : "bg-blush/60"}`}>
                              Booking form shown: {typeof meta.service === "string" ? `${meta.service}, ` : ""}{meta.doctor}
                              {typeof meta.clinic === "string" ? ` · ${meta.clinic}` : ""}{typeof meta.time === "string" ? ` · ${meta.time}` : ""}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  <div ref={bottomRef} />
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  </>;
}
