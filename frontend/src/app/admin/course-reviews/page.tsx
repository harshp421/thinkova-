"use client";
import { useState, useEffect } from "react";
import { Preview } from "@/components/tutor/CourseEditor";
import type { Draft } from "@shared/lib/course-builder";
import s from "@/components/tutor/CourseBuilder.module.css";
export default function Reviews() {
  const [rows, set] = useState<(Draft & { tutorId: string })[]>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  useEffect(() => {
    fetch("/api/admin/course-reviews", { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(set)
      .catch(() => fail("Unable to load reviews. Sign in as an administrator."));
  }, []);
  return (
    <main className={s.root + " mx-auto max-w-5xl p-8"}>
      <a href="/admin/schools">Administration</a>
      <h1>Course reviews</h1>
      <p role="status">
        {error ||
          (!rows
            ? "Loading…"
            : rows.length
              ? "Review the course and both payment options before publishing."
              : "No courses awaiting review.")}
      </p>
      {rows?.map((r) => (
        <section key={r.id}>
          <small>
            Tutor {r.tutorId} · {r.data.trackId}
          </small>
          <Preview row={r} />
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const note = new FormData(e.currentTarget).get("note");
              const status = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement).value;
              wait(true);
              fail("");
              try {
                const res = await fetch("/api/admin/requests", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ id: r.requestId, status, decisionNote: note }),
                });
                if (!res.ok) throw Error((await res.json()).error);
                set(rows.filter((x) => x.id !== r.id));
              } catch (e) {
                fail(e instanceof Error ? e.message : "Review failed");
              } finally {
                wait(false);
              }
            }}
          >
            <label>
              Decision note
              <textarea required name="note" maxLength={1500} />
            </label>
            <footer>
              <button value="REJECTED" disabled={busy}>
                Request changes
              </button>
              <button value="APPROVED" disabled={busy} className={s.primary}>
                Approve and publish
              </button>
            </footer>
          </form>
        </section>
      ))}
    </main>
  );
}
