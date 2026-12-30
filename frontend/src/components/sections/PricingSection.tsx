"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { formatEnrollmentAmount } from "@shared/lib/enrollment-pricing";
import { monthlyCostOverYear, subscriptionGstPercent, subscriptionPlans, yearlySavings } from "@shared/lib/subscription-pricing";
import { useEnrollmentSelection } from "@/lib/enrollment-selection";
import styles from "./HomeSections.module.css";

const benefits = [
  "AI, IoT and Robotics, in any order",
  "All 80 games and 13 code builds",
  "A tutor session every week",
  "Badges, My work and certificates",
];
const price = (paise: number) => formatEnrollmentAmount(paise / 100);

export function PricingSection() {
  const { previewPlan: plan, setPlan } = useEnrollmentSelection();
  const [shareNotice, setShareNotice] = useState("");

  async function share() {
    const url = window.location.origin + "/#fees";
    const text = "Thinkova courses, prices and benefits";
    try {
      if (navigator.share) await navigator.share({ title: "Thinkova", text, url });
      else {
        await navigator.clipboard.writeText(url);
        setShareNotice("Link copied");
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) setShareNotice(url);
    }
  }

  return (
    <section id="fees" aria-labelledby="fees-title" className={styles.pricing}>
      <div className={styles.wrap}>
        <div className={styles.heading}>
          <h2 id="fees-title">One plan opens every course</h2>
          <p>{subscriptionGstPercent}% GST is included in both prices.</p>
        </div>
        <div className={styles.columns}>
          <div className={styles.offer}>
            <div className={styles.amount}>
              <strong>{price(subscriptionPlans[plan].amountInPaise)}</strong>
              {plan === "yearly" ? "for a full year" : "for one month"}
            </div>
            <div className={styles.options}>
              {(["yearly", "monthly"] as const).map(key => (
                <button type="button" key={key} aria-pressed={plan === key} onClick={() => setPlan(key)}>
                  <b>{subscriptionPlans[key].label}
                    {key === "yearly" && <span>Save {price(yearlySavings)}</span>}
                  </b>
                  <strong>{price(subscriptionPlans[key].amountInPaise)}</strong>
                  One payment for {key === "yearly" ? "12 months" : "1 month"}
                </button>
              ))}
            </div>
            <ul>{benefits.map(item => <li key={item}><Check size={18} strokeWidth={3} aria-hidden />{item}</li>)}</ul>
            <Link className={styles.cta} href={`/enrol?enrolPlan=${plan}`}>
              Start the {plan} plan <ArrowRight size={19} />
            </Link>
          </div>
          <div className={styles.comparison}>
            <dl>
              <div><dt>12 monthly payments</dt><dd>{price(monthlyCostOverYear)}</dd></div>
              <div><dt>1 yearly payment</dt><dd>{price(subscriptionPlans.yearly.amountInPaise)}</dd></div>
              <div><dt>You save with yearly</dt><dd>{price(yearlySavings)}</dd></div>
            </dl>
            <p>The plan doesn’t renew by itself.<br />You choose when to pay again.</p>
            <div>
              <h3>Not the one who pays?</h3>
              <p>Send this page to a parent, with the price and what you get.</p>
              <button type="button" className={styles.cta} onClick={share}>Send to a parent <ArrowRight size={19} /></button>
              <span role="status">{shareNotice}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
