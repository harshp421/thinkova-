import Link from "next/link";
import { Logo } from "@/components/ui/Logo";
import { siteConfig } from "@/data/site";
import styles from "./HomeClosing.module.css";

export function HomeFooter({ faqId = "faq" }: { faqId?: string }) {
  return (
    <footer className={styles.footer}>
      <div className={styles.wrap}>
        <div className={styles.columns}>
          <div>
            <Logo imageClassName="h-8 sm:h-8" />
            <p>A play-and-learn platform for Grades 5 to 11.</p>
          </div>
          <nav aria-label="Explore">
            <h3>Explore</h3>
            <Link href="/explore?track=games">Games</Link>
            <Link href="/explore">Courses</Link>
            <a href="#fees">Price</a>
            <a href={`#${faqId}`}>Questions</a>
          </nav>
          <nav aria-label="For grown-ups">
            <h3>For grown-ups</h3>
            <a href="#parents">Parents</a>
            <a href="#schools">Schools</a>
          </nav>
          <div>
            <h3>Contact</h3>
            <a href={siteConfig.whatsappUrl} target="_blank" rel="noopener noreferrer">WhatsApp {siteConfig.whatsappLabel}</a>
            <a href={siteConfig.emailUrl}>{siteConfig.emailLabel}</a>
            <span>Pune, India</span>
          </div>
        </div>
        <div className={styles.bottom}>
          <span>© 2026 Thinkova</span>
          <span>This is a design prototype. Forms and payments don’t send anything.</span>
        </div>
      </div>
    </footer>
  );
}
