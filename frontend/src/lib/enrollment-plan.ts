export type EnrollmentPlan = "full" | "installments";

export function readEnrollmentPlan(params: Pick<URLSearchParams, "get">): EnrollmentPlan | null {
  const value = params.get("enrolPlan") ?? params.get("plan");
  if (value === "parts" || value === "installments") return "installments";
  return value === "full" ? "full" : null;
}

export function enrollmentLink(courseId: string, enrolPlan: EnrollmentPlan, anchor: string) {
  return window.location.pathname + "?" + new URLSearchParams({ courseId, enrolPlan }) + "#" + anchor;
}
