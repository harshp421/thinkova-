import { formatEnrollmentAmount } from "./enrollment-pricing";

export const subscriptionPlans = {
  monthly: { label: "Monthly", amountInPaise: 34_900, interval: "month" },
  yearly: { label: "Yearly", amountInPaise: 299_900, interval: "year" },
} as const;

export type SubscriptionPlan = keyof typeof subscriptionPlans;

export function isSubscriptionPlan(value: unknown): value is SubscriptionPlan {
  return value === "monthly" || value === "yearly";
}

export const subscriptionGstPercent = 18;
export const monthlyCostOverYear = 12 * subscriptionPlans.monthly.amountInPaise;
export const yearlySavings = monthlyCostOverYear - subscriptionPlans.yearly.amountInPaise;
export const yearlyDiscountPercent = Math.round(100 * yearlySavings / monthlyCostOverYear);
export const yearlyApproximateMonthlyCost = Math.round(subscriptionPlans.yearly.amountInPaise / 1_200) * 100;

export const subscriptionPriceLabels = {
  monthly: `${formatEnrollmentAmount(subscriptionPlans.monthly.amountInPaise / 100)}/month`,
  yearly: `${formatEnrollmentAmount(subscriptionPlans.yearly.amountInPaise / 100)}/year`,
} as const;
export const subscriptionPriceSummary = `${subscriptionPriceLabels.monthly} or ${subscriptionPriceLabels.yearly}`;
export const subscriptionGstLabel = `Includes ${subscriptionGstPercent}% GST`;

export function subscriptionPeriodEnd(start: Date, plan: SubscriptionPlan) {
  const end = new Date(start);
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + (plan === "monthly" ? 1 : 12));
  const lastDay = new Date(end);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  end.setUTCDate(Math.min(day, lastDay.getUTCDate()));
  return end;
}
