import Link from "next/link";
import { ArrowRight } from "lucide-react";
import styles from "./HomeClosing.module.css";

const tracks = [
  { id: "ai", label: "AI" },
  { id: "electronics", label: "IoT" },
  { id: "robotics", label: "Robotics" },
];

export function FinalCTASection() {
  return (
    <section className={styles.cta} aria-labelledby="start-title">
      <div className={styles.wrap}>
        <div>
          <h2 id="start-title">Your turn.<br />Where will you start?</h2>
          <p>One plan covers all three, so you can switch any time.</p>
        </div>
        <div className={styles.actions}>
          {tracks.map(({ id, label }) => (
            <Link key={id} href={`/explore?track=${id}`}>
              Start with {label} <ArrowRight aria-hidden size={19} />
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
