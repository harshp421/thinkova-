"use client";

import { useEffect, useState } from "react";

type SubscriptionStatus = "none" | "active" | "expired";
type Lookup = { studentId: string; expiresAt: string | null } | { studentId: string; error: true };

export function useLearnerSubscription(studentId?: string) {
  const [lookup, setLookup] = useState<Lookup>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!studentId) return;
    const controller = new AbortController();
    void fetch("/api/cashfree/order?studentId=" + encodeURIComponent(studentId), {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    }).then(async response => {
      if (!response.ok) throw Error("Plan status unavailable.");
      const { expiresAt } = await response.json();
      if (expiresAt !== null && (typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt))))
        throw Error("Invalid plan status.");
      if (!controller.signal.aborted) setLookup({ studentId, expiresAt });
    }).catch(() => {
      if (!controller.signal.aborted) setLookup({ studentId, error: true });
    });
    return () => controller.abort();
  }, [studentId, attempt]);

  const current = studentId && lookup?.studentId === studentId ? lookup : undefined;
  const error = !!current && "error" in current;
  let status: SubscriptionStatus | undefined;
  if (current && "expiresAt" in current) {
    status = current.expiresAt === null ? "none" : Date.parse(current.expiresAt) > Date.now() ? "active" : "expired";
  }

  return { status, error, retry: () => { setLookup(undefined); setAttempt(value => value + 1); } };
}
