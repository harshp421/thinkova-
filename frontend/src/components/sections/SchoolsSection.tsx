"use client";

import { useState } from "react";
import { ArrowRight, ChevronDown, ClipboardList, MessageSquare } from "lucide-react";
import { submitSchoolRequest } from "@/lib/registration-client";
import styles from "./HomeSections.module.css";

export function SchoolsSection() {
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState("");
  const [error, setError] = useState("");

  async function handleSchoolSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    setError("");
    setSubmitting(true);
    try {
      const notice = await submitSchoolRequest({
        schoolCity: field("schoolCity"), name: field("name"), phone: field("phone"),
        // The existing lead API includes the contact description in team notifications.
        role: "School contact (" + field("grades") + ")",
      });
      setSuccess(notice || "Thank you. Our school partnerships team will call you within one working day.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Please retry your request.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section id="schools" aria-labelledby="schools-title" className={styles.schools}>
      <div className={styles.wrap}>
        <div>
          <h2 id="schools-title">Bring Thinkova<br />to your school</h2>
          <p>Tell us which grades you have in mind. We’ll call you to talk about how it could fit your timetable.</p>
          <a href="https://wa.me/919606626152"><MessageSquare />WhatsApp +91 96066 26152</a>
          <a href="mailto:info@thinkova.ai"><ClipboardList />info@thinkova.ai</a>
        </div>
        <form onSubmit={handleSchoolSubmit}>
          <h3>Ask for a call</h3>
          {success ? <p role="status">{success}</p> : <>
            <label>School and city
              <input name="schoolCity" required maxLength={120} pattern=".*\S.*,.*\S.*" title="Enter school name, followed by a comma and city" placeholder="School name, city" />
            </label>
            <div className={styles.contact}>
              <label>Your name<input name="name" autoComplete="name" required minLength={2} maxLength={80} /></label>
              <label>Phone number<input name="phone" type="tel" autoComplete="tel" required /></label>
            </div>
            <label>Grades
              <select required name="grades" defaultValue="">
                <option value="" disabled>Choose</option>
                <option>Grades 5–8</option>
                <option>Grades 9–11</option>
                <option>Grades 5–11</option>
                <option>Other grades</option>
              </select>
              <ChevronDown size={20} aria-hidden />
            </label>
            {error && <p role="alert" className="text-red-700">{error}</p>}
            <button className={styles.cta} disabled={submitting}>
              {submitting ? "Submitting…" : "Ask for a call"} <ArrowRight size={19} />
            </button>
          </>}
        </form>
      </div>
    </section>
  );
}
