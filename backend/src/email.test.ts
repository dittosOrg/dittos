import { test } from "bun:test"
import { sendProjectEmail } from "./email.ts"

test(
  "sends a real email using SMTP credentials from .env",
  async () => {
    await sendProjectEmail({
      name: "SMTP Test",
      email: process.env.MAIL_FROM || process.env.SMTP_USER || "",
      service: "SMTP Verification",
      timeline: "Immediate",
      brief: `Live SMTP test sent at ${new Date().toISOString()}.`,
    })
  },
  30_000,
)
