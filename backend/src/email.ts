import nodemailer from "nodemailer";

export type ProjectInquiry = {
  name: string;
  email: string;
  service: string;
  timeline: string;
  brief: string;
};

type EmailConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
  to: string;
};

function getEmailConfig(): EmailConfig {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;

  const missing = [
    ["SMTP_HOST", SMTP_HOST],
    ["SMTP_USER", SMTP_USER],
    ["SMTP_PASS", SMTP_PASS],
  ]
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length > 0) {
    throw new Error(`Missing email configuration: ${missing.join(", ")}`);
  }

  const port = Number(process.env.SMTP_PORT ?? 465);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP_PORT must be a valid port number");
  }

  return {
    host: SMTP_HOST!,
    port,
    secure: process.env.SMTP_SECURE === "true" || port === 465,
    user: SMTP_USER!,
    password: SMTP_PASS!,
    from: process.env.MAIL_FROM || SMTP_USER!,
    to: process.env.MAIL_TO || SMTP_USER!,
  };
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!,
  );
}

export async function sendProjectEmail(project: ProjectInquiry): Promise<void> {
  const config = getEmailConfig();
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.password },
  });

  const subjectName = project.name.replace(/[\r\n]+/g, " ").slice(0, 120);
  const fields = [
    ["Name", project.name],
    ["Email", project.email],
    ["Service", project.service],
    ["Target timeline", project.timeline],
    ["Project brief", project.brief],
  ] as const;

  const text = fields
    .map(([label, value]) => `${label}:\n${value}`)
    .join("\n\n");
  const html = fields
    .map(
      ([label, value]) =>
        `<h2>${escapeHtml(label)}</h2><p style="white-space:pre-wrap">${escapeHtml(value)}</p>`,
    )
    .join("");

  await transporter.sendMail({
    from: config.from,
    to: config.to,
    replyTo: project.email,
    subject: `New project inquiry: ${subjectName}`,
    text,
    html: `<main>${html}</main>`,
  });
}
