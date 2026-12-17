"use client";
import { TutorClassesPanel } from "@/components/tutor/TutorClassesPanel";
export default function Calendar() {
  return (
    <main className="mx-auto max-w-6xl space-y-5 p-5 sm:p-10">
      <nav className="flex gap-6 text-sm underline">
        <a href="/admin/schools">Schools</a>
        <a href="/admin/recordings">Published recordings</a>
      </nav>
      <h1 className="text-3xl font-semibold">Class calendar</h1>
      <p>
        Create a meeting with your admin account and enter its participant link below. Open the meeting as
        host, then start the class here to let tutors and students join. Keep this tab open while recording.
      </p>
      <TutorClassesPanel active history={false} />
    </main>
  );
}
