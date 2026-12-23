import { describe, expect, it } from "vitest";
import { checkoutParentSignIn, portalDestination } from "../frontend/src/lib/auth-redirect";
import { readCheckout } from "../frontend/src/lib/registration-client";

describe("parent checkout navigation", () => {
  it("preserves the learner, course and renewal options through parent sign-in", () => {
    const checkout = "/checkout?courseId=robotics-starter&studentId=child&enrolPlan=yearly";
    const signIn = new URL(checkoutParentSignIn(checkout), "https://example.test");
    expect(signIn.pathname).toBe("/login-student");
    expect(signIn.searchParams.get("redirect")).toBe(checkout);
    expect(portalDestination("/who-is-learning", signIn.searchParams.get("redirect"))).toBe(checkout);
  });

  it("uses the hosted Cashfree payment URL for the selected environment", async () => {
    const result = await readCheckout(Response.json({
      ok: true, success: true, status: "success", paymentSessionId: "fixture-session",
      environment: "SANDBOX", checkoutUrl: "/admin",
    }), () => {});
    expect(result.checkoutUrl).toBe("https://payments-test.cashfree.com/order/#fixture-session");
  });

  it("opens the matching learner course for an included enrolment", async () => {
    const result = await readCheckout(Response.json({
      ok: true, success: true, status: "success", covered: true, studentId: "learner", courseId: "ai-study-helper",
    }), () => {});
    expect(result).toMatchObject({ learningUrl: "/learning/learner?courseId=ai-study-helper", paymentSessionId: undefined });
  });
});
