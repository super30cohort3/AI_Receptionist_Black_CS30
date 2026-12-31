// Server-only: saves the real messages exchanged between customers and Nixi
// in the website chat. Never import from a client component.
// Saves only what the customer and Nixi said, plus a booking-form link.
// It never stores AI prompts, keys, tokens, OTP codes or contact details
// taken from chat text.
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

export type LoggedChoice = {
  clinicId: string; doctorId: string; serviceId?: string; start: string;
  clinic: string; city: string; doctor: string; service?: string; time: string;
};
export type StoredReply = { reply: string; choice?: LoggedChoice };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MESSAGE_ID = /^[A-Za-z0-9-]{8,100}$/;
const MAX_MESSAGE = 4000;

// Reads the optional conversation id and per-message id sent by the chat page.
export function readConversationRef(value: unknown): { conversationId?: string; messageId?: string } {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const cid = typeof v.conversationId === "string" ? v.conversationId.trim() : "";
  const mid = typeof v.messageId === "string" ? v.messageId.trim() : "";
  return {
    conversationId: UUID.test(cid) ? cid.toLowerCase() : undefined,
    messageId: MESSAGE_ID.test(mid) ? mid : undefined,
  };
}

// Script type of a customer message. This is not a language translation:
// Devanagari text is "hindi"; Latin text is "roman" (English or Hinglish).
// Text with no letters (numbers, emoji only) has no detected language.
export function detectLanguage(text: string): "hindi" | "roman" | null {
  if (/[\u0900-\u097F]/.test(text)) return "hindi";
  if (/[A-Za-z]/.test(text)) return "roman";
  return null;
}

export type Exchange = {
  conversationId: string;
  patientMessageId: string | null;
  // Present when this exact customer message was already saved and answered
  // (a retried request), so the same reply is returned without calling the AI.
  storedReply?: StoredReply;
};

function readChoice(metadata: unknown): LoggedChoice | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const m = metadata as Record<string, unknown>;
  if (typeof m.clinicId !== "string" || typeof m.doctorId !== "string" || typeof m.start !== "string") return undefined;
  return m as unknown as LoggedChoice;
}

async function storedReplyFor(db: SupabaseClient, patientMessageId: string): Promise<StoredReply | null> {
  const { data, error } = await db.from("conversation_messages")
    .select("content, metadata").eq("reply_to_message_id", patientMessageId)
    .eq("sender_type", "nixi").order("created_at", { ascending: true }).limit(1)
    .returns<{ content: string; metadata: unknown }[]>();
  if (error || !data?.length) return null;
  const choice = readChoice(data[0].metadata);
  return { reply: data[0].content, ...(choice && { choice }) };
}

// Saves the customer message that just arrived and returns the conversation
// it belongs to. A new conversation is started when there is no valid id.
// Never throws: a logging problem must not break the customer's chat.
export async function beginExchange(
  db: SupabaseClient, text: string, ref: { conversationId?: string; messageId?: string },
): Promise<Exchange | null> {
  const content = text.trim().slice(0, MAX_MESSAGE);
  if (!content) return null;
  const language = detectLanguage(content);

  try {
    let conversationId = ref.conversationId;
    if (conversationId) {
      const { data, error } = await db.from("conversations")
        .select("id").eq("id", conversationId).maybeSingle<{ id: string }>();
      if (error || !data) conversationId = undefined;
    }
    if (!conversationId) {
      const { data, error } = await db.from("conversations")
        .insert({ language, channel: "web_chat", status: "active" })
        .select("id").single<{ id: string }>();
      if (error || !data) {
        console.error("Conversation log: could not start a conversation", error?.code ?? "no row");
        return null;
      }
      conversationId = data.id;
    }

    const messageId = ref.messageId ?? randomUUID();
    const insert = await db.from("conversation_messages").insert({
      conversation_id: conversationId, sender_type: "customer", content,
      message_type: "text", channel: "web_chat", client_message_id: messageId,
    }).select("id").single<{ id: string }>();

    if (insert.error) {
      if (insert.error.code === "23505") {
        // The same customer message was saved before (a retried request).
        const { data: existing } = await db.from("conversation_messages")
          .select("id").eq("conversation_id", conversationId)
          .eq("client_message_id", messageId).maybeSingle<{ id: string }>();
        if (existing) {
          const storedReply = await storedReplyFor(db, existing.id) ?? undefined;
          return { conversationId, patientMessageId: existing.id, ...(storedReply && { storedReply }) };
        }
      }
      console.error("Conversation log: could not save the customer message", insert.error.code ?? "unknown");
      return { conversationId, patientMessageId: null };
    }

    if (language) {
      const { error } = await db.from("conversations")
        .update({ language, updated_at: new Date().toISOString() }).eq("id", conversationId);
      if (error) console.error("Conversation log: could not update the language", error.code ?? "unknown");
    }
    return { conversationId, patientMessageId: insert.data?.id ?? null };
  } catch {
    console.error("Conversation log: customer message could not be saved");
    return null;
  }
}

