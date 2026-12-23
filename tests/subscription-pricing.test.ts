import { describe, expect, it } from "vitest";
import {
  isSubscriptionPlan,
  monthlyCostOverYear,
  subscriptionGstPercent,
  subscriptionPlans,
  subscriptionPriceLabels,
  subscriptionPriceSummary,
  subscriptionGstLabel,
  yearlyApproximateMonthlyCost,
  yearlyDiscountPercent,
  yearlySavings,
} from "@shared/lib/subscription-pricing";

describe("Thinkova subscription pricing", () => {
  it("uses the documented GST-inclusive amounts in paise", () => {
    expect(subscriptionPlans.monthly).toMatchObject({ amountInPaise: 34_900, interval: "month" });
    expect(subscriptionPlans.yearly).toMatchObject({ amountInPaise: 299_900, interval: "year" });
    expect(subscriptionGstPercent).toBe(18);
  });

  it("derives the advertised yearly comparison from the actual charges", () => {
    expect(monthlyCostOverYear).toBe(418_800);
    expect(yearlySavings).toBe(118_900);
    expect(yearlyDiscountPercent).toBe(28);
    expect(yearlyApproximateMonthlyCost).toBe(25_000);
  });

  it("formats the same GST-inclusive plan labels for catalog and marketing surfaces", () => {
    expect(subscriptionPriceLabels).toEqual({ monthly: "₹349/month", yearly: "₹2,999/year" });
    expect(subscriptionPriceSummary).toBe("₹349/month or ₹2,999/year");
    expect(subscriptionGstLabel).toBe("Includes 18% GST");
  });

  it("recognizes only the two supported subscription plan identifiers", () => {
    expect(isSubscriptionPlan("monthly")).toBe(true);
    expect(isSubscriptionPlan("yearly")).toBe(true);
    for (const value of ["full", "installments", "MONTHLY", null, 349]) {
      expect(isSubscriptionPlan(value)).toBe(false);
    }
  });
});
