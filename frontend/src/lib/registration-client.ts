import type { SchoolPackInput } from "@shared/lib/validations";

async function readResult(response: Response, refresh?: () => void) {
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true || data.success !== true || data.status !== "success") {
    if (typeof data?.confirmedOrderId === "string") {
      window.location.assign("/confirmation?orderId=" + encodeURIComponent(data.confirmedOrderId));
    }
    if (data?.code === "PRICE_TAMPERING_DETECTED") refresh?.();
    const issue = Object.values(data?.issues ?? {}).flat().find(value => typeof value === "string");
    throw new Error(issue || data?.error || data?.message || "Could not confirm the request. Please retry.");
  }
  return data;
}

export async function submitSchoolRequest(input: SchoolPackInput) {
  const { schoolCity, ...fields } = input;
  const [name, ...city] = (schoolCity ?? "").split(",");
  const payload = {
    ...fields, name: input.name.trim(), role: input.role.trim(), phone: input.phone.trim(),
    email: input.email?.trim() || undefined, schoolName: input.schoolName?.trim() || name?.trim(),
    city: input.city?.trim() || city.map(part => part.trim()).filter(Boolean).join(", "),
  };
  const response = await fetch("/api/school-pack", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }).catch(() => { throw new Error("Check your connection and try again."); });
  const data = await readResult(response);
  if (typeof data.leadId !== "string" || !data.leadId.trim()) throw new Error("Could not confirm your callback request.");
  return typeof data.emailNotice === "string" ? data.emailNotice : "";
}

export async function readCheckout(response: Response, refresh: () => void) {
  const data = await readResult(response, refresh);
  if (data.covered === true && typeof data.studentId === "string" && typeof data.courseId === "string") {
    const learningUrl = "/learning/" + encodeURIComponent(data.studentId) + "?" + new URLSearchParams({ courseId: data.courseId });
    return { learningUrl, paymentSessionId: undefined, environment: undefined, checkoutUrl: undefined };
  }
  if (typeof data.paymentSessionId !== "string" || !data.paymentSessionId.trim()) {
    throw new Error("Cashfree did not return a payment session. Please try again.");
  }
  if (data.environment !== "PRODUCTION" && data.environment !== "SANDBOX")
    throw new Error("Cashfree checkout environment is unavailable.");
  const host = data.environment === "PRODUCTION" ? "payments.cashfree.com" : "payments-test.cashfree.com";
  const checkoutUrl = `https://${host}/order/#${encodeURIComponent(data.paymentSessionId)}`;
  return {
    learningUrl: undefined, paymentSessionId: data.paymentSessionId as string,
    environment: data.environment as "PRODUCTION" | "SANDBOX", checkoutUrl,
  };
}
