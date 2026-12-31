
export function supabase(
  {
    SUPABASE_URL: url,
    SUPABASE_SERVICE_ROLE_KEY: key,
    NIXI_CLINIC_ID: clinic
  },
  send = fetch
) {
  async function call(path, method = "GET", body = null, extraHeaders = {}) {
    const res = await send(`${url}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...extraHeaders
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000)
    });

    const data = await res.json().catch(() => null);

    if (!res.ok) {
      console.error("Supabase call error:", res.status, data);
      throw new Error("The database could not complete the request.");
    }

    return data;
  }

  return {
    doctors: () =>
      call(
        `doctors?select=id,name,specialization&active=eq.true&clinic_id=eq.${encodeURIComponent(clinic)}`
      ),

    slots: (doctorId, date) =>
      call("rpc/get_available_slots", "POST", {
        p_clinic_id: clinic,
        p_doctor_id: doctorId,
        p_date: date
      }),

    request: (name, phone, doctorId, start) =>
      call("rpc/create_new_request", "POST", {
        p_clinic_id: clinic,
        p_patient_name: name,
        p_patient_phone: phone,
        p_doctor_id: doctorId,
        p_proposed_start: start
      }),

    startCall: (callId, caller, helpline) =>
      call(
        "call_logs?on_conflict=provider_call_id",
        "POST",
        {
          clinic_id: clinic,
          provider_call_id: callId,
          caller_phone: caller || null,
          helpline_phone: helpline || null,
          call_time: new Date().toISOString(),
          status: "incoming"
        },
        { Prefer: "resolution=merge-duplicates,return=minimal" }
      ),

    updateCall: (callId, status, answeredAt = null) =>
      call(
        `call_logs?provider_call_id=eq.${encodeURIComponent(callId)}`,
        "PATCH",
        {
          status,
          ...(answeredAt ? { answered_at: answeredAt } : {})
        },
        { Prefer: "return=minimal" }
      ),

    finishCall: (callId, status, answeredAt) => {
      const endedAt = new Date();
      const duration = answeredAt
        ? Math.max(0, Math.floor((endedAt.getTime() - answeredAt.getTime()) / 1000))
        : 0;

      return call(
        `call_logs?provider_call_id=eq.${encodeURIComponent(callId)}`,
        "PATCH",
        {
          status,
          ended_at: endedAt.toISOString(),
          duration_seconds: duration,
          outcome: status === "failed" ? "unresolved" : "disconnected"
        },
        { Prefer: "return=minimal" }
      );
    }
  };
}
