"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Banknote,
  ChevronDown,
  PlayCircle,
  Search,
  Video,
} from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import {
  SUPPORT_FAQS,
  SUPPORT_TOPIC_CARDS,
  type StudentSupportTopic,
} from "@shared/lib/support";

type SupportCounts = { open: number; awaitingReply: number; resolved: number };

const TOPIC_ICONS: Record<Exclude<StudentSupportTopic, "general">, React.ComponentType<{ className?: string }>> = {
  "live-class": Video,
  materials: PlayCircle,
  billing: Banknote,
};

export default function HelpSupportPage() {
  const router = useRouter();
  const { user, activeStudent, isLoading: authLoading, sessionError, retrySession } = useAuth();
  const [search, setSearch] = useState("");
  const [counts, setCounts] = useState<SupportCounts>({ open: 0, awaitingReply: 0, resolved: 0 });
  const [openFaqId, setOpenFaqId] = useState<string | null>(SUPPORT_FAQS[0]?.id ?? null);

  useEffect(() => {
    if (!authLoading && !user && !sessionError) {
      router.replace("/login?redirect=/help");
    }
  }, [authLoading, user, router, sessionError]);

  useEffect(() => {
    if (!activeStudent?.id) return;
    const controller = new AbortController();
    fetch(`/api/learning/support?studentId=${encodeURIComponent(activeStudent.id)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data?.counts) return;
        setCounts({
          open: Number(data.counts.open || 0),
          awaitingReply: Number(data.counts.awaitingReply || 0),
          resolved: Number(data.counts.resolved || 0),
        });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [activeStudent?.id]);

  if (sessionError && !user) {
    return (
      <main className="grid min-h-screen place-content-center gap-4 text-center" role="alert">
        <p>Your learning session could not be checked.</p>
        <button className="underline" type="button" onClick={() => void retrySession()}>
          Try again
        </button>
      </main>
    );
  }

  if (authLoading && !user) {
    return (
      <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F9F8F5]">
        <LoadingSessionOverlay
          isOpen={true}
          message="Loading Help & Support..."
          subMessage="Preparing guides and your messages to admin."
        />
      </div>
    );
  }

  if (!user) return null;

  const q = search.trim().toLowerCase();
  const filteredTopics = q
    ? SUPPORT_TOPIC_CARDS.filter((t) => `${t.title} ${t.description}`.toLowerCase().includes(q))
    : SUPPORT_TOPIC_CARDS;
  const filteredFaqs = q
    ? SUPPORT_FAQS.filter((f) => `${f.question} ${f.answer}`.toLowerCase().includes(q))
    : SUPPORT_FAQS;

  return (
    <div className="flex min-h-screen w-full bg-[#F9F8F5] text-[#0B0C0F] selection:bg-[#FF6026] selection:text-white">
      <AppSidebar activeItem="help" />

      <main className="flex-1 min-w-0 px-5 pt-20 pb-8 sm:px-8 sm:pt-20 lg:px-12 lg:py-10">
        <div className="mx-auto max-w-[1080px] space-y-6">
          {/* Header */}
          <header className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-xs font-medium text-[#6B7280]">
                Student Portal / <span className="font-semibold text-[#0B0C0F]">Help &amp; Support</span>
              </p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight text-[#0B0C0F]">
                Help &amp; Support
              </h1>
              <p className="mt-1 text-sm text-[#6B7280]">
                Find quick answers, check your live class setup, or message the operations team directly.
              </p>
            </div>

            <label className="flex h-11 w-full items-center gap-2.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-sm text-[#6B7280] shadow-sm transition focus-within:border-[#FF6026] focus-within:ring-2 focus-within:ring-[#FF6026]/20 md:w-[300px]">
              <Search className="size-4 shrink-0 text-[#6B7280]" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search help topics or FAQs"
                aria-label="Search help topics or FAQs"
                className="w-full min-w-0 bg-transparent text-[#0B0C0F] placeholder:text-[#8E939E] focus:outline-none"
              />
            </label>
          </header>

          {/* Messages to admin hero card */}
          <section className="rounded-2xl border border-[#ECE8E1] bg-white p-6 shadow-[0_8px_24px_rgba(22,24,27,0.04)]">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg font-semibold text-[#0B0C0F]">Messages to admin</h2>
              {counts.awaitingReply > 0 && (
                <span className="inline-flex items-center rounded-full bg-[#FFE6D9] px-2.5 py-0.5 text-xs font-semibold text-[#C2410C]">
                  {counts.awaitingReply} awaiting your reply
                </span>
              )}
            </div>
            <p className="mt-1.5 text-sm text-[#595F6F]">
              Need help with course access, class timings, recordings, or payments? Chat directly with our admin team.
            </p>
            <p className="mt-1 text-xs font-medium text-[#6B7280]">
              {counts.open === 1 ? "1 open thread" : `${counts.open} open threads`} · Typical reply within 2 hours
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Link
                href={counts.open > 0 || counts.resolved > 0 ? "/help/messages" : "/help/messages?new=1"}
                className="inline-flex items-center gap-2 rounded-full bg-[#FF6026] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#EE5218]"
              >
                <span>Message admin</span>
                <ArrowRight className="size-4" />
              </Link>
              {counts.open > 0 && (
                <Link
                  href="/help/messages?new=1"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-white px-4 py-2.5 text-sm font-medium text-[#0B0C0F] transition hover:border-[#FF6026] hover:text-[#C2410C]"
                >
                  Start new thread
                </Link>
              )}
            </div>
          </section>

          {/* 3 Topic Cards */}
          {filteredTopics.length > 0 && (
            <section className="grid grid-cols-1 gap-4 md:grid-cols-3" aria-label="Help topics">
              {filteredTopics.map((topic) => {
                const Icon = TOPIC_ICONS[topic.id];
                return (
                  <Link
                    key={topic.id}
                    href={`/help/messages?new=1&topic=${encodeURIComponent(topic.id)}`}
                    className="group flex flex-col rounded-2xl border border-[#ECE8E1] bg-white p-5 shadow-[0_6px_18px_rgba(22,24,27,0.03)] transition hover:border-[#FF6026]/50 hover:shadow-[0_10px_24px_rgba(255,96,38,0.08)]"
                  >
                    <span className="inline-flex size-10 items-center justify-center rounded-xl bg-[#FFE9DE] text-[#FF6026]">
                      <Icon className="size-5" />
                    </span>
                    <h3 className="mt-4 text-[15px] font-semibold text-[#0B0C0F] group-hover:text-[#C2410C]">
                      {topic.title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#6B7280]">
                      {topic.description}
                    </p>
                  </Link>
                );
              })}
            </section>
          )}

          {/* Frequently asked questions */}
          <section className="rounded-2xl border border-[#ECE8E1] bg-white p-6 shadow-[0_8px_24px_rgba(22,24,27,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#EFECE6]">
              <h2 className="text-base font-semibold text-[#0B0C0F]">Frequently asked questions</h2>
              <Link
                href="/help/messages?new=1"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF6026] hover:underline"
              >
                <span>Ask admin instead</span>
                <ArrowRight className="size-3.5" />
              </Link>
            </div>

            {filteredFaqs.length === 0 ? (
              <div className="py-8 text-center">
                <p className="text-sm text-[#6B7280]">No FAQs match &ldquo;{search}&rdquo;.</p>
                <Link
                  href="/help/messages?new=1"
                  className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-[#FF6026] hover:underline"
                >
                  Message admin about this <ArrowRight className="size-4" />
                </Link>
              </div>
            ) : (
              <div className="divide-y divide-[#EFECE6]">
                {filteredFaqs.map((faq) => {
                  const isOpen = q ? true : openFaqId === faq.id;
                  return (
                    <div key={faq.id} className="py-4">
                      <button
                        type="button"
                        onClick={() => setOpenFaqId(isOpen && !q ? null : faq.id)}
                        aria-expanded={isOpen}
                        className="flex w-full items-center justify-between gap-4 text-left"
                      >
                        <span className="text-sm font-semibold text-[#0B0C0F]">{faq.question}</span>
                        <ChevronDown
                          className={cn(
                            "size-4 shrink-0 text-[#6B7280] transition-transform duration-200",
                            isOpen && "rotate-180 text-[#FF6026]"
                          )}
                        />
                      </button>
                      {isOpen && (
                        <p className="mt-2 pr-8 text-xs leading-relaxed text-[#6B7280]">
                          {faq.answer}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
