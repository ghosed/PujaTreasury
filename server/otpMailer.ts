import nodemailer from 'nodemailer';

export type OtpMailerMode = 'resend' | 'smtp' | 'unconfigured';

function cleanEnv(name: string): string {
  const raw = process.env[name]?.trim() ?? '';
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

export function getOtpMailerMode(): OtpMailerMode {
  if (cleanEnv('RESEND_API_KEY') && cleanEnv('OTP_FROM_EMAIL')) {
    return 'resend';
  }
  if (cleanEnv('SMTP_HOST') && cleanEnv('SMTP_USER') && cleanEnv('SMTP_PASS')) {
    return 'smtp';
  }
  return 'unconfigured';
}

export function isOtpMailerConfigured(): boolean {
  return getOtpMailerMode() !== 'unconfigured';
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function sendOtpEmail(
  toEmail: string,
  code: string,
  recipientName?: string
): Promise<void> {
  const mode = getOtpMailerMode();
  if (mode === 'unconfigured') {
    throw new Error(
      'OTP email delivery is not configured on the server. Configure either RESEND_API_KEY + OTP_FROM_EMAIL or SMTP_HOST, SMTP_USER, and SMTP_PASS in Secrets.'
    );
  }

  const greetingName = recipientName?.trim() ? ` ${escapeHtml(recipientName.trim())}` : '';
  const subject = 'Your HDBS Puja Financials AI Chatbot Verification Code';
  const textBody = [
    `Hello${recipientName?.trim() ? ` ${recipientName.trim()}` : ''},`,
    '',
    `Your one-time verification code for HDBS Puja Financials AI Chatbot is: ${code}`,
    '',
    'This code expires in 10 minutes and can only be used once.',
    'If you did not request this code, you can safely ignore this email.',
  ].join('\n');

  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; color: #0f172a;">
      <h2 style="font-size: 16px; margin: 0 0 12px;">HDBS Puja Financials AI Chatbot Verification</h2>
      <p style="font-size: 14px; line-height: 1.5; margin: 0 0 16px;">
        Hello${greetingName}, use the one-time verification code below to open the AI Chatbot:
      </p>
      <div style="font-family: 'Courier New', monospace; font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 18px; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 8px; text-align: center; color: #0f172a;">
        ${escapeHtml(code)}
      </div>
      <p style="font-size: 12px; color: #475569; margin: 16px 0 0; line-height: 1.5;">
        This code expires in 10 minutes and can only be used once. If you did not request it, you may safely ignore this email.
      </p>
    </div>
  `.trim();

  if (mode === 'resend') {
    const apiKey = cleanEnv('RESEND_API_KEY');
    const fromEmail = cleanEnv('OTP_FROM_EMAIL');
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject,
        text: textBody,
        html: htmlBody,
      }),
    });

    if (!resp.ok) {
      let detail = `status ${resp.status}`;
      try {
        const errBody = (await resp.json()) as { message?: string };
        if (errBody?.message) detail = errBody.message;
      } catch {
        // ignore
      }
      throw new Error(`Failed to send verification email via Resend (${detail}).`);
    }
    return;
  }

  const host = cleanEnv('SMTP_HOST');
  const portRaw = Number(cleanEnv('SMTP_PORT') || '587');
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 587;
  const secureEnv = cleanEnv('SMTP_SECURE');
  const secure =
    secureEnv !== '' ? secureEnv.toLowerCase() === 'true' : port === 465;
  const user = cleanEnv('SMTP_USER');
  let pass = cleanEnv('SMTP_PASS');
  // Google displays Gmail App Passwords in 4-char space-separated groups
  if (host.toLowerCase().includes('gmail.com')) {
    pass = pass.replace(/\s+/g, '');
  }
  const from = cleanEnv('OTP_FROM_EMAIL') || user;

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 15_000,
  });

  await transporter.sendMail({
    from,
    to: toEmail,
    subject,
    text: textBody,
    html: htmlBody,
  });
}
