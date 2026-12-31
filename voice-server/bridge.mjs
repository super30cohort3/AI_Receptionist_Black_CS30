
const PHONE_RATE = 24000;
const GEMINI_INPUT_RATE = 16000;
const OUTPUT_CHUNK = 960; // 20 ms at 24 kHz, 16-bit mono

const TOOLS = [
  {
    name: "list_doctors",
    description: "List doctors available at this clinic.",
    parameters: {
      type: "OBJECT",
      properties: {}
    }
  },
  {
    name: "get_slots",
    description: "Find available appointment times for a doctor on a date.",
    parameters: {
      type: "OBJECT",
      properties: {
        doctor_id: { type: "STRING" },
        date: {
          type: "STRING",
          description: "Date in YYYY-MM-DD format."
        }
      },
      required: ["doctor_id", "date"]
    }
  },
  {
    name: "request_booking",
    description: "Submit a booking request after the caller confirms the details.",
    parameters: {
      type: "OBJECT",
      properties: {
        patient_name: { type: "STRING" },
        phone: {
          type: "STRING",
          description: "10-digit phone number."
        },
        doctor_id: { type: "STRING" },
        slot_start: {
          type: "STRING",
          description: "Exactly as returned by get_slots."
        }
      },
      required: [
        "patient_name",
        "phone",
        "doctor_id",
        "slot_start"
      ]
    }
  }
];

const instructions = (from, now) => `
You are NIXI, an AI receptionist for a healthcare clinic, speaking on a phone call.

Start by greeting the caller and introducing yourself as the clinic's AI receptionist.

Speak the caller's language: Hindi, English or Hinglish.
Keep replies short, natural and friendly.
Ask one question at a time.
Do not speak too quickly.

Current time in India:
${now.toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata",
  dateStyle: "full",
  timeStyle: "short"
})}

Always communicate appointment times in Indian Standard Time.

Caller phone number: ${from || "unknown; ask the caller for it"}.

BOOKING PROCEDURE:

1. Ask which doctor the caller wants.
2. Use list_doctors to retrieve the doctors.
3. Ask for the appointment date.
4. Use get_slots to retrieve available times.
5. Offer only the returned available times.
6. Ask for the patient's name.
7. Confirm the 10-digit phone number.
8. Read the doctor, date, time, name and phone number back.
9. Ask the caller to confirm.
10. Only after confirmation, call request_booking.

A booking request is NOT a confirmed appointment.
Only say the request was submitted if request_booking returns saved: true.
Tell the caller the clinic will review and confirm it.

Never invent doctors or appointment times.
Do not provide medical advice.
You cannot reschedule or cancel appointments.
For cancellations or rescheduling, ask the caller to contact the clinic.
`;

function resample24to16(input) {
  const sampleCount = Math.floor(input.length / 2);

  if (sampleCount < 2) return Buffer.alloc(0);

  const outputCount = Math.floor((sampleCount - 1) * 2 / 3) + 1;
  const output = Buffer.alloc(outputCount * 2);

  for (let i = 0; i < outputCount; i++) {
    const position = i * 1.5;
    const left = Math.floor(position);
    const fraction = position - left;
    const right = Math.min(left + 1, sampleCount - 1);

    const a = input.readInt16LE(left * 2);
    const b = input.readInt16LE(right * 2);

    const value = a * (1 - fraction) + b * fraction;

    output.writeInt16LE(
      Math.max(-32768, Math.min(32767, Math.round(value))),
      i * 2
    );
  }

  return output;
}

