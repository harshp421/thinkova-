"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, Plus, RotateCcw } from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import {
  SUPPORT_TOPIC_CARDS,
  SUPPORT_TOPIC_LABELS,
  formatSupportStatusLabel,
  formatSupportTime,
  type SupportTicket,
  type SupportTopic,
} from "@shared/lib/support";

type Tab = "open" | "resolved";

function initial(name: string | undefined): string {
  return (name?.trim()[0] || "U").toUpperCase();
}

function MessagesContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, activeStudent, isLoading: authLoading, sessionError, retrySession } = useAuth();

  const initialTopicParam = searchParams.get("topic") as SupportTopic | null;
  const startNewParam = searchParams.get("new") === "1";

  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [counts, setCounts] = useState({ open: 0, awaitingReply: 0, resolved: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [tab, setTab] = useState<Tab>("open");
  const [selectedId, setSelectedId] = useState<string>("");
  const [composing, setComposing] = useState(startNewParam);

  // New thread form
  const validTopic: SupportTopic =
    initialTopicParam && initialTopicParam in SUPPORT_TOPIC_LABELS ? initialTopicParam : "general";
  const defaultTopicMeta = SUPPORT_TOPIC_CARDS.find((t) => t.id === validTopic);
  const [topic, setTopic] = useState<SupportTopic>(validTopic);
  const [subject, setSubject] = useState(defaultTopicMeta?.defaultSubject || "");
  const [newMessage, setNewMessage] = useState("");

  // Reply form
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authLoading && !user && !sessionError) {
      router.replace("/login?redirect=/help/messages");
    }
  }, [authLoading, user, router, sessionError]);

  const studentId = activeStudent?.id;

  const loadTickets = useCallback(async () => {
    if (!studentId) {
      setTickets([]);
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`/api/learning/support?studentId=${encodeURIComponent(studentId)}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Unable to load messages.");
      const list = (data.tickets ?? []) as SupportTicket[];
      setTickets(list);
      setCounts({
        open: Number(data.counts?.open || 0),
        awaitingReply: Number(data.counts?.awaitingReply || 0),
        resolved: Number(data.counts?.resolved || 0),
      });
      setError("");
    } catch (err) {
      setError((err as Error).message || "Unable to load messages.");
    } finally {
      setLoading(false);
    }
  }, [studentId]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const openTickets = useMemo(
    () => tickets.filter((t) => t.status !== "resolved"),
    [tickets],
  );
  const resolvedTickets = useMemo(
    () => tickets.filter((t) => t.status === "resolved"),
    [tickets],
  );

  const visibleList = tab === "open" ? openTickets : resolvedTickets;

  useEffect(() => {
    if (composing) return;
    if (!visibleList.some((t) => t.id === selectedId)) {
      setSelectedId(visibleList[0]?.id ?? "");
    }
  }, [visibleList, selectedId, composing]);

  const activeTicket = useMemo(
    () => visibleList.find((t) => t.id === selectedId) ?? visibleList[0] ?? null,
    [visibleList, selectedId],
  );

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!studentId || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/learning/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId,
          topic,
          subject: subject.trim(),
          message: newMessage.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not send your message.");
      const created = data.ticket as SupportTicket;
      setNewMessage("");
      setSubject("");
      setComposing(false);
      setTab("open");
      setSelectedId(created.id);
      setNotice("Message sent to admin. We typically reply within 2 hours.");
      await loadTickets();
    } catch (err) {
      setError((err as Error).message || "Could not send your message.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAction(action: "followup" | "resolve" | "reopen") {
    if (!studentId || !activeTicket || busy) return;
    if (action === "followup" && !replyText.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/learning/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          studentId,
          ticketId: activeTicket.id,
          revision: activeTicket.revision ?? 0,
          ...(action === "followup" ? { message: replyText.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not update thread.");
      const updated = data.ticket as SupportTicket;
      setReplyText("");
      if (action === "resolve") {
        setTab("resolved");
        setSelectedId(updated.id);
        setNotice("Thread marked as resolved.");
      } else if (action === "reopen") {
        setTab("open");
        setSelectedId(updated.id);
        setNotice("Thread reopened and sent back to admin.");
      } else {
        setNotice("Reply sent.");
      }
      await loadTickets();
    } catch (err) {
      setError((err as Error).message || "Could not update thread.");
    } finally {
      setBusy(false);
    }
  }

  function startNew() {
    setComposing(true);
    setError("");
    setNotice("");
    setTab("open");
  }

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
          message="Loading messages..."
          subMessage="Fetching your support conversations with admin."
        />
      </div>
    );
  }

  if (!user) return null;

  return (
    <div className="flex min-h-screen w-full bg-[#F9F8F5] text-[#0B0C0F] selection:bg-[#FF6026] selection:text-white">
      <AppSidebar activeItem="help" />

      <main className="flex-1 min-w-0 px-5 py-8 sm:px-8 lg:px-12 lg:py-10">
        <div className="mx-auto max-w-[1040px] space-y-6">
          {/* Header */}
          <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs font-medium text-[#6B7280]">
                <Link href="/help" className="hover:text-[#0B0C0F] hover:underline">
                  Student Portal
                </Link>{" "}
                / <span className="font-semibold text-[#0B0C0F]">Messages to admin</span>
              </p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight text-[#0B0C0F]">
                Messages to admin
              </h1>
              <p className="mt-1 text-sm text-[#6B7280]">
                Send a message to the operations team for any course access, schedule, payment, or technical help.
              </p>
            </div>
            <button
              type="button"
              onClick={startNew}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-[#FF6026] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#EE5218]"
            >
              <Plus className="size-4" />
              <span>New message</span>
            </button>
          </header>

          {/* Tabs */}
          <nav
            className="flex items-center gap-6 border-b border-[#E5E1D8]"
            aria-label="Message status"
          >
            <button
              type="button"
              onClick={() => {
                setTab("open");
                setComposing(false);
              }}
              aria-pressed={tab === "open"}
              className={cn(
                "flex items-center gap-2 border-b-2 pb-3 text-sm font-semibold transition",
                tab === "open"
                  ? "border-[#FF6026] text-[#0B0C0F]"
                  : "border-transparent text-[#6B7280] hover:text-[#0B0C0F]"
              )}
            >
              <span>Raise your issue</span>
              <span
                className={cn(
                  "inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold",
                  tab === "open" ? "bg-[#FFE5D8] text-[#C2410C]" : "bg-[#ECEAE4] text-[#6B7280]"
                )}
              >
                {counts.open}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTab("resolved");
                setComposing(false);
              }}
              aria-pressed={tab === "resolved"}
              className={cn(
                "flex items-center gap-2 border-b-2 pb-3 text-sm font-semibold transition",
                tab === "resolved"
                  ? "border-[#FF6026] text-[#0B0C0F]"
                  : "border-transparent text-[#6B7280] hover:text-[#0B0C0F]"
              )}
            >
              <span>Resolved</span>
              <span
                className={cn(
                  "inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold",
                  tab === "resolved"
                    ? "bg-[#FFE5D8] text-[#C2410C]"
                    : "bg-[#ECEAE4] text-[#6B7280]"
                )}
              >
                {counts.resolved}
              </span>
            </button>
          </nav>

          {error && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              {notice}
            </p>
          )}

          {!studentId ? (
            <section className="rounded-2xl border border-[#ECE8E1] bg-white p-8 text-center">
              <p className="text-sm text-[#6B7280]">
                Select a learner profile first to message the admin team.
              </p>
              <Link
                href="/who-is-learning"
                className="mt-4 inline-flex items-center rounded-full bg-[#FF6026] px-5 py-2 text-sm font-semibold text-white"
              >
                Choose learner
              </Link>
            </section>
          ) : composing ? (
            <section className="rounded-2xl border border-[#ECE8E1] bg-white p-6 shadow-[0_8px_24px_rgba(22,24,27,0.04)]">
              <h2 className="text-lg font-semibold text-[#0B0C0F]">Raise a new issue</h2>
              <p className="mt-1 text-xs text-[#6B7280]">
                Sending as <strong className="text-[#0B0C0F]">{activeStudent.fullName}</strong>
              </p>

              <form onSubmit={handleCreate} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="support-topic" className="block text-xs font-semibold text-[#0B0C0F]">
                    Topic
                  </label>
                  <select
                    id="support-topic"
                    value={topic}
                    onChange={(e) => {
                      const next = e.target.value as SupportTopic;
                      setTopic(next);
                      const meta = SUPPORT_TOPIC_CARDS.find((t) => t.id === next);
                      if (meta && !subject.trim()) setSubject(meta.defaultSubject);
                    }}
                    className="mt-1.5 h-11 w-full rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-sm text-[#0B0C0F] focus:border-[#FF6026] focus:outline-none focus:ring-2 focus:ring-[#FF6026]/20"
                  >
                    {SUPPORT_TOPIC_CARDS.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                    <option value="general">General help</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="support-subject" className="block text-xs font-semibold text-[#0B0C0F]">
                    Subject
                  </label>
                  <input
                    id="support-subject"
                    type="text"
                    required
                    minLength={3}
                    maxLength={140}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="e.g., Unable to access week 4 course materials"
                    className="mt-1.5 h-11 w-full rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-sm text-[#0B0C0F] focus:border-[#FF6026] focus:outline-none focus:ring-2 focus:ring-[#FF6026]/20"
                  />
                </div>

                <div>
                  <label htmlFor="support-message" className="block text-xs font-semibold text-[#0B0C0F]">
                    Describe your issue
                  </label>
                  <textarea
                    id="support-message"
                    required
                    rows={4}
                    maxLength={2000}
                    value={newMessage}
                    onChange={(e) => setNewMessage(e.target.value)}
                    placeholder="Share your batch code, course name, or any details that help us solve this quickly."
                    className="mt-1.5 w-full rounded-xl border border-[#E5E1D8] bg-white p-3.5 text-sm text-[#0B0C0F] focus:border-[#FF6026] focus:outline-none focus:ring-2 focus:ring-[#FF6026]/20"
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setComposing(false)}
                    className="rounded-full border border-[#E5E1D8] bg-white px-5 py-2.5 text-sm font-semibold text-[#0B0C0F] transition hover:border-[#0B0C0F]/30 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy || subject.trim().length < 3 || !newMessage.trim()}
                    className="rounded-full bg-[#FF6026] px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#EE5218] disabled:opacity-50"
                  >
                    {busy ? "Sending..." : "Send message"}
                  </button>
                </div>
              </form>
            </section>
          ) : loading ? (
            <p className="py-10 text-center text-sm text-[#6B7280]" role="status">
              Loading conversations...
            </p>
          ) : visibleList.length === 0 ? (
            <section className="rounded-2xl border border-[#ECE8E1] bg-white p-10 text-center shadow-[0_8px_24px_rgba(22,24,27,0.04)]">
              <p className="text-base font-semibold text-[#0B0C0F]">
                {tab === "open" ? "No open issues right now" : "No resolved threads yet"}
              </p>
              <p className="mt-1 text-sm text-[#6B7280]">
                {tab === "open"
                  ? "Need help with classes, recordings, or billing? Start a message with our admin team."
                  : "Resolved conversations will appear here for your reference."}
              </p>
              {tab === "open" && (
                <button
                  type="button"
                  onClick={startNew}
                  className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#FF6026] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#EE5218]"
                >
                  <Plus className="size-4" />
                  <span>Message admin</span>
                </button>
              )}
            </section>
          ) : (
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
              {/* Left Column: Stacked ticket cards matching Admin */}
              <div className="grid gap-2.5" role="tablist" aria-label="Support conversations">
                {visibleList.map((item) => {
                  const isSelected = activeTicket?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => {
                        setSelectedId(item.id);
                        setReplyText("");
                        setNotice("");
                        setError("");
                      }}
                      className={cn(
                        "grid w-full gap-2 rounded-[14px] border-[1.5px] bg-white p-4 text-left shadow-[0_4px_12px_rgba(22,24,27,0.03)] transition",
                        isSelected
                          ? "border-[#FF6026] shadow-[0_6px_16px_rgba(255,96,38,0.1)]"
                          : "border-[#E7E3DA] hover:border-[#FF6026]/55"
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap",
                            item.status === "resolved"
                              ? "bg-[#DFF5E7] text-[#146B43]"
                              : item.status === "awaiting_user"
                                ? "bg-[#FFE5D8] text-[#C2410C]"
                                : "bg-[#ECEAE4] text-[#4B505D]"
                          )}
                        >
                          {formatSupportStatusLabel(item.status, "student")}
                        </span>
                        <span className="whitespace-nowrap text-[11px] text-[#6B7280]">
                          {formatSupportTime(item.updatedAt)}
                        </span>
                      </div>
                      <div className="line-clamp-2 text-[13.5px] font-semibold leading-snug text-[#0B0C0F]">
                        {item.subject}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#6B7280]">
                        <span className="truncate font-semibold text-[#4B505D]">
                          {SUPPORT_TOPIC_LABELS[item.topic] || "General help"}
                        </span>
                        <span className="whitespace-nowrap">
                          {item.messages.length} {item.messages.length === 1 ? "msg" : "msgs"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Column: Active Conversation Card */}
              {activeTicket && (
                <section className="rounded-2xl border border-[#ECE8E1] bg-white p-6 shadow-[0_8px_24px_rgba(22,24,27,0.04)]">
                  {/* Card Header */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFECE6] pb-4">
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      {activeTicket.status === "resolved" ? (
                        <>
                          <h2 className="text-base font-semibold text-[#0B0C0F]">
                            {activeTicket.subject}
                          </h2>
                          <span className="inline-flex items-center rounded-full bg-[#DFF5E7] px-2.5 py-0.5 text-xs font-semibold text-[#146B43]">
                            Resolved
                          </span>
                        </>
                      ) : (
                        <>
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold",
                              activeTicket.status === "awaiting_user"
                                ? "bg-[#FFE5D8] text-[#C2410C]"
                                : "bg-[#EFECE6] text-[#595F6F]"
                            )}
                          >
                            {formatSupportStatusLabel(activeTicket.status, "student")}
                          </span>
                          <h2 className="text-base font-semibold text-[#0B0C0F]">
                            {activeTicket.subject}
                          </h2>
                        </>
                      )}
                    </div>
                    <span className="text-xs text-[#6B7280]">
                      {activeTicket.status === "resolved"
                        ? `Closed ${formatSupportTime(activeTicket.closedAt || activeTicket.resolvedAt || activeTicket.updatedAt)}`
                        : SUPPORT_TOPIC_LABELS[activeTicket.topic] || "General help"}
                    </span>
                  </div>

                  {/* Message Bubbles */}
                  <div className="space-y-4 py-6">
                    {activeTicket.messages.map((msg) => {
                      const isStudent = msg.role === "student";
                      return (
                        <div
                          key={msg.id}
                          className={cn("flex", isStudent ? "justify-end" : "justify-start")}
                        >
                          <div
                            className={cn(
                              "max-w-[82%] rounded-2xl px-4 py-3.5 sm:max-w-[70%]",
                              isStudent ? "bg-[#FFE5D8]" : "bg-[#F1EFEA]"
                            )}
                          >
                            <div
                              className={cn(
                                "flex items-center gap-2.5",
                                isStudent ? "justify-end" : "justify-start"
                              )}
                            >
                              {!isStudent && (
                                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[#FFE2D4] text-xs font-semibold text-[#C2410C]">
                                  {initial(msg.name)}
                                </span>
                              )}
                              <div className={isStudent ? "text-right" : "text-left"}>
                                <div className="text-xs font-semibold text-[#0B0C0F]">
                                  {isStudent ? "You" : `${msg.name} · Admin`}
                                </div>
                                <div
                                  className={cn(
                                    "text-[11px]",
                                    isStudent ? "text-[#C2410C]" : "text-[#6B7280]"
                                  )}
                                >
                                  {formatSupportTime(msg.at)}
                                </div>
                              </div>
                              {isStudent && (
                                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-white text-xs font-semibold text-[#C2410C]">
                                  {initial(msg.name)}
                                </span>
                              )}
                            </div>
                            <p
                              className={cn(
                                "mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#1F2329]",
                                isStudent && "text-right"
                              )}
                            >
                              {msg.message}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Footer: Reply Box (Open) OR Resolved Bar (Resolved) */}
                  {activeTicket.status === "resolved" ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EFECE6] pt-4">
                      <p className="inline-flex items-center gap-2 text-xs text-[#6B7280]">
                        <Check className="size-4 text-[#146B43]" />
                        <span>
                          Marked resolved by{" "}
                          <strong className="font-medium text-[#0B0C0F]">
                            {activeTicket.resolvedBy || "Admin"}
                          </strong>{" "}
                          · {formatSupportTime(activeTicket.resolvedAt || activeTicket.updatedAt)}
                        </span>
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleAction("reopen")}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-white px-4 py-2 text-xs font-semibold text-[#0B0C0F] transition hover:border-[#FF6026] disabled:opacity-50"
                      >
                        <RotateCcw className="size-3.5" />
                        <span>Reopen thread</span>
                      </button>
                    </div>
                  ) : (
                    <div className="border-t border-[#EFECE6] pt-4">
                      <label htmlFor="support-reply" className="block text-xs font-semibold text-[#0B0C0F]">
                        Your reply
                      </label>
                      <textarea
                        id="support-reply"
                        rows={3}
                        maxLength={2000}
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder="Write a follow-up message for the admin team..."
                        className="mt-2 w-full rounded-xl border border-[#FF6026]/70 bg-white p-3.5 text-sm text-[#0B0C0F] placeholder:text-[#8E939E] focus:border-[#FF6026] focus:outline-none focus:ring-2 focus:ring-[#FF6026]/20"
                      />
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAction("resolve")}
                          className="text-xs font-medium text-[#595F6F] underline underline-offset-4 hover:text-[#0B0C0F] disabled:opacity-50"
                        >
                          Mark as resolved
                        </button>
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            disabled={busy || !replyText}
                            onClick={() => setReplyText("")}
                            className="rounded-full border border-[#E5E1D8] bg-white px-5 py-2 text-sm font-semibold text-[#0B0C0F] transition hover:border-[#0B0C0F]/30 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy || !replyText.trim()}
                            onClick={() => void handleAction("followup")}
                            className="rounded-full bg-[#FF6026] px-6 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[#EE5218] disabled:opacity-50"
                          >
                            {busy ? "Sending..." : "Send Reply"}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default function HelpMessagesPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen w-full items-center justify-center bg-[#F9F8F5] text-sm text-[#6B7280]">
          Loading messages...
        </div>
      }
    >
      <MessagesContent />
    </Suspense>
  );
}
