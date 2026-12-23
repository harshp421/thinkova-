"use client";

import { formatEnrollmentAmount } from "@shared/lib/enrollment-pricing";
import {
  monthlyCostOverYear,
  subscriptionGstPercent,
  subscriptionPlans,
  yearlyApproximateMonthlyCost,
  yearlyDiscountPercent,
  yearlySavings,
  type SubscriptionPlan,
} from "@shared/lib/subscription-pricing";
import { useEnrollmentSelection } from "@/lib/enrollment-selection";
import { Container } from "@/components/ui/Container";
import { cn } from "@/lib/utils";

const planKeys: SubscriptionPlan[] = ["monthly", "yearly"];

export function PricingSection() {
  const { plan: selectedPlan, setPlan } = useEnrollmentSelection();

  return (
    <section id="fees" aria-labelledby="fees-title" className="w-full bg-[#F4F3EE] py-24 text-[#0B0C0F]">
      <Container>
        <h2 id="fees-title" className="font-display text-4xl sm:text-5xl">Thinkova subscription pricing</h2>
        <p className="mt-4 max-w-xl text-sm leading-relaxed text-[#5A5F6B]">
          One plan per learner for all eligible courses. Prices include {subscriptionGstPercent}% GST. Renew manually after each paid period.
        </p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {planKeys.map((key) => {
            const plan = subscriptionPlans[key];
            return (
              <button key={key} type="button" aria-pressed={selectedPlan === key} onClick={() => setPlan(key)}
                className={cn("flex flex-col gap-3 rounded-3xl border p-6 text-left sm:p-8",
                  selectedPlan === key ? "border-[#FF6B2C] bg-[#FFF5EF]" : "border-[#E3E1D9] bg-white")}>
                <span className="font-semibold">{plan.label}</span>
                <span className="font-display text-4xl">
                  {formatEnrollmentAmount(plan.amountInPaise / 100)} <span className="text-base">/ {plan.interval}</span>
                </span>
                {key === "monthly" ? (
                  <span className="text-sm">{formatEnrollmentAmount(monthlyCostOverYear / 100)} over 12 months</span>
                ) : (
                  <span className="text-sm">About {formatEnrollmentAmount(yearlyApproximateMonthlyCost / 100)}/month · {yearlyDiscountPercent}% off · save {formatEnrollmentAmount(yearlySavings / 100)}</span>
                )}
              </button>
            );
          })}
        </div>
        <button type="button" onClick={() => document.getElementById("enrol-title")?.scrollIntoView({ behavior: "smooth" })}
          className="mt-6 rounded-xl bg-[#FF6B2C] px-5 py-3 text-sm font-semibold text-[#0B0C0F]">
          Continue to enrolment
        </button>
      </Container>
    </section>
  );
}
