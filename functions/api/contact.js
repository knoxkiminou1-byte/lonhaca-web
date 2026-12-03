// POST /api/contact — Cloudflare Pages Function for lonhaca.com
//
// Port of the Next.js route handler in lonha-site/app/api/contact/route.ts,
// which the static export to Cloudflare Pages dropped (so the live form's
// POST to /api/contact had nothing behind it). Field names, validation and
// the honeypot match components/ContactForm.tsx exactly; the same form is
// used on /contact (EN) and /es/contacto (ES).
//
// Delivery routes, in order — no paid service, no hard-coded secrets:
//   1. Cloudflare Email Routing "send_email" binding.
//      Pages project settings -> Functions -> Email Routing bindings:
//      variable name SEND_EMAIL. Recipient comes from env CONTACT_TO
//      (the firm's mailbox, e.g. its Migadu address). The binding only
//      delivers to destination addresses verified in Email Routing.
//   2. env CONTACT_WEBHOOK_URL — an HTTPS endpoint that accepts a JSON POST
//      (a free automation/webhook inbox of the firm's choosing).
//   3. Neither configured -> 503 { ok:false, error:"delivery_not_configured" }.
//      The form then honestly shows its "call the firm directly" error.
//      A submission is NEVER reported as sent when nothing delivered it.
//
// Honeypot: the form's hidden "website" field is invisible to people. If it
// arrives filled, the request is a bot: return 200 without delivering, so
// the bot moves on and no real submission is affected.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[\d\s().+-]{7,40}$/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function countUrls(text) {
  return (String(text).match(/https?:\/\/|www\./gi) || []).length;
}

async function deliverViaEmailBinding(env, payload) {
  const to = String(env.CONTACT_TO || "").trim();
  if (!to) throw new Error("CONTACT_TO is not set");
  const { EmailMessage } = await import("cloudflare:email");
  const from = String(env.CONTACT_FROM || "").trim() || to;
  const subject = `New contact form submission — ${payload.name}`;
  const text = [
    `Name: ${payload.name}`,
    `Phone: ${payload.phone}`,
    `Email: ${payload.email}`,
    `Preferred language: ${payload.language === "es" ? "Español" : "English"}`,
    `Submitted: ${payload.submittedAt}`,
    "",
    payload.message,
  ].join("\n");
  const raw = [
    `From: ${from}`,
    `To: ${to}`,
    `Reply-To: ${payload.email}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    text,
  ].join("\r\n");
  await env.SEND_EMAIL.send(new EmailMessage(from, to, raw));
}

async function deliverViaWebhook(env, payload) {
  let url;
  try {
    url = new URL(env.CONTACT_WEBHOOK_URL);
    const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "https:" && !isLocal) throw new Error("https required");
  } catch {
    return json({ ok: false, error: "Contact webhook is invalid." }, 500);
  }
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return json({ ok: false, error: "Contact webhook could not be reached." }, 502);
  }
  if (!response.ok) return json({ ok: false, error: "Contact webhook failed." }, 502);
  return json({ ok: true });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let formData;
  try {
    formData = await request.formData();
  } catch {
    return json({ ok: false, error: "Invalid form submission." }, 400);
  }

  const clean = (name, max) => String(formData.get(name) ?? "").trim().slice(0, max);

  // Honeypot — see header note.
  if (clean("website", 200)) return json({ ok: true });

  const payload = {
    name: clean("name", 120),
    phone: clean("phone", 40),
    email: clean("email", 254),
    language: clean("language", 8) === "es" ? "es" : "en",
    message: clean("message", 500),
    submittedAt: new Date().toISOString(),
    source: "lonha-website-contact-form",
  };

  const fields = {};
  if (!payload.name) fields.name = "Please enter your name.";
  if (!PHONE_RE.test(payload.phone)) fields.phone = "Please enter a phone number using digits, spaces, or hyphens.";
  if (!EMAIL_RE.test(payload.email)) fields.email = "Please enter a valid email address.";
  if (!payload.message) fields.message = "Please tell us briefly what's happening.";
  if (countUrls(payload.message) > 3) fields.message = "Please remove the links from your message and resubmit.";
  if (!formData.get("consent")) fields.consent = "Please confirm that you understand this form is not a guarantee of representation.";
  if (Object.keys(fields).length > 0) {
    return json({ ok: false, error: "Please complete all required fields.", fields }, 400);
  }

  if (env.SEND_EMAIL) {
    try {
      await deliverViaEmailBinding(env, payload);
      return json({ ok: true });
    } catch (error) {
      console.error("[contact] email binding delivery failed:", error?.message);
      return json({ ok: false, error: "The message could not be delivered. Please call the firm directly." }, 502);
    }
  }

  if (env.CONTACT_WEBHOOK_URL) {
    return deliverViaWebhook(env, payload);
  }

  console.error("[contact] no delivery route configured (set SEND_EMAIL binding or CONTACT_WEBHOOK_URL)");
  return json(
    { ok: false, error: "delivery_not_configured", detail: "Contact form delivery is not configured yet. Please call the firm directly." },
    503,
  );
}

export async function onRequest(context) {
  if (context.request.method === "POST") return onRequestPost(context);
  return json({ ok: false, error: "Method not allowed." }, 405);
}
