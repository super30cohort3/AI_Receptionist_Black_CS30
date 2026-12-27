
import { NextResponse } from "next/server";
import { sendEmail } from "@/lib/notifications/email";

export async function POST() {
  try {
    const result = await sendEmail({
      to: process.env.GMAIL_USER!,
      subject: "NIVARA Email Integration Test",
      text: "Congratulations! Your NIVARA Gmail SMTP integration is working.",
    });

    return NextResponse.json({
      success: true,
      message: "Test email sent",
      result,
    });
  } catch (error) {
    console.error("Email error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Email sending failed",
      },
      { status: 500 }
    );
  }
}