export function bridge(
  phone,
  ai,
  db,
  now = new Date(),
  model = "gemini-live-1"
) {
  let streamSid = "";
  let callerNumber = "";

  let socketReady = false;
  let setupSent = false;
  let setupReady = false;
  let callStarted = false;

  let outputBuffer = Buffer.alloc(0);

  const offeredSlots = new Set();

  function sendAI(message) {
    return ai.send(JSON.stringify(message));
  }

  function sendPhone(message) {
    return phone.send(JSON.stringify({
      ...message,
      stream_sid: streamSid
    }));
  }

  function playAudio(buffer) {
    if (!buffer.length) return;

    sendPhone({
      event: "media",
      media: {
        payload: buffer.toString("base64")
      }
    });
  }

  // Send Gemini configuration only after the phone stream has started.
  function sendSetup() {
    if (!socketReady || !streamSid || setupSent) return;

    setupSent = true;

    sendAI({
      setup: {
        model: `models/${model}`,

        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: "Fola"
              }
            }
          }
        },

        systemInstruction: {
          parts: [{
            text: instructions(callerNumber, now)
          }]
        },

        tools: [{
          functionDeclarations: TOOLS
        }],

        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false
          }
        }
      }
    });

    console.log("Gemini setup sent.");
  }

  function begin() {
    if (!setupReady || !streamSid || callStarted) return;

    callStarted = true;

    console.log("Gemini Live session ready.");

    // Ask Gemini to greet the caller.
    sendAI({
      clientContent: {
        turns: [{
          role: "user",
          parts: [{
            text: "Greet the caller now. Introduce yourself as NIXI, the clinic's AI receptionist. Speak naturally and briefly."
          }]
        }],
        turnComplete: true
      }
    });
  }

  async function runTool(name, args) {
    if (name === "list_doctors") {
      return await db.doctors();
    }

    if (name === "get_slots") {
      if (
        typeof args.doctor_id !== "string" ||
        typeof args.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(args.date)
      ) {
        return {
          error: "A valid doctor ID and date are required."
        };
      }

      const slots = await db.slots(
        args.doctor_id,
        args.date
      );

      slots.forEach((slot) => {
        offeredSlots.add(
          `${args.doctor_id}|${slot.slot_start}`
        );
      });

      return slots.map((slot) => ({
        slot_start: slot.slot_start,
        india_time: new Date(
          slot.slot_start
        ).toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata"
        })
      }));
    }

    if (name === "request_booking") {
      const patientName = String(
        args.patient_name ?? ""
      ).trim();

      const number = String(args.phone ?? "")
        .replace(/\D/g, "")
        .slice(-10);

      if (!patientName || number.length !== 10) {
        return {
          error: "A valid patient name and 10-digit phone number are required."
        };
      }

      if (
        typeof args.doctor_id !== "string" ||
        typeof args.slot_start !== "string" ||
        !offeredSlots.has(
          `${args.doctor_id}|${args.slot_start}`
        )
      ) {
        return {
          error: "The selected time was not returned by get_slots. Please check availability again."
        };
      }

      await db.request(
        patientName.slice(0, 200),
        number,
        args.doctor_id,
        args.slot_start
      );

      return {
        saved: true,
        status: "pending clinic approval"
      };
    }

    return { error: "Unknown tool." };
  }

  async function answerTools(functionCalls) {
    const responses = [];

    for (const call of functionCalls) {
      let result;

      try {
        result = await runTool(
          call.name,
          call.args || {}
        );
      } catch (error) {
        console.error("Booking tool error:", error.message);

        result = {
          error: "Unable to complete this request. Please try again."
        };
      }

      responses.push({
        id: call.id,
        name: call.name,
        // Gemini only accepts an object here, and lists of doctors or slots are arrays.
        response: Array.isArray(result) ? { result } : result
      });
    }

    if (responses.length) {
      sendAI({
        toolResponse: {
          functionResponses: responses
        }
      });
    }
  }

  return {
    ready() {
      socketReady = true;
      sendSetup();
    },

    async fromPhone(message) {
      if (message.event === "start") {
        streamSid = message.start?.stream_sid || "";

        callerNumber = String(
          message.start?.from ?? ""
        ).replace(/\D/g, "").slice(-10);

        console.log("Exotel stream started.");

        sendSetup();
        return;
      }

      if (
        message.event === "media" &&
        callStarted &&
        message.media?.payload
      ) {
        const phoneAudio = Buffer.from(
          message.media.payload,
          "base64"
        );

        // Exotel 24 kHz PCM -> Gemini 16 kHz PCM.
        const geminiAudio = resample24to16(phoneAudio);

        if (geminiAudio.length) {
          sendAI({
            realtimeInput: {
              audio: {
                mimeType: `audio/pcm;rate=${GEMINI_INPUT_RATE}`,
                data: geminiAudio.toString("base64")
              }
            }
          });
        }
      }
    },

    async fromAI(message) {
      if (message.setupComplete) {
        console.log("Gemini setup completed.");
        setupReady = true;
        begin();
        return;
      }

      if (message.error) {
        console.error(
          "Gemini API error:",
          JSON.stringify(message.error)
        );
        return;
      }

      // Handle Gemini function calls.
      if (message.toolCall?.functionCalls?.length) {
        console.log("Gemini requested a tool call.");

        await answerTools(
          message.toolCall.functionCalls
        );
        return;
      }

      const content = message.serverContent;

      if (!content) return;

      // Caller interrupted Gemini.
      if (content.interrupted) {
        outputBuffer = Buffer.alloc(0);

        sendPhone({
          event: "clear"
        });

        console.log("Gemini response interrupted.");
        return;
      }

      const parts = content.modelTurn?.parts || [];

      for (const part of parts) {
        if (part.inlineData?.data) {
          const audio = Buffer.from(
            part.inlineData.data,
            "base64"
          );

          outputBuffer = Buffer.concat([
            outputBuffer,
            audio
          ]);

          while (outputBuffer.length >= OUTPUT_CHUNK) {
            playAudio(
              outputBuffer.subarray(0, OUTPUT_CHUNK)
            );

            outputBuffer = outputBuffer.subarray(
              OUTPUT_CHUNK
            );
          }
        }
      }

      // Flush remaining audio when Gemini finishes speaking.
      if (content.turnComplete && outputBuffer.length) {
        const padding =
          (OUTPUT_CHUNK -
            (outputBuffer.length % OUTPUT_CHUNK)) %
          OUTPUT_CHUNK;

        playAudio(Buffer.concat([
          outputBuffer,
          Buffer.alloc(padding)
        ]));

        outputBuffer = Buffer.alloc(0);
      }
    }
  };
}
