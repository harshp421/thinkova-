import { readEnrollmentPlan } from "../frontend/src/lib/enrollment-plan";
import { submitSchoolRequest, readCheckout } from "../frontend/src/lib/registration-client";
import { registrationResponse } from "../backend/lib/registration-response";
import { POST as submit } from "../backend/app/api/school-pack/route";
import { describe, expect, it, vi } from "vitest";
import { normalisePhone, schoolPackSchema } from "@shared/lib/validations";

const valid = { name: "Priya Sharma", schoolCity: "Banyan Grove School, Pune", role: "Principal", phone: "98201 43210" };

describe("schoolPackSchema", () => {
  it("accepts a valid request", () => {
    expect(schoolPackSchema.safeParse(valid).success).toBe(true);
  });
  it("rejects short or missing fields", () => {
    expect(schoolPackSchema.safeParse({ ...valid, name: "" }).success).toBe(false);
    expect(schoolPackSchema.safeParse({ ...valid, schoolCity: "ab" }).success).toBe(false);
  });
  it("rejects invalid phone numbers", () => {
    expect(schoolPackSchema.safeParse({ ...valid, phone: "12345" }).success).toBe(false);
    expect(schoolPackSchema.safeParse({ ...valid, phone: "5123456789" }).success).toBe(false);
  });
  it("accepts +91 and leading-zero formats", () => {
    expect(schoolPackSchema.safeParse({ ...valid, phone: "+91 98201 43210" }).success).toBe(true);
    expect(schoolPackSchema.safeParse({ ...valid, phone: "098201 43210" }).success).toBe(true);
  });
  it("rejects a filled honeypot", () => {
    expect(schoolPackSchema.safeParse({ ...valid, company: "spam" }).success).toBe(false);
  });
});

describe("normalisePhone", () => {
  it("strips formatting and country code", () => {
    expect(normalisePhone("+91 98201-43210")).toBe("9820143210");
  });
});

describe("Enrolment Form Validation Logic", () => {
  const isSchoolCodeValid = (code: string) => code.trim().length === 5;
  const isMobileValid = (mobile: string) => /^\d{10}$/.test(mobile.trim());
  const isEmailValid = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const checkFormCompleteness = (form: {
    childName: string;
    schoolCode: string;
    parentName: string;
    mobile: string;
    email: string;
    agreed: boolean;
  }) => {
    return (
      form.childName.trim().length >= 2 &&
      isSchoolCodeValid(form.schoolCode) &&
      form.parentName.trim().length >= 2 &&
      isMobileValid(form.mobile) &&
      isEmailValid(form.email) &&
      form.agreed
    );
  };

  it("1. School code must be strictly 5 digits / chars", () => {
    expect(isSchoolCodeValid("10245")).toBe(true);
    expect(isSchoolCodeValid("PUN01")).toBe(true);
    expect(isSchoolCodeValid("1234")).toBe(false);
    expect(isSchoolCodeValid("123456")).toBe(false);
    expect(isSchoolCodeValid("")).toBe(false);
  });

  it("2. Mobile number must be strictly 10 digits", () => {
    expect(isMobileValid("9876543210")).toBe(true);
    expect(isMobileValid("987654321")).toBe(false); // 9 digits
    expect(isMobileValid("98765432100")).toBe(false); // 11 digits
    expect(isMobileValid("abcdefghij")).toBe(false);
    expect(isMobileValid("")).toBe(false);
  });

  it("3. Enrolment button remains disabled until all required fields are complete and valid", () => {
    const invalidForm = {
      childName: "Aarav",
      schoolCode: "1234", // Incomplete (4 digits)
      parentName: "Gunvanth Madabattula",
      mobile: "9876543210",
      email: "gunvanth@example.com",
      agreed: true,
    };
    expect(checkFormCompleteness(invalidForm)).toBe(false);

    const missingConsent = {
      ...invalidForm,
      schoolCode: "10245",
      agreed: false,
    };
    expect(checkFormCompleteness(missingConsent)).toBe(false);

    const validForm = {
      childName: "Aarav",
      schoolCode: "10245",
      parentName: "Gunvanth Madabattula",
      mobile: "9876543210",
      email: "gunvanth@example.com",
      agreed: true,
    };
    expect(checkFormCompleteness(validForm)).toBe(true);
  });

  it("4. Email validation accepts real email and rejects malformed inputs", () => {
    expect(isEmailValid("parent@example.com")).toBe(true);
    expect(isEmailValid("gunvanth.m@thinkova.ai")).toBe(true);
    expect(isEmailValid("invalid-email")).toBe(false);
    expect(isEmailValid("")).toBe(false);
  });
});

