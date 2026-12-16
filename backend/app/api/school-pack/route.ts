import { registrationResponse } from "@backend/lib/registration-response";
import { normalisePhone, schoolPackSchema } from "@shared/lib/validations";
import { registerCallback, resolveRegistrationKey, deliverCallback } from "@backend/lib/school-registry";
import { DashboardError } from "@backend/admin/access";
import { ZodError } from "zod";
import { defaultDispatcher } from "@backend/notifications/dispatcher";
import { emailTemplates, formatPrincipalSalutation } from "@backend/templates/email-templates";

export const runtime = "nodejs";

/**
 * POST /api/school-pack
 * Handles school registry / partnership callback requests from principals and coordinators.
 * Stores a pending callback and prepares the personalized Principal Capstone Invitation email.
 */
export async function POST(request: Request) {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return registrationResponse({ error: "Invalid request payload." }, { status: 400 });
  }

  const parsed = schoolPackSchema.safeParse(json);
  if (!parsed.success) {
    if (parsed.error.flatten().fieldErrors.registrationKey) {
      return registrationResponse({ error: "Invalid registration key." }, { status: 400 });
    }
    return registrationResponse(
      { error: "Please check the highlighted fields.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  // Honeypot check: pretend success to protect against automated bots
  if (parsed.data.company) return registrationResponse({ ok: true });

  const { name, role = "Principal", phone, email, schoolName: rawSchoolName, city: rawCity, schoolCity: rawSchoolCity } = parsed.data;
  const cleanPhone = normalisePhone(phone);

  // Parse school name and city dynamically
  let schoolName = (rawSchoolName || "").trim();
  let city = (rawCity || "").trim();

  if ((!schoolName || !city) && rawSchoolCity) {
    const parts = rawSchoolCity.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      schoolName = schoolName || parts[0] || "";
      city = city || parts.slice(1).join(", ");
    } else if (parts.length === 1) {
      schoolName = schoolName || parts[0] || "";
    }
  }

  // Reject static pre-fills: require actual dynamic school and city
  if (!schoolName || !city) {
    return registrationResponse(
      {
        error: "Please provide both school name and city.",
        issues: {
          ...(!schoolName ? { schoolName: ["Please enter your school name"] } : {}),
          ...(!city ? { city: ["Please enter your city"] } : {}),
        },
      },
      { status: 422 }
    );
  }

  const salutation = formatPrincipalSalutation(name, role);
  let leadId: string;
  let created: boolean;
  try {
    const saved = await registerCallback({ name, role, phone: cleanPhone, email: email || "", schoolName, city },
      resolveRegistrationKey(request.headers.get("idempotency-key"), parsed.data.registrationKey));
    leadId = saved.leadId;
    created = saved.created;
  } catch (error) {
    if (error instanceof ZodError) return registrationResponse({ error: "Invalid registration key." }, { status: 400 });
    if (error instanceof DashboardError && [400, 409].includes(error.status)) {
      return registrationResponse({ error: error.message }, { status: error.status });
    }
    return registrationResponse({ error: "Could not save the callback request. Please retry." }, { status: 503 });
  }

  // 2. Generate the dynamic Principal Outreach Email template
  const principalEmail = emailTemplates.principalOutreach({
    principalName: name,
    schoolName,
    city,
    role,
    replyUrl: `mailto:info@thinkova.ai?subject=${encodeURIComponent(`Pilot Cohort Partnership - ${schoolName}`)}`,
  });

  const team = process.env.MAIL_SENDER || process.env.NEXT_PUBLIC_CONTACT_EMAIL || "info@thinkova.ai";
  const webhook = process.env.SCHOOL_PACK_WEBHOOK_URL;
  const metadata = { leadId, schoolName, role, phone: cleanPhone };
  const tasks: Promise<string>[] = [];
  if (email) {
    tasks.push(deliverCallback(leadId, "principal", created, async () => {
      const result = await defaultDispatcher.sendEmail({
        to: email, subject: principalEmail.subject, html: principalEmail.html, text: principalEmail.text,
        metadata: { ...metadata, recipientType: "school_lead" },
      });
      return result.status === "SENT";
    }));
  }
  if (team.toLowerCase() !== email?.toLowerCase()) {
    const details = [name, role, schoolName, city, cleanPhone, email, leadId].filter(Boolean).join(" · ");
    const escaped = details.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    tasks.push(deliverCallback(leadId, "team", created, async () => {
      const result = await defaultDispatcher.sendEmail({
        to: team, subject: "[New School Lead] " + schoolName + " requested a callback",
        html: "<h3>School callback request</h3><p>" + escaped + "</p>",
        text: "School callback request — " + details, metadata: { ...metadata, recipientType: "admin_alert" },
      });
      return result.status === "SENT";
    }));
  }
  if (webhook) {
    tasks.push(deliverCallback(leadId, "webhook", created, async () => {
      const response = await fetch(webhook, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": leadId,
          ...(process.env.SCHOOL_PACK_WEBHOOK_SECRET ? { Authorization: `Bearer ${process.env.SCHOOL_PACK_WEBHOOK_SECRET}` } : {}),
        },
        body: JSON.stringify({
          type: "school_registry_request",
          leadId,
          name,
          role,
          schoolName,
          city,
          phone: cleanPhone,
          email: email || null,
          salutation,
          submittedAt: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(8_000),
      });
      return response.ok;
    }));
  }
  const results = await Promise.allSettled(tasks);
  const failed = results.some(item => item.status === "rejected" || ["FAILED", "UNKNOWN"].includes(item.value));
  const primary = results[0];
  return registrationResponse({
    ok: true, leadId, salutation, schoolName, role, duplicate: !created,
    emailDispatched: primary?.status === "fulfilled" && primary.value === "SENT",
    ...(failed ? { emailNotice: "Saved your request. A notification could not be confirmed." } : {}),
  });
}
