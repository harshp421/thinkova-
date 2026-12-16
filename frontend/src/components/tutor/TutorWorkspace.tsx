"use client";

import type { ReactNode } from "react";
import { Calendar, ClipboardList, Cloud, FileVideo, GraduationCap, LogOut, MessageSquare, School, User, Users } from "lucide-react";
import { Logo } from "@/components/ui/Logo";

const sections = [
  { id: "live-classes", label: "Class sessions", icon: Calendar },
  { id: "recordings", label: "Recording events", icon: FileVideo },
  { id: "curriculum-videos", label: "Cloud uploads", icon: Cloud },
  { id: "roster", label: "Roster & attendance", icon: Users },
  { id: "assessments", label: "Assessments", icon: ClipboardList },
  { id: "doubts", label: "Student doubts", icon: MessageSquare },
  { id: "portfolios", label: "Student portfolios", icon: GraduationCap },
  { id: "schedule", label: "Lab schedule", icon: School },
  { id: "profile", label: "My profile", icon: User },
] as const;
export type TutorSection = typeof sections[number]["id"];

export function TutorWorkspace({ section, select, name, initials, signOut, children }: {
  section: TutorSection; select: (id: TutorSection) => void; name: string; initials: string; signOut: () => void; children: ReactNode;
}) {
  return <div className="min-h-screen bg-[#f4f5ef] text-[#192e26]">
    <header className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-3 px-4 py-4 lg:px-8">
        <div className="flex items-center gap-4"><Logo href="/tutor" /><span className="hidden border-l border-stone-300 pl-4 text-sm font-semibold sm:block">Tutor dashboard</span></div>
        <div className="flex items-center gap-3">
          <button onClick={() => select("profile")} aria-label="Open tutor profile" className="flex items-center gap-2 text-sm font-semibold">
            <span className="grid size-9 place-items-center rounded-full bg-[#e2ece3]">{initials}</span><span className="hidden sm:inline">{name}</span>
          </button>
          <button aria-label="Sign out" onClick={signOut} className="rounded-lg border p-2"><LogOut size={16} /></button>
        </div>
      </div>
    </header>
    <div className="mx-auto grid max-w-[1480px] gap-5 px-4 py-5 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-8 lg:px-8">
      <aside className="min-w-0"><nav aria-label="Tutor dashboard" className="flex gap-1 overflow-x-auto rounded-2xl bg-[#19392f] p-2 lg:sticky lg:top-5 lg:flex-col lg:p-3">
        {sections.map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-current={section === id ? "page" : undefined}
          className={`flex shrink-0 items-center gap-3 whitespace-nowrap rounded-lg px-3 py-3 text-left text-sm font-medium ${section === id ? "bg-[#e4efdf] text-[#19392f]" : "text-white hover:bg-white/10"}`} onClick={() => select(id)}>
          <Icon size={17} aria-hidden="true" />{label}
        </button>)}
      </nav></aside>
      <main id="main" className="min-w-0 space-y-5 pb-8">
        <h1 className="text-3xl font-bold tracking-tight">{sections.find(item => item.id === section)?.label}</h1>
        {children}
      </main>
    </div>
  </div>;
}
