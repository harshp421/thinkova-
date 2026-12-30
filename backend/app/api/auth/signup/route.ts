import { authFailure } from "@backend/lib/auth-failure";
import { after, NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { createSessionToken, setSessionCookie } from "@backend/lib/auth-session";
import { hashPassword } from "@backend/auth/crypto";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid signup request." }, { status: 400 });
    }
    // Older parent clients omitted role. Never infer staff privileges from a redirect.
    const requested = body.role === undefined ? "student" : String(body.role).trim().toLowerCase();
    if (["admin", "super_admin", "school_admin"].includes(requested)) {
      return NextResponse.json({ error: "Administrator accounts are provisioned internally." }, { status: 403 });
    }
    if (!["student", "parent", "tutor"].includes(requested)) {
      return NextResponse.json({ error: "Invalid account type." }, { status: 400 });
    }
    if (requested === "tutor") return NextResponse.json({ error: "Use your management invitation to activate a tutor account." }, { status: 403 });
    const fullName = String(body.fullName || "").trim();
    const email = String(body.email || "").toLowerCase().trim();
    const phone = String(body.phone || "").trim();
    const password = String(body.password || "").trim();
    const whatsappUpdates = Boolean(body.whatsappUpdates ?? true);
    const studentName = typeof body.studentName === "string" ? body.studentName.trim() : "";
    const courseName = typeof body.courseName === "string" ? body.courseName.trim() : "";

    if (!fullName || fullName.length < 2) {
      return NextResponse.json({ error: "Please enter your full name." }, { status: 400 });
    }

    if (!email || !email.includes("@")) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }

    if (!phone || phone.replace(/\D/g, "").length < 10) {
      return NextResponse.json({ error: "Please enter a valid 10-digit mobile number." }, { status: 400 });
    }

    if (password && password.length < 6) {
      return NextResponse.json({ error: "Password must be at least 6 characters." }, { status: 400 });
    }

    // A failed lookup must never be treated as an available email or phone.
    try {
      if (await dbManager.commerce.getUserByEmail(email)) {
        return NextResponse.json(
          { error: "An account with this email already exists. Please log in instead." }, { status: 409 }
        );
      }
      if (await dbManager.commerce.getUserByPhone(phone)) {
        return NextResponse.json(
          { error: "An account with this mobile number already exists. Please log in instead or use another number." },
          { status: 409 }
        );
      }
    } catch {
      return NextResponse.json({ error: "Account lookup unavailable. Please retry." }, { status: 503 });
    }
    const userId = `usr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const username = (fullName.split(" ")[0] || "parent").toLowerCase() + Math.floor(Math.random() * 899 + 100);
    const passwordHash = password ? await hashPassword(password) : undefined;
    const user = {
      id: userId,
      fullName,
      username,
      email,
      phone,
      role: "PARENT" as const,
      isPhoneVerified: true,
      isEmailVerified: true,
      consentTimestamp: new Date(),
      createdAt: new Date(),
      passwordHash,
    };

    // Save to dynamic database layer
    await dbManager.commerce.upsertUser(user);

    // Dispatch after the HTTP response via the server lifecycle.
    const welcome = async () => {
      const baseUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.thinkova.ai").replace(/\/$/, "");
      const hasStudentProfile = studentName.length >= 2;
      const escapeHtml = (value: string) =>
        value.replace(/[&<>"']/g, (ch: string) => {
          switch (ch) {
            case "&": return "&amp;";
            case "<": return "&lt;";
            case ">": return "&gt;";
            case '"': return "&quot;";
            case "'": return "&#39;";
            default: return ch;
          }
        });
      const safeFullName = escapeHtml(fullName);
      const safeStudent = escapeHtml(studentName);
      const safeCourse = escapeHtml(courseName);
      const nextUrl = hasStudentProfile ? `${baseUrl}/who-is-learning` : `${baseUrl}/tell-us-child`;
      const emailSubject = hasStudentProfile
        ? `Welcome to ThinkOva, ${studentName}! Your account is ready`
        : `Welcome to ThinkOva, ${fullName}! Set up your child's profile`;
      const emailText = hasStudentProfile
        ? `Hello ${fullName},\n\nWelcome to ThinkOva! Your parent account for ${studentName}${courseName ? ` (${courseName})` : ""} has been created successfully.\n\nVisit your learner hub or complete your enrolment at: ${nextUrl}\n\nWarm regards,\nThe ThinkOva Team`
        : `Hello ${fullName},\n\nThank you for creating your parent account at ThinkOva. The next step is to tell us about your child so we can tailor their learning track.\n\nVisit: ${nextUrl}\n\nWarm regards,\nThe ThinkOva Team`;
      const emailBodyHtml = hasStudentProfile
        ? `Your parent account for <strong>${safeStudent}</strong>${safeCourse ? ` (${safeCourse})` : ""} has been created successfully. You can complete your enrolment or open your learner hub anytime below.`
        : `Your parent account has been created successfully. Now, let's set up your child's learning profile to customize course tracks and tutor support.`;
      const emailCtaLabel = hasStudentProfile ? "Open learner hub &rarr;" : "Tell us about your child &rarr;";
      const waText = hasStudentProfile
        ? `Hi ${fullName}, welcome to ThinkOva! Your account for ${studentName}${courseName ? ` (${courseName})` : ""} is ready. We'll send weekly milestone reports and batch timings here. Open your learner hub at ${nextUrl}`
        : `Hi ${fullName}, welcome to ThinkOva! We'll send your child's weekly milestone reports and batch timings here. Add your child's details at ${nextUrl} to begin.`;

      const deliveries: Promise<unknown>[] = [notificationDispatcher.sendEmail({
        to: email,
        subject: emailSubject,
        text: emailText,
        html: `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #0B0C0F; background: #F4F3EE; border-radius: 16px;">
            <div style="background: #0B0C0F; padding: 20px 24px; border-radius: 12px; margin-bottom: 24px; text-align: left;">
              <span style="font-size: 22px; font-weight: bold; color: #FFFFFF; letter-spacing: -0.5px;">Think<span style="color: #FF6B2C;">Ova</span></span>
            </div>
            <h1 style="font-size: 24px; font-weight: bold; margin-bottom: 16px; color: #0B0C0F;">Welcome to ThinkOva, ${safeFullName}!</h1>
            <p style="font-size: 15px; line-height: 24px; color: #5A5F6B; margin-bottom: 20px;">
              ${emailBodyHtml}
            </p>
            <div style="margin: 28px 0;">
              <a href="${nextUrl}" style="background: #FF6B2C; color: #ffffff; padding: 12px 28px; border-radius: 9999px; text-decoration: none; font-weight: 600; font-size: 14px; display: inline-block;">
                ${emailCtaLabel}
              </a>
            </div>
            <p style="font-size: 12px; color: #8F94A0; margin-top: 32px; border-top: 1px solid #E3E1D9; padding-top: 16px;">
              ThinkOva Education · Practical STEM, AI & Robotics for Grades 5–11.
            </p>
          </div>
        `,
        metadata: { userId, event: "PARENT_SIGNUP" },
      })];

      if (whatsappUpdates) {
        deliveries.push(notificationDispatcher.sendWhatsApp({
          to: phone,
          templateName: "welcome_parent_orientation",
          fallbackText: waText,
          metadata: { userId, event: "PARENT_SIGNUP" },
        }));
      }
      const results = await Promise.allSettled(deliveries);
      if (results.some(result => result.status === "rejected")) console.warn("[Auth Signup] Welcome delivery failed", userId);
    };

    // Issue session token
    const token = await createSessionToken({
      userId: user.id,
      email: user.email,
      username: user.username,
      fullName: user.fullName,
      phone: user.phone,
      role: user.role,
    });

    // Strip sensitive fields before returning
    const { passwordHash: _ph, ...safeUser } = user;

    const response = NextResponse.json({
      success: true,
      user: safeUser,
      redirectTo: "/tell-us-child",
    });

    setSessionCookie(response, token);
    after(welcome);
    return response;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    if (message.includes("E11000") || message.includes("duplicate key")) {
      return NextResponse.json(
        { error: "An account with this email or mobile number already exists. Please log in instead." },
        { status: 409 }
      );
    }
    return authFailure(err);
  }
}
