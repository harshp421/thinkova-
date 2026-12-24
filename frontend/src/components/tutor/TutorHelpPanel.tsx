"use client";

import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import {
  ArrowRight,
  CalendarClock,
  Check,
  ChevronDown,
  PlayCircle,
  Plus,
  RotateCcw,
  Search,
  Wrench,
} from "lucide-react";
import {
  SUPPORT_TOPIC_LABELS,
  TUTOR_SUPPORT_FAQS,
  TUTOR_SUPPORT_TOPIC_CARDS,
  formatSupportStatusLabel,
  formatSupportTime,
  type SupportTicket,
  type TutorSupportTopic,
} from "@shared/lib/support";
import s from "./TutorHelpPanel.module.css";

const TOPIC_ICONS: Record<Exclude<TutorSupportTopic, "general">, ComponentType<{ size?: number }>> = {
  schedule: CalendarClock,
  recording: PlayCircle,
  technical: Wrench,
};

function initial(name: string | undefined): string {
  return (name?.trim()[0] || "T").toUpperCase();
}

export function TutorHelpPanel({
  onCountsChange,
}: {
  onCountsChange?: (counts: { open: number; awaitingReply: number; resolved: number }) => void;
}) {
  const [view, setView] = useState<"home" | "messages">("home");
  const [search, setSearch] = useState("");
  const [openFaqId, setOpenFaqId] = useState<string | null>(TUTOR_SUPPORT_FAQS[0]?.id ?? null);

  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [counts, setCounts] = useState({ open: 0, awaitingReply: 0, resolved: 0 });
  const [tutorName, setTutorName] = useState("Tutor");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [tab, setTab] = useState<"open" | "resolved">("open");
  const [selectedId, setSelectedId] = useState("");
  const [composing, setComposing] = useState(false);

  const [topic, setTopic] = useState<TutorSupportTopic>("general");
  const [subject, setSubject] = useState("");
  const [newMessage, setNewMessage] = useState("");
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);

  const loadTickets = useCallback(async () => {
    try {
      const res = await fetch("/api/tutor/support", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Unable to load support threads.");
      const nextCounts = {
        open: Number(data.counts?.open || 0),
        awaitingReply: Number(data.counts?.awaitingReply || 0),
        resolved: Number(data.counts?.resolved || 0),
      };
      setTickets((data.tickets ?? []) as SupportTicket[]);
      setCounts(nextCounts);
      onCountsChange?.(nextCounts);
      if (data.tutorName) setTutorName(String(data.tutorName));
      setError("");
    } catch (err) {
      setError((err as Error).message || "Unable to load support threads.");
    } finally {
      setLoading(false);
    }
  }, [onCountsChange]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  // Sync with hash (#help vs #help/messages)
  useEffect(() => {
    function syncHash() {
      const h = location.hash;
      if (h.startsWith("#help/messages")) {
        setView("messages");
        const qIndex = h.indexOf("?");
        if (qIndex >= 0) {
          const params = new URLSearchParams(h.slice(qIndex + 1));
          if (params.get("new") === "1") setComposing(true);
          const t = params.get("topic") as TutorSupportTopic | null;
          if (t && TUTOR_SUPPORT_TOPIC_CARDS.some((c) => c.id === t)) {
            setTopic(t);
            const meta = TUTOR_SUPPORT_TOPIC_CARDS.find((c) => c.id === t);
            if (meta) setSubject(meta.defaultSubject);
          }
        }
      } else if (h === "#help") {
        setView("home");
      }
    }
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  const openMessages = (options?: { isNew?: boolean; selectedTopic?: TutorSupportTopic }) => {
    setError("");
    setNotice("");
    setTab("open");
    if (options?.selectedTopic) {
      setTopic(options.selectedTopic);
      const meta = TUTOR_SUPPORT_TOPIC_CARDS.find((c) => c.id === options.selectedTopic);
      setSubject(meta?.defaultSubject || "");
    }
    setComposing(Boolean(options?.isNew));
    setView("messages");
    const params = new URLSearchParams();
    if (options?.isNew) params.set("new", "1");
    if (options?.selectedTopic) params.set("topic", options.selectedTopic);
    location.hash = "help/messages" + (params.toString() ? "?" + params.toString() : "");
  };

  const openHome = () => {
    setView("home");
    setComposing(false);
    setError("");
    setNotice("");
    location.hash = "help";
  };

  const openTickets = useMemo(() => tickets.filter((t) => t.status !== "resolved"), [tickets]);
  const resolvedTickets = useMemo(() => tickets.filter((t) => t.status === "resolved"), [tickets]);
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
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/tutor/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
      setNotice("Message sent to operations admin. We typically reply within 2 hours.");
      await loadTickets();
    } catch (err) {
      setError((err as Error).message || "Could not send your message.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAction(action: "followup" | "resolve" | "reopen") {
    if (!activeTicket || busy) return;
    if (action === "followup" && !replyText.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/tutor/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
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

  const q = search.trim().toLowerCase();
  const filteredTopics = q
    ? TUTOR_SUPPORT_TOPIC_CARDS.filter((t) => `${t.title} ${t.description}`.toLowerCase().includes(q))
    : TUTOR_SUPPORT_TOPIC_CARDS;
  const filteredFaqs = q
    ? TUTOR_SUPPORT_FAQS.filter((f) => `${f.question} ${f.answer}`.toLowerCase().includes(q))
    : TUTOR_SUPPORT_FAQS;

  if (view === "messages") {
    return (
      <div className={s.root}>
        <header className={s.header}>
          <div>
            <p className={s.crumb}>
              <button type="button" onClick={openHome}>
                Tutor Portal / Help &amp; Support
              </button>{" "}
              / <strong>Messages to admin</strong>
            </p>
            <h1>Messages to admin</h1>
            <p className={s.subtitle}>
              Send a message to the operations team for schedule changes, recordings, learner access, or technical help.
            </p>
          </div>
          <button
            type="button"
            className={s.primaryBtn}
            onClick={() => openMessages({ isNew: true })}
          >
            <Plus size={16} /> New message
          </button>
        </header>

        <nav className={s.tabs} aria-label="Message status">
          <button
            type="button"
            className={s.tabBtn}
            aria-pressed={tab === "open"}
            onClick={() => {
              setTab("open");
              setComposing(false);
            }}
          >
            Raise your issue
            <span className={s.tabCount}>{counts.open}</span>
          </button>
          <button
            type="button"
            className={s.tabBtn}
            aria-pressed={tab === "resolved"}
            onClick={() => {
              setTab("resolved");
              setComposing(false);
            }}
          >
            Resolved
            <span className={s.tabCount}>{counts.resolved}</span>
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

        {composing ? (
          <section className={s.card}>
            <div className={s.heroTop}>
              <h2>Raise a new issue</h2>
            </div>
            <p className={s.heroMeta}>Sending as {tutorName}</p>
            <form className={s.form} onSubmit={handleCreate}>
              <div className={s.field}>
                <label htmlFor="tutor-support-topic">Topic</label>
                <select
                  id="tutor-support-topic"
                  value={topic}
                  onChange={(e) => {
                    const next = e.target.value as TutorSupportTopic;
                    setTopic(next);
                    const meta = TUTOR_SUPPORT_TOPIC_CARDS.find((t) => t.id === next);
                    if (meta && !subject.trim()) setSubject(meta.defaultSubject);
                  }}
                >
                  {TUTOR_SUPPORT_TOPIC_CARDS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                  <option value="general">General help</option>
                </select>
              </div>
              <div className={s.field}>
                <label htmlFor="tutor-support-subject">Subject</label>
                <input
                  id="tutor-support-subject"
                  type="text"
                  required
                  minLength={3}
                  maxLength={140}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="e.g., Requesting reschedule for Thursday batch"
                />
              </div>
              <div className={s.field}>
                <label htmlFor="tutor-support-message">Describe your issue</label>
                <textarea
                  id="tutor-support-message"
                  rows={4}
                  required
                  maxLength={2000}
                  value={newMessage}
                  onChange={(e) => setNewMessage(e.target.value)}
                  placeholder="Share your batch code, class date, or details that help operations respond faster."
                />
              </div>
              <div className={s.formActions}>
                <button
                  type="button"
                  className={s.secondaryBtn}
                  disabled={busy}
                  onClick={() => setComposing(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={s.primaryBtn}
                  disabled={busy || subject.trim().length < 3 || !newMessage.trim()}
                >
                  {busy ? "Sending..." : "Send message"}
                </button>
              </div>
            </form>
          </section>
        ) : loading ? (
          <section className={s.card}>
            <div className={s.empty} role="status">
              <p>Loading conversations…</p>
            </div>
          </section>
        ) : visibleList.length === 0 ? (
          <section className={s.card}>
            <div className={s.empty}>
              <h3>{tab === "open" ? "No open issues right now" : "No resolved threads yet"}</h3>
              <p>
                {tab === "open"
                  ? "Need help with classes, recordings, or learner access? Start a message with operations."
                  : "Resolved conversations will appear here for your reference."}
              </p>
              {tab === "open" && (
                <div style={{ marginTop: 18 }}>
                  <button
                    type="button"
                    className={s.primaryBtn}
                    onClick={() => openMessages({ isNew: true })}
                  >
                    <Plus size={16} /> Message admin
                  </button>
                </div>
              )}
            </div>
          </section>
        ) : (
          <div className={s.workspace}>
            <div className={s.threadList} role="tablist" aria-label="Support conversations">
              {visibleList.map((item) => {
                const isSelected = activeTicket?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    data-selected={isSelected}
                    className={s.ticketCard}
                    onClick={() => {
                      setSelectedId(item.id);
                      setReplyText("");
                      setNotice("");
                      setError("");
                    }}
                  >
                    <div className={s.cardTop}>
                      <span
                        className={
                          item.status === "resolved"
                            ? s.pillGreen
                            : item.status === "awaiting_user"
                              ? s.pillOrange
                              : s.pillNeutral
                        }
                      >
                        {formatSupportStatusLabel(item.status, "tutor")}
                      </span>
                      <span className={s.cardTime}>{formatSupportTime(item.updatedAt)}</span>
                    </div>
                    <div className={s.cardSubject}>{item.subject}</div>
                    <div className={s.cardFoot}>
                      <span className={s.cardTopic}>
                        {SUPPORT_TOPIC_LABELS[item.topic] || "General help"}
                      </span>
                      <span>
                        {item.messages.length} {item.messages.length === 1 ? "msg" : "msgs"}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {activeTicket && (
              <section className={s.card}>
                <div className={s.threadHead}>
                  <div className={s.threadTitle}>
                    {activeTicket.status === "resolved" ? (
                      <>
                        <h2>{activeTicket.subject}</h2>
                        <span className={s.pillGreen}>Resolved</span>
                      </>
                    ) : (
                      <>
                        <span
                          className={
                            activeTicket.status === "awaiting_user" ? s.pillOrange : s.pillNeutral
                          }
                        >
                          {formatSupportStatusLabel(activeTicket.status, "tutor")}
                        </span>
                        <h2>{activeTicket.subject}</h2>
                      </>
                    )}
                  </div>
                  <span className={s.threadMeta}>
                    {activeTicket.status === "resolved"
                      ? `Closed ${formatSupportTime(
                          activeTicket.closedAt || activeTicket.resolvedAt || activeTicket.updatedAt,
                        )}`
                      : SUPPORT_TOPIC_LABELS[activeTicket.topic] || "General help"}
                  </span>
                </div>

                <div className={s.messages}>
                  {activeTicket.messages.map((msg) => {
                    const isTutor = msg.role === "tutor";
                    return (
                      <div key={msg.id} className={s.bubbleRow} data-role={msg.role}>
                        <div className={s.bubble}>
                          <div className={s.bubbleHead}>
                            {!isTutor && <span className={s.avatar}>{initial(msg.name)}</span>}
                            <div className={s.bubbleMeta}>
                              <div className={s.bubbleName}>
                                {isTutor ? "You" : `${msg.name} · Admin`}
                              </div>
                              <div className={s.bubbleTime}>{formatSupportTime(msg.at)}</div>
                            </div>
                            {isTutor && <span className={s.avatar}>{initial(msg.name)}</span>}
                          </div>
                          <p className={s.bubbleText}>{msg.message}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {activeTicket.status === "resolved" ? (
                  <div className={s.resolvedFoot}>
                    <span>
                      <Check size={16} color="#146b43" />
                      Marked resolved by <strong>{activeTicket.resolvedBy || "Admin"}</strong> ·{" "}
                      {formatSupportTime(activeTicket.resolvedAt || activeTicket.updatedAt)}
                    </span>
                    <button
                      type="button"
                      className={s.secondaryBtn}
                      disabled={busy}
                      onClick={() => void handleAction("reopen")}
                    >
                      <RotateCcw size={14} /> Reopen thread
                    </button>
                  </div>
                ) : (
                  <div className={s.replyBox}>
                    <label htmlFor="tutor-support-reply">Your reply</label>
                    <textarea
                      id="tutor-support-reply"
                      maxLength={2000}
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="Write a follow-up message for the operations team..."
                    />
                    <div className={s.replyFoot}>
                      <button
                        type="button"
                        className={s.linkBtn}
                        disabled={busy}
                        onClick={() => void handleAction("resolve")}
                      >
                        Mark as resolved
                      </button>
                      <div className={s.formActions}>
                        <button
                          type="button"
                          className={s.secondaryBtn}
                          disabled={busy || !replyText}
                          onClick={() => setReplyText("")}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className={s.primaryBtn}
                          disabled={busy || !replyText.trim()}
                          onClick={() => void handleAction("followup")}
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
    );
  }

  return (
    <div className={s.root}>
      <header className={s.header}>
        <div>
          <p className={s.crumb}>
            Tutor Portal / <strong>Help &amp; Support</strong>
          </p>
          <h1>Help &amp; Support</h1>
          <p className={s.subtitle}>
            Find quick answers, check your teaching tools, or message the operations team directly.
          </p>
        </div>
        <label className={s.search}>
          <Search size={18} />
          <input
            type="search"
            aria-label="Search help topics or FAQs"
            placeholder="Search help topics or FAQs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </header>

      <section className={s.card}>
        <div className={s.heroTop}>
          <h2>Messages to admin</h2>
          {counts.awaitingReply > 0 && (
            <span className={s.pillOrange}>{counts.awaitingReply} awaiting your reply</span>
          )}
        </div>
        <p className={s.heroDesc}>
          Need help with class schedules, recordings, learner access, or technical issues? Chat directly with our admin team.
        </p>
        <p className={s.heroMeta}>
          {counts.open === 1 ? "1 open thread" : `${counts.open} open threads`} · Typical reply within 2 hours
        </p>
        <div className={s.heroActions}>
          <button
            type="button"
            className={s.primaryBtn}
            onClick={() =>
              openMessages({ isNew: counts.open === 0 && counts.resolved === 0 })
            }
          >
            Message admin <ArrowRight size={16} />
          </button>
          {counts.open > 0 && (
            <button
              type="button"
              className={s.secondaryBtn}
              onClick={() => openMessages({ isNew: true })}
            >
              Start new thread
            </button>
          )}
        </div>
      </section>

      {filteredTopics.length > 0 && (
        <section className={s.topics} aria-label="Help topics">
          {filteredTopics.map((item) => {
            const Icon = TOPIC_ICONS[item.id];
            return (
              <button
                key={item.id}
                type="button"
                className={s.topicCard}
                onClick={() => openMessages({ isNew: true, selectedTopic: item.id })}
              >
                <span className={s.topicIcon}>
                  <Icon size={20} />
                </span>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
              </button>
            );
          })}
        </section>
      )}

      <section className={s.card}>
        <div className={s.faqHead}>
          <h2>Common questions</h2>
          <button
            type="button"
            className={s.textLink}
            onClick={() => openMessages({ isNew: true })}
          >
            Ask admin instead <ArrowRight size={15} />
          </button>
        </div>
        {!filteredFaqs.length ? (
          <div className={s.empty}>
            <p>No FAQs match &ldquo;{search}&rdquo;.</p>
          </div>
        ) : (
          <div className={s.faqList}>
            {filteredFaqs.map((faq) => {
              const isOpen = q ? true : openFaqId === faq.id;
              return (
                <div key={faq.id}>
                  <button
                    type="button"
                    className={s.faqBtn}
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaqId(isOpen && !q ? null : faq.id)}
                  >
                    <span>{faq.question}</span>
                    <ChevronDown size={18} className={s.faqChevron} data-open={isOpen} />
                  </button>
                  {isOpen && <p className={s.faqAnswer}>{faq.answer}</p>}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className={s.bottomGrid}>
        <section className={`${s.card} ${s.infoCard}`}>
          <h3>Contact operations</h3>
          <div className={s.infoRow}>
            <span>Email</span>
            <a href="mailto:support@thinkova.in">support@thinkova.in</a>
          </div>
          <div className={s.infoRow}>
            <span>Hours</span>
            <strong>Mon–Sat, 9:00 AM – 7:00 PM IST</strong>
          </div>
        </section>
        <section className={`${s.card} ${s.infoCard}`}>
          <h3>Quick links</h3>
          {[
            ["profile", "Profile Settings"],
            ["profile/password", "Password and 2-step"],
            ["notifications", "Notifications"],
          ].map(([path, label]) => (
            <a key={path} className={s.quickLink} href={"#" + path}>
              <span>{label}</span>
              <ArrowRight size={16} />
            </a>
          ))}
        </section>
      </div>
    </div>
  );
}