// Saves Nixi's actual reply after the receptionist flow succeeded.
// A failed AI request is never saved here, because there is no reply.
export async function finishExchange(
  db: SupabaseClient, exchange: Exchange, reply: string, choice?: LoggedChoice,
): Promise<void> {
  const content = reply.trim().slice(0, MAX_MESSAGE);
  if (!content) return;
  try {
    const { error } = await db.from("conversation_messages").insert({
      conversation_id: exchange.conversationId, sender_type: "nixi", content,
      message_type: choice ? "booking_form" : "text", channel: "web_chat",
      reply_to_message_id: exchange.patientMessageId,
      metadata: choice ? choice : {},
    });
    if (error) console.error("Conversation log: could not save Nixi's reply", error.code ?? "unknown");

    if (choice && UUID.test(choice.clinicId)) {
      // The clinic becomes known when Nixi shows its booking form.
      // Keep the first clinic chosen; never move the conversation.
      const { error: updateError } = await db.from("conversations")
        .update({ clinic_id: choice.clinicId, updated_at: new Date().toISOString() })
        .eq("id", exchange.conversationId).is("clinic_id", null);
      if (updateError) console.error("Conversation log: could not link the clinic", updateError.code ?? "unknown");
    }
  } catch {
    console.error("Conversation log: Nixi's reply could not be saved");
  }
}

// Links a booking request (sent from the chat form) to its conversation,
// stores the contact details given in the form and adds a system event.
// The conversation must have shown a booking form for this clinic.
export async function linkConversationRequest(
  db: SupabaseClient, conversationId: string | undefined,
  input: { requestId: string; clinicId: string; patientName: string; patientPhone: string; patientEmail: string },
): Promise<void> {
  if (!conversationId || !UUID.test(conversationId) || !UUID.test(input.requestId)) return;
  try {
    const { data: form, error: formError } = await db.from("conversation_messages")
      .select("id").eq("conversation_id", conversationId).eq("sender_type", "nixi")
      .eq("message_type", "booking_form").contains("metadata", { clinicId: input.clinicId })
      .limit(1).returns<{ id: string }[]>();
    if (formError || !form?.length) return;

    const { data: linked, error } = await db.from("conversations").update({
      clinic_id: input.clinicId,
      pending_change_id: input.requestId,
      customer_name: input.patientName,
      customer_phone: input.patientPhone,
      customer_email: input.patientEmail || null,
      updated_at: new Date().toISOString(),
    }).eq("id", conversationId).is("pending_change_id", null)
      .or(`clinic_id.is.null,clinic_id.eq.${input.clinicId}`)
      .select("id").returns<{ id: string }[]>();
    if (error || !linked?.length) return;

    const { error: messageError } = await db.from("conversation_messages").insert({
      conversation_id: conversationId, sender_type: "system",
      content: "Customer sent the booking form. A booking request is now waiting for clinic review.",
      message_type: "system_event", channel: "web_chat", metadata: { request_id: input.requestId },
    });
    if (messageError) console.error("Conversation log: could not save the system event", messageError.code ?? "unknown");
  } catch {
    console.error("Conversation log: could not link the booking request");
  }
}
