"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { useAuth } from "@/lib/auth-context";
import { dateLabel, timeLabel } from "@shared/lib/admin-batches";
import { indiaDay } from "@shared/lib/admin-learners";

type CalendarClass = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: "SCHEDULED" | "ONGOING" | "COMPLETED";
};
type Result = { key: string } & ({ classes: CalendarClass[]; truncated: boolean } | { error: string });
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const statusLabel = { SCHEDULED: "Scheduled", ONGOING: "Live now", COMPLETED: "Completed" };

function monthDate(month: string, offset = 0) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date;
}

export default function LearnerCalendarPage() {
  const { user, activeStudent, isLoading, sessionError, retrySession } = useAuth();
  const studentId = user?.role === "PARENT" ? activeStudent?.id : undefined;
  const today = indiaDay();
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [selected, setSelected] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const key = JSON.stringify([studentId, month, attempt]);

  useEffect(() => {
    if (!studentId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ studentId, month });
    void fetch("/api/learning/class-sessions?" + params, {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then(async response => {
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.classes)) throw Error(data.error || "Could not load your calendar.");
      if (!controller.signal.aborted) setResult({ key, classes: data.classes, truncated: data.truncated === true });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ key, error: error.name === "TimeoutError" ? "Calendar took too long to load." : "Could not load your calendar." });
    });
    return () => controller.abort();
  }, [studentId, month, key]);

  const matching = result?.key === key ? result : undefined;
  const calendar = matching && "classes" in matching ? matching : undefined;
  const date = monthDate(month);
  const daysInMonth = new Date(+monthDate(month, 1) - 86_400_000).getUTCDate();
  const leadingDays = (date.getUTCDay() + 6) % 7;
  const heading = date.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const byDay = new Map<string, CalendarClass[]>();
  calendar?.classes.forEach(item => {
    const day = indiaDay(new Date(item.startsAt));
    const items = byDay.get(day) ?? [];
    items.push(item);
    byDay.set(day, items);
  });

  function showMonth(value: string) {
    setMonth(value);
    setSelected("");
  }

  return (
    <div className="flex min-h-screen bg-[#F9F8F5] text-[#0B0C0F]">
      <AppSidebar activeItem="my-learning" />
      <main id="main" className="min-w-0 flex-1 space-y-6 p-4 sm:p-8 lg:p-12">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-semibold">Class Calendar</h1>
            {activeStudent && <p className="mt-1 text-sm text-stone-600">{activeStudent.fullName} · India Standard Time</p>}
          </div>
          {studentId && <Link className="rounded-full border border-stone-300 bg-white px-4 py-2 text-sm font-semibold" href={`/learning/${encodeURIComponent(studentId)}?tab=live`}>Live classes and recordings</Link>}
        </header>
        {sessionError ? (
          <p role="alert">Your session could not be checked. <button className="underline" onClick={() => void retrySession()}>Retry</button></p>
        ) : isLoading ? (
          <p role="status">Loading your learner profile…</p>
        ) : !user ? (
          <Link className="underline" href="/login?redirect=%2Fcalendar">Sign in to see your calendar</Link>
        ) : !studentId ? (
          <Link className="underline" href="/who-is-learning">Choose a learner</Link>
        ) : (
          <>
            <section className="rounded-3xl border border-stone-200 bg-white p-4 sm:p-6" aria-label="Monthly calendar">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold" aria-live="polite">{heading}</h2>
                <div className="flex items-center gap-2">
                  <button type="button" className="rounded-full border p-2" aria-label="Previous month" onClick={() => showMonth(monthDate(month, -1).toISOString().slice(0, 7))}><ChevronLeft size={18} /></button>
                  <button type="button" className="rounded-full border px-3 py-2 text-sm" onClick={() => showMonth(today.slice(0, 7))}>Today</button>
                  <button type="button" className="rounded-full border p-2" aria-label="Next month" onClick={() => showMonth(monthDate(month, 1).toISOString().slice(0, 7))}><ChevronRight size={18} /></button>
                </div>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center sm:gap-2">
                {weekdays.map(day => <span key={day} className="py-1 text-xs font-medium text-stone-600">{day}</span>)}
                {Array.from({ length: leadingDays }, (_, i) => <span key={i} aria-hidden="true" />)}
                {Array.from({ length: daysInMonth }, (_, i) => {
                  const day = month + "-" + String(i + 1).padStart(2, "0");
                  const count = byDay.get(day)?.length ?? 0;
                  return (
                    <button key={day} type="button" aria-pressed={selected === day}
                      aria-current={day === today ? "date" : undefined}
                      aria-label={`${dateLabel(day + "T00:00:00+05:30")}${calendar ? `, ${count} ${count === 1 ? "class" : "classes"}` : ""}`}
                      onClick={() => setSelected(current => current === day ? "" : day)}
                      className={`flex min-h-11 flex-col items-center justify-center rounded-lg border px-0.5 py-1 text-sm sm:min-h-14 ${selected === day ? "border-orange-600 bg-orange-50" : "border-stone-100 hover:bg-stone-50"} ${day === today ? "font-bold text-orange-800" : ""}`}>
                      {i + 1}
                      {count > 0 && <span className="text-[10px] font-medium text-orange-800">{count} <span className="hidden sm:inline">{count === 1 ? "class" : "classes"}</span></span>}
                    </button>
                  );
                })}
              </div>
            </section>
            <section className="rounded-3xl border border-stone-200 bg-white p-4 sm:p-6" aria-busy={!matching}>
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">{selected ? dateLabel(selected + "T00:00:00+05:30") : "Classes this month"}</h2>
                {selected && <button className="text-sm font-semibold text-orange-800 underline" onClick={() => setSelected("")}>Show whole month</button>}
              </div>
              {!matching ? <p role="status">Loading classes…</p> : "error" in matching ? (
                <p role="alert">{matching.error} <button className="font-semibold underline" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>
              ) : (
                <>
                  {matching.truncated && <p className="text-sm text-stone-600">Showing the first 200 sessions this month.</p>}
                  <ClassList classes={selected ? byDay.get(selected) ?? [] : matching.classes} />
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function ClassList({ classes }: { classes: CalendarClass[] }) {
  if (!classes.length) return <p className="text-sm text-stone-600">No classes scheduled for this period.</p>;
  return <ul className="divide-y divide-stone-100">{classes.map(item => (
    <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div>
        <p className="font-semibold">{item.title}</p>
        <p className="text-sm text-stone-600">{dateLabel(item.startsAt)} · {timeLabel(item.startsAt)}–{timeLabel(item.endsAt)} IST</p>
      </div>
      <span className="rounded-full bg-stone-100 px-3 py-1 text-xs font-medium">{statusLabel[item.status]}</span>
    </li>
  ))}</ul>;
}
