"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, Clock, RotateCcw, Send } from "lucide-react";
import {
  SUPPORT_TOPIC_LABELS,
  formatSupportStatusLabel,
  formatSupportTime,
  ticketRequesterName,
  type SupportAudience,
  type SupportTicket,
} from "@shared/lib/support";
import { AdminDashboard } from "../AdminDashboard";
import { useAdminPreferences } from "../AdminPreferences";
import s from "./support.module.css";

type Directory = {
  audience: SupportAudience;
  rows: SupportTicket[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    all: number;
    open: number;
    awaiting_user: number;
    active: number;
    resolved: number;
  };
  audienceCounts: {
    studentNeedReply: number;
    tutorNeedReply: number;
  };
};

const endpoint = "/api/admin/support";

function initial(name: string | undefined): string {
  return (name?.trim()[0] || "U").toUpperCase();
}

function shortTicketCode(ticket: SupportTicket): string {
  return `#${ticket.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 6).toUpperCase()}`;
}

function shortTopicTag(topic: SupportTicket["topic"]): string {
  switch (topic) {
    case "live-class":
      return "Live class";
    case "materials":
      return "Materials";
    case "billing":
      return "Billing";
    case "schedule":
      return "Schedule";
    case "recording":
      return "Recording";
    case "technical":
      return "Technical";
    default:
      return "General";
  }
}

function AdminSupportContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { preferences, profile } = useAdminPreferences();
  const adminName = preferences.displayName || profile?.fullName || "Admin";
  const replyRef = useRef<HTMLTextAreaElement>(null);

  const audience: SupportAudience =
    searchParams.get("audience") === "tutor" ? "tutor" : "student";

  const [data, setData] = useState<Directory>();
  const [status, setStatus] = useState<"active" | "resolved">("active");
  const [selectedId, setSelectedId] = useState("");
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);

  const load = useCallback(async () => {
    const query = new URLSearchParams({ audience, status }).toString();
    try {
      const res = await fetch(`${endpoint}?${query}`, { cache: "no-store" });
      if (res.status === 401) {
        location.assign("/login-admin");
        return;
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Support tickets unavailable.");
      setData(json);
      setError("");
    } catch (err) {
      setError((err as Error).message || "Support tickets unavailable.");
    }
  }, [audience, status]);

  useEffect(() => {
    void load();
    const interval = setInterval(() => {
      if (!document.hidden) void load();
    }, 30000);
    return () => clearInterval(interval);
  }, [load, refresh]);

  const switchAudience = (next: SupportAudience) => {
    if (next === audience) return;
    setSelectedId("");
    setReplyText("");
    setNotice("");
    setError("");
    router.replace(`/admin/support?audience=${next}`);
  };

  const rows = data?.rows ?? [];
  const selected = rows.find((r) => r.id === selectedId) ?? rows[0] ?? null;

  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id);
    }
  }, [selected, selectedId]);

  async function act(action: "reply" | "resolve" | "reopen") {
    if (!selected || busy) return;
    if (action === "reply" && !replyText.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ticketId: selected.id,
          revision: selected.revision ?? 0,
          ...(action === "reply" ? { message: replyText.trim(), resolve: false } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not update ticket.");
      setReplyText("");
      if (action === "resolve") {
        setStatus("resolved");
        setSelectedId(selected.id);
        setNotice("Thread marked as resolved.");
      } else if (action === "reopen") {
        setStatus("active");
        setSelectedId(selected.id);
        setNotice("Thread reopened.");
      } else {
        setNotice(audience === "tutor" ? "Reply sent to tutor." : "Reply sent to student.");
      }
      setRefresh((n) => n + 1);
    } catch (err) {
      setError((err as Error).message || "Could not update ticket.");
    } finally {
      setBusy(false);
    }
  }

  function insertReminder() {
    if (!selected) return;
    const first = ticketRequesterName(selected).split(" ")[0] || "there";
    setReplyText(
      `Hi ${first}, just checking in on this thread—could you share an update when you have a moment?`,
    );
    replyRef.current?.focus();
  }

  const isTutor = audience === "tutor";
  const counts = data?.counts ?? { all: 0, open: 0, awaiting_user: 0, active: 0, resolved: 0 };
  const audienceCounts = data?.audienceCounts ?? { studentNeedReply: 0, tutorNeedReply: 0 };

  return (
    <AdminDashboard
      activePath="/admin/support"
      module={
        <main id="main" className={s.page}>
          <header className={s.heading}>
            <div>
              <div className={s.crumb}>
                <Link href="/admin">Admin Portal</Link> /{" "}
                <strong>{isTutor ? "Tutor issues" : "Student issues"}</strong>
              </div>
              <h1>{isTutor ? "Tutor issues & support" : "Student issues & support"}</h1>
              <p>
                {isTutor
                  ? "Review and resolve access requests, technical problems, and class escalations raised by tutors."
                  : "Review and resolve course access, schedule, payment, and technical issues raised by learners."}
              </p>
            </div>

            <div className={s.audienceTabs} role="group" aria-label="Support queue">
              <button
                type="button"
                className={s.audienceBtn}
                aria-pressed={!isTutor}
                onClick={() => switchAudience("student")}
              >
                Student issues
                {audienceCounts.studentNeedReply > 0 && (
                  <span className={s.audienceCount}>{audienceCounts.studentNeedReply}</span>
                )}
              </button>
              <button
                type="button"
                className={s.audienceBtn}
                aria-pressed={isTutor}
                onClick={() => switchAudience("tutor")}
              >
                Tutor issues
                {audienceCounts.tutorNeedReply > 0 && (
                  <span className={s.audienceCount}>{audienceCounts.tutorNeedReply}</span>
                )}
              </button>
            </div>
          </header>

          <nav className={s.tabs} aria-label="Issue status">
            <button
              type="button"
              aria-pressed={status === "active"}
              onClick={() => {
                setStatus("active");
                setSelectedId("");
                setReplyText("");
              }}
            >
              Open issues
              <span>{counts.active}</span>
            </button>
            <button
              type="button"
              aria-pressed={status === "resolved"}
              onClick={() => {
                setStatus("resolved");
                setSelectedId("");
                setReplyText("");
              }}
            >
              Resolved
              <span>{counts.resolved}</span>
            </button>
          </nav>

          {error && (
            <p role="alert" className={s.alertError}>
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className={s.alertNotice}>
              {notice}
            </p>
          )}

          {!data && !error ? (
            <div className={s.emptyCard} role="status">
              Loading support threads…
            </div>
          ) : !rows.length ? (
            <div className={s.emptyCard}>
              {status === "resolved"
                ? isTutor
                  ? "No resolved tutor threads yet."
                  : "No resolved student threads yet."
                : isTutor
                  ? "No open tutor issues right now."
                  : "No open student issues right now."}
            </div>
          ) : (
            <div className={s.workspace}>
              {/* Left Column: Ticket Cards */}
              <div className={s.list} role="tablist" aria-label="Support threads">
                {rows.map((ticket) => {
                  const isSelected = selected?.id === ticket.id;
                  const requester = ticketRequesterName(ticket);
                  return (
                    <button
                      key={ticket.id}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      data-selected={isSelected}
                      className={s.ticketCard}
                      onClick={() => {
                        setSelectedId(ticket.id);
                        setReplyText("");
                        setNotice("");
                        setError("");
                      }}
                    >
                      <div className={s.cardTop}>
                        <span className={s.badge} data-status={ticket.status}>
                          {formatSupportStatusLabel(ticket.status, "admin", ticket.audience)}
                        </span>
                        <span className={s.cardTime}>{formatSupportTime(ticket.updatedAt)}</span>
                      </div>
                      <div className={s.cardSubject}>{ticket.subject}</div>
                      <div className={s.cardFoot}>
                        <span>
                          {requester}
                          {ticket.audience === "student" && ticket.studentGrade
                            ? ` · Grade ${ticket.studentGrade}`
                            : ""}
                        </span>
                        <span className={s.cardRef}>{shortTopicTag(ticket.topic)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Column: Thread Conversation */}
              {selected && (
                <div className={s.threadCard}>
                  <div className={s.threadHead}>
                    <div>
                      <div className={s.threadTitle}>
                        {selected.status === "open" && (
                          <span className={s.badge} data-status="open">
                            {formatSupportStatusLabel(selected.status, "admin", selected.audience)}
                          </span>
                        )}
                        <h2>{selected.subject}</h2>
                        {selected.status === "resolved" && (
                          <span className={s.badge} data-status="resolved">
                            <Check size={12} /> Resolved
                          </span>
                        )}
                      </div>
                      {selected.status !== "resolved" && (
                        <p className={s.threadSub}>
                          {selected.audience === "tutor"
                            ? `Raised by ${ticketRequesterName(selected)} · ${SUPPORT_TOPIC_LABELS[selected.topic] || "General help"}`
                            : `${SUPPORT_TOPIC_LABELS[selected.topic] || "General help"} · Ticket ${shortTicketCode(selected)}`}
                        </p>
                      )}
                    </div>
                    {selected.status === "resolved" && (
                      <span className={s.threadClosed}>
                        Closed{" "}
                        {formatSupportTime(
                          selected.closedAt || selected.resolvedAt || selected.updatedAt,
                        )}
                      </span>
                    )}
                  </div>

                  <div className={s.messages}>
                    {selected.messages.map((msg) => {
                      const isAdmin = msg.role === "admin";
                      return (
                        <div key={msg.id} className={s.bubbleRow} data-role={msg.role}>
                          <div className={s.bubble}>
                            <div className={s.bubbleHead}>
                              {!isAdmin && (
                                <span className={s.bubbleAvatar}>{initial(msg.name)}</span>
                              )}
                              <div className={s.bubbleMeta}>
                                <div className={s.bubbleName}>
                                  {isAdmin
                                    ? `You (${msg.name || adminName})`
                                    : selected.audience === "student"
                                      ? `${msg.name} · Student`
                                      : msg.name}
                                </div>
                                <div className={s.bubbleTime}>
                                  {formatSupportTime(msg.at)}
                                  {!isAdmin && ` · ${shortTopicTag(selected.topic)}`}
                                </div>
                              </div>
                              {isAdmin && (
                                <span className={s.bubbleAvatar}>
                                  {initial(msg.name || adminName)}
                                </span>
                              )}
                            </div>
                            <p>{msg.message}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {selected.status === "awaiting_user" && (
                    <div className={s.waitingBanner}>
                      <span>
                        <Clock size={15} color="#f65a19" />
                        Waiting for {ticketRequesterName(selected)} to reply. You can send a
                        follow-up or resolve this thread.
                      </span>
                      <button
                        type="button"
                        className={s.reminderLink}
                        onClick={insertReminder}
                      >
                        Send reminder
                      </button>
                    </div>
                  )}

                  {selected.status === "resolved" ? (
                    <div className={s.resolvedBar}>
                      <span>
                        <Check size={16} color="#146b43" />
                        Marked resolved by <strong>{selected.resolvedBy || adminName}</strong> ·{" "}
                        {formatSupportTime(selected.resolvedAt || selected.updatedAt)}
                      </span>
                      <button
                        type="button"
                        className={s.btn}
                        disabled={busy}
                        onClick={() => void act("reopen")}
                      >
                        <RotateCcw size={14} /> Reopen thread
                      </button>
                    </div>
                  ) : (
                    <div className={s.composer}>
                      <label htmlFor="admin-support-reply">
                        {selected.status === "awaiting_user" ? "Add follow-up note" : "Your reply"}
                      </label>
                      <textarea
                        ref={replyRef}
                        id="admin-support-reply"
                        maxLength={2000}
                        value={replyText}
                        data-focused={selected.status === "open" ? "true" : undefined}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder={
                          selected.status === "awaiting_user"
                            ? `Write a follow-up message to ${ticketRequesterName(selected)}...`
                            : `Write your reply to ${ticketRequesterName(selected)}...`
                        }
                      />
                      <div className={s.composerFoot}>
                        <button
                          type="button"
                          className={s.btn}
                          disabled={busy}
                          onClick={() => void act("resolve")}
                        >
                          <Check size={14} color="#146b43" /> Mark as resolved
                        </button>
                        <div className={s.btnGroup}>
                          {(selected.status === "open" || Boolean(replyText)) && (
                            <button
                              type="button"
                              className={s.btn}
                              disabled={busy || !replyText}
                              onClick={() => setReplyText("")}
                            >
                              Cancel
                            </button>
                          )}
                          <button
                            type="button"
                            className={`${s.btn} ${s.primary}`}
                            disabled={busy || !replyText.trim()}
                            onClick={() => void act("reply")}
                          >
                            {busy ? "Sending…" : "Send Reply"}
                            {!busy && <Send size={13} />}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </main>
      }
    />
  );
}

export default function AdminSupportPage() {
  return (
    <Suspense
      fallback={
        <AdminDashboard
          activePath="/admin/support"
          module={
            <main id="main" className={s.page}>
              <div className={s.emptyCard} role="status">
                Loading support threads…
              </div>
            </main>
          }
        />
      }
    >
      <AdminSupportContent />
    </Suspense>
  );
}