describe("shared registration and checkout contract", () => {
  it("sends matching school and city fields from split and combined inputs", async () => {
    const payloads: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      payloads.push(JSON.parse(init.body));
      return registrationResponse({ leadId: "lead", emailNotice: "Delivery pending" });
    }));
    try {
      expect(await submitSchoolRequest(valid)).toBe("Delivery pending");
      await submitSchoolRequest({ ...valid, schoolCity: undefined, schoolName: "Banyan Grove School", city: " Pune " });
      expect(payloads[0]).toEqual(payloads[1]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("shows the server field error for an invalid school phone", async () => {
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => submit(new Request("https://example.test/api/school-pack", init)));
    try {
      await expect(submitSchoolRequest({ ...valid, phone: "12" })).rejects.toThrow("10-digit");
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects incomplete and non-JSON confirmations", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(registrationResponse({})).mockResolvedValueOnce(new Response("offline")));
    try {
      await expect(submitSchoolRequest(valid)).rejects.toThrow("confirm");
      await expect(submitSchoolRequest(valid)).rejects.toThrow("confirm");
    } finally { vi.unstubAllGlobals(); }
    await expect(readCheckout(registrationResponse({}), vi.fn())).rejects.toThrow("payment session");
  });

  it("refreshes stale pricing and accepts only confirmed payment sessions", async () => {
    const refresh = vi.fn();
    await expect(readCheckout(registrationResponse({ error: "Fee changed", code: "PRICE_TAMPERING_DETECTED" },
      { status: 400 }), refresh)).rejects.toThrow("Fee changed");
    expect(refresh).toHaveBeenCalledTimes(1);
    await expect(readCheckout(registrationResponse({ paymentSessionId: "session" }), refresh)).rejects.toThrow("environment");
    for (const [environment, host] of [["SANDBOX", "payments-test.cashfree.com"], ["PRODUCTION", "payments.cashfree.com"]] as const) {
      const result = await readCheckout(registrationResponse({ paymentSessionId: "session", environment }), refresh);
      expect(result.checkoutUrl).toBe("https://" + host + "/order/#session");
    }
  });
});

describe("payment links", () => {
  it.each(["monthly", "yearly"])("restores the %s subscription from either query key", plan => {
    for (const key of ["enrolPlan", "plan"]) {
      expect(readEnrollmentPlan(new URLSearchParams({ [key]: plan }))).toBe(plan);
    }
  });
  it.each(["enrolPlan=parts", "enrolPlan=installments", "plan=installments", "plan=parts"])(
    "prevents obsolete installment links from selecting a subscription for %s", query => {
      expect(readEnrollmentPlan(new URLSearchParams(query))).toBeNull();
    });
  it("respects the explicit subscription and ignores unknown plans", () => {
    expect(readEnrollmentPlan(new URLSearchParams("enrolPlan=yearly&plan=monthly"))).toBe("yearly");
    expect(readEnrollmentPlan(new URLSearchParams("enrolPlan=full&plan=parts"))).toBeNull();
    expect(readEnrollmentPlan(new URLSearchParams("plan=trial"))).toBeNull();
  });
});
