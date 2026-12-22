"use client";
import { readEnrollmentPlan } from "@/lib/enrollment-plan";

import { checkoutParentSignIn } from "@/lib/auth-redirect";
import { checkoutParentSchema } from "@shared/lib/validations";
import { readCheckout } from "@/lib/registration-client";

import { subscriptionPlans, subscriptionGstPercent, yearlySavings, yearlyDiscountPercent } from "@shared/lib/subscription-pricing";
import { formatEnrollmentAmount } from "@shared/lib/enrollment-pricing";
import { useEnrollmentPricing } from "@/lib/use-enrollment-pricing";
import React, { useState, useEffect, useMemo } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ChevronRight,
  Loader2,
  ShieldCheck,
  CreditCard,
  Smartphone,
  Building,
  ArrowRight,
} from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { StudentAvatar } from "@/components/ui/StudentAvatar";
import { useAuth } from "@/lib/auth-context";
import { getCourseById } from "@shared/data/tracks";
import { cn } from "@/lib/utils";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";

export default function CheckoutPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, activeStudent, students, isLoading: authLoading, sessionError, retrySession } = useAuth();

  // Selected course from URL or default to game design matching Image 3
  const renewOnly = searchParams.get("renew") === "1";
  const courseId = searchParams.get("courseId") || "game-design-starter";

  const { unavailable, refresh,course:live } = useEnrollmentPricing(courseId);
  const course=live??getCourseById(courseId);

  const studentIdParam = searchParams.get("studentId");
  const checkoutPath = `/checkout?${searchParams.toString()}`;
  const parentSignIn = checkoutParentSignIn(checkoutPath);

  useEffect(() => {
    if (!authLoading && !user && !sessionError) router.replace(parentSignIn);
  }, [authLoading, user, sessionError, parentSignIn, router]);

  const targetStudent = useMemo(() => {
    if (studentIdParam) {
      const match = students.find((s) => s.id === studentIdParam);
      return match ?? null;
    }
    if (activeStudent) return activeStudent;
    if (students.length > 0 && students[0]) return students[0];
    return null;
  }, [studentIdParam, activeStudent, students, user]);

  const studentName = targetStudent?.fullName || user?.fullName || "Learner";
  const studentFirstName = studentName.split(" ")[0] || "Learner";
  const studentGrade = targetStudent?.currentGrade;

  // Plan state
  const [paymentPlan, setPaymentPlan] = useState<"monthly" | "yearly">(readEnrollmentPlan(searchParams) ?? "monthly");

  // Parent form state (pre-filled with real authenticated parent details)
  const [parentName, setParentName] = useState(user?.fullName || "");
  const parentEmail = user?.email || "";
  const [parentPhone, setParentPhone] = useState(user?.phone || "");
  const [schoolCode, setSchoolCode] = useState(
    targetStudent?.schoolUid || ""
  );

  useEffect(() => {
    if (user) {
      setParentName(user.fullName || user.username || "");
      setParentPhone(user.phone || "");
    }
  }, [user]);

  useEffect(() => {
    setSchoolCode(targetStudent?.schoolUid || "");
  }, [targetStudent]);

  // Payment method state (matching Image 4)
  const [isProcessing, setIsProcessing] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  const [coverage, setCoverage] = useState<{ studentId: string; expiresAt: string | null } | null>(null);
  const [coverageFailure, setCoverageFailure] = useState<string | null>(null);
  const [coverageAttempt, setCoverageAttempt] = useState(0);
  const targetStudentId = user?.role === "PARENT" ? targetStudent?.id : undefined;
  useEffect(() => {
    if (!targetStudentId) return;
    const controller = new AbortController();
    fetch("/api/cashfree/order?studentId=" + encodeURIComponent(targetStudentId), {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    }).then(async (response) => {
      if (!response.ok) throw Error("Plan status unavailable.");
      const result = await response.json();
      if (!controller.signal.aborted) setCoverage({ studentId: targetStudentId, expiresAt: result.expiresAt });
    }).catch(() => { if (!controller.signal.aborted) setCoverageFailure(targetStudentId); });
    return () => controller.abort();
  }, [targetStudentId, coverageAttempt]);
  const alreadyCovered = coverage?.studentId === targetStudentId && !!coverage?.expiresAt &&
    +new Date(coverage.expiresAt) > Date.now();
  const payTodayAmount = subscriptionPlans[paymentPlan].amountInPaise / 100;
  const mayRenew = coverage?.studentId === targetStudentId && !!coverage?.expiresAt && !alreadyCovered;

  const handlePayAndEnrol = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (user?.role !== "PARENT" || isProcessing) return;

    if (renewOnly && !mayRenew) return;
    if (!targetStudent) return;
    if (!renewOnly && (!studentGrade || !Number.isInteger(studentGrade) || studentGrade < 1 || studentGrade > 12)) {
      setErrorMessage("Please update the student's grade before checkout.");
      return;
    }
    const parent = checkoutParentSchema.safeParse({ parentName, parentEmail, parentPhone });
    if (!parent.success) {
      setErrorMessage(parent.error.issues[0]?.message || "Check the required parent details.");
      return;
    }
    if (!renewOnly && !/^[A-Z0-9_-]{1,64}$/.test(schoolCode.trim().toUpperCase())) {
      setErrorMessage("Enter the school code provided by your school.");
      return;
    }
    if (coverage?.studentId !== targetStudent.id || !termsAccepted) return;
    setIsProcessing(true);
    setErrorMessage("");

    try {
      const cashfreeRes = await fetch("/api/cashfree/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: targetStudent?.id,
          studentName,
          ...parent.data,
          schoolUid: schoolCode.trim().toUpperCase(),
          grade: studentGrade,
          subscriptionPlan: paymentPlan,
          joinOnly: alreadyCovered && !renewOnly,
          renewOnly,
          termsAccepted,
          amountInRupees: payTodayAmount,
          courseId: course.id,
          courseTitle: course.title,
        }),
      });
      if (cashfreeRes.status === 401) {
        router.replace(parentSignIn);
        return;
      }
      if (cashfreeRes.status === 403) {
        void retrySession();
        throw Error("Sign in with the learner’s parent account.");
      }
      const cfData = await readCheckout(cashfreeRes, refresh);
      if (cfData.learningUrl) {
        void retrySession();
        router.push(cfData.learningUrl);
        return;
      }
      // 2. Live Cashfree SDK Checkout v3
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const loadCashfreeSdk = (): Promise<any> => {
        return new Promise((resolve, reject) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          if ((window as any).Cashfree) {
            const mode = (cfData.environment || "PRODUCTION").toLowerCase();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            resolve((window as any).Cashfree({ mode }));
            return;
          }
          const script = document.createElement("script");
          script.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
          script.async = true;
          script.onload = () => {
            const mode = (cfData.environment || "PRODUCTION").toLowerCase();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            resolve((window as any).Cashfree({ mode }));
          };
          script.onerror = () =>
            reject(
              new Error("Cashfree Checkout SDK failed to load. Please disable ad-blockers and try again.")
            );
          document.body.appendChild(script);
        });
      };

      try {
        const cashfree = await loadCashfreeSdk();
        const result = await cashfree.checkout({
          paymentSessionId: cfData.paymentSessionId,
          redirectTarget: "_self",
        });
        if (result?.error) setErrorMessage(result.error.message || "Cashfree could not open checkout. Try again.");
        return;
      } catch (sdkErr) {
        console.warn("[Cashfree Checkout SDK non-fatal, redirecting to hosted gateway]", sdkErr);
        if (cfData.checkoutUrl) {
          window.location.assign(cfData.checkoutUrl);
          return;
        }
        throw sdkErr;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Payment processing error";
      setErrorMessage(msg);
    } finally {
      setIsProcessing(false);
    }
  };

  if (sessionError && !user) return <main className="grid min-h-screen place-content-center gap-4" role="alert">
    <p>Your checkout session could not be checked.</p>
    <button type="button" className="underline" onClick={() => void retrySession()}>Try again</button>
  </main>;
  if (user && user.role !== "PARENT") return <main className="grid min-h-screen place-content-center gap-4">
    <h1 className="text-2xl font-semibold">Continue with a parent account</h1>
    <p>Sign in as the learner’s parent or guardian to enrol or pay.</p>
    <Link className="underline" href={parentSignIn}>Sign in as a parent</Link>
  </main>;
  if (!user && !authLoading) return null;
  if (user && !targetStudent) {
    const addLearnerHref = "/tell-us-child?" + new URLSearchParams({ courseId, enrolPlan: paymentPlan });
    const retained = new URLSearchParams(searchParams.toString());
    retained.delete("studentId");
    retained.set("enrolPlan", paymentPlan);
    return <main className="mx-auto max-w-lg space-y-4 p-10">
      <h1 className="text-2xl font-semibold">{students.length ? "Select a learner for checkout" : "Add a learner before checkout"}</h1>
      {students.map(student => <Link key={student.id} className="block underline"
        href={"/checkout?" + new URLSearchParams({ ...Object.fromEntries(retained), studentId: student.id })}>
        {student.fullName}
      </Link>)}
      {!renewOnly && <Link className="block underline" href={addLearnerHref}>Add a learner</Link>}
    </main>;
  }
  if(course.id!==courseId)return <main className="p-10">{unavailable?"Course unavailable":"Loading course..."}</main>;
  if (authLoading && !user) {
    return (
      <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F4F3EE]">
        <LoadingSessionOverlay
          isOpen={true}
          message="Loading checkout session..."
          subMessage="Retrieving enrolment details and tuition summary."
        />
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen w-full bg-[#F4F3EE] text-[#0B0C0F] selection:bg-[#FF6026] selection:text-white">
      <LoadingSessionOverlay
        isOpen={isProcessing}
        message="Connecting to Payment Gateway..."
        subMessage="Preparing secure payment session with Cashfree. Please do not refresh."
      />

      {/* Shared Dark Sidebar */}
      <AppSidebar activeItem="explore" />

      {/* Main Checkout Area */}
      <main className="flex-1 min-w-0 p-6 sm:p-10 lg:p-12 overflow-y-auto">
        <div className="mx-auto max-w-[1140px]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            
            {/* Left 7 Columns: Form Steps */}
            <div className="lg:col-span-7 space-y-6">

              {/* Step 1: Learner */}
              <section className="rounded-[28px] border border-[#E3E0D9] bg-white p-6 sm:p-7 shadow-[0px_4px_20px_rgba(0,0,0,0.03)]">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-6 items-center justify-center rounded-full bg-[#0B0C0F] text-xs font-bold text-white">
                    1
                  </div>
                  <h2 className="text-[17px] font-semibold text-[#0B0C0F]">
                    Learner
                  </h2>
                </div>

                <div className="mt-4 flex items-center justify-between rounded-2xl bg-[#FBFBFA] border border-[#ECE9E2] p-4">
                  <div className="flex items-center gap-3.5">
                    <StudentAvatar
                      name={studentName}
                      size={44}
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[15px] font-semibold text-[#0B0C0F]">
                          {studentName}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#5A5F6B]">
                        {studentGrade ? "Grade " + studentGrade : "Grade required"} · Course grades {course.grades.replace("Grades ", "")}
                      </p>
                    </div>
                  </div>

                  {students.length > 1 && <label className="text-xs font-semibold text-[#5A5F6B]">
                    Change learner
                    <select className="ml-2 rounded border p-1" value={targetStudentId} onChange={event => {
                      const next = new URLSearchParams(searchParams.toString());
                      next.set("studentId", event.target.value);
                      next.set("enrolPlan", paymentPlan);
                      setTermsAccepted(false);
                      setErrorMessage("");
                      router.replace("/checkout?" + next);
                    }}>
                      {students.map(student => <option key={student.id} value={student.id}>{student.fullName}</option>)}
                    </select>
                  </label>}
                </div>
              </section>

              {/* Step 2: How would you like to pay? */}
              <section className="rounded-[28px] border border-[#E3E0D9] bg-white p-6 sm:p-7 shadow-[0px_4px_20px_rgba(0,0,0,0.03)]">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-6 items-center justify-center rounded-full bg-[#0B0C0F] text-xs font-bold text-white">
                    2
                  </div>
                  <h2 className="text-[17px] font-semibold text-[#0B0C0F]">
                    How would you like to pay?
                  </h2>
                </div>
                <p className="mt-1 text-xs text-[#5A5F6B]">
                  {renewOnly && alreadyCovered ? "This learner’s plan is still active." :
                    renewOnly && !mayRenew ? "Renewal is available after a previous plan expires." :
                    alreadyCovered ? "This course is included in the learner’s current plan." :
                    `Includes ${subscriptionGstPercent}% GST. Renew manually after each paid period.`}
                </p>
                {(!renewOnly ? !alreadyCovered : mayRenew) && <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {Object.entries(subscriptionPlans).map(([key, plan]) => (
                    <button key={key} type="button" aria-pressed={paymentPlan === key}
                      onClick={() => setPaymentPlan(key === "yearly" ? "yearly" : "monthly")}
                      className={cn("rounded-xl border p-4 text-left", paymentPlan === key ? "border-[#FF6026] bg-[#FFF5EF]" : "border-[#E3E0D9]")}>
                      <span className="block text-sm font-semibold">{plan.label}</span>
                      <span className="block text-lg font-bold">{formatEnrollmentAmount(plan.amountInPaise / 100)} / {plan.interval}</span>
                      {key === "yearly" && <span className="block text-xs">{yearlyDiscountPercent}% off · save {formatEnrollmentAmount(yearlySavings / 100)}</span>}
                    </button>
                  ))}
                </div>}
              </section>

              {/* Step 3: Parent details */}
              <form id="checkout-parent-details" onSubmit={handlePayAndEnrol} className="rounded-[28px] border border-[#E3E0D9] bg-white p-6 sm:p-7 shadow-[0px_4px_20px_rgba(0,0,0,0.03)]">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-6 items-center justify-center rounded-full bg-[#0B0C0F] text-xs font-bold text-white">
                    3
                  </div>
                  <h2 className="text-[17px] font-semibold text-[#0B0C0F]">
                    Parent details
                  </h2>
                </div>
                <p className="mt-1 text-xs text-[#5A5F6B]">
                  All fields are required. Cashfree uses your account email for receipts.
                </p>

                <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="parentName" className="text-xs font-semibold text-[#0B0C0F]">
                      Parent&apos;s full name
                    </label>
                    <input
                      id="parentName" type="text" autoComplete="name" required minLength={2} maxLength={100}
                      value={parentName}
                      onChange={(e) => setParentName(e.target.value)}
                      className="mt-1.5 w-full rounded-xl border border-[#E3E0D9] bg-[#FBFBFA] px-3.5 py-2.5 text-sm font-medium text-[#0B0C0F] outline-none focus:border-[#FF6026] focus:bg-white transition"
                    />
                  </div>

                  <div>
                    <label htmlFor="parentEmail" className="text-xs font-semibold text-[#0B0C0F]">
                      Email
                    </label>
                    <input
                      id="parentEmail" type="email" autoComplete="email" required readOnly
                      value={parentEmail}
                      className="mt-1.5 w-full rounded-xl border border-[#E3E0D9] bg-[#FBFBFA] px-3.5 py-2.5 text-sm font-medium text-[#0B0C0F] outline-none focus:border-[#FF6026] focus:bg-white transition"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="parentPhone" className="text-xs font-semibold text-[#0B0C0F]">
                        WhatsApp number
                      </label>
                      <span className="text-[11px] text-[#5A5F6B]">
                        For class reminders
                      </span>
                    </div>
                    <input
                      id="parentPhone" type="tel" autoComplete="tel" required
                      value={parentPhone}
                      onChange={(e) => setParentPhone(e.target.value)}
                      className="mt-1.5 w-full rounded-xl border border-[#E3E0D9] bg-[#FBFBFA] px-3.5 py-2.5 text-sm font-medium text-[#0B0C0F] outline-none focus:border-[#FF6026] focus:bg-white transition"
                    />
                  </div>

                  {!renewOnly && <div>
                    <label htmlFor="schoolCode" className="text-xs font-semibold text-[#0B0C0F]">
                      School code
                    </label>
                    <input
                      id="schoolCode" type="text"
                      required maxLength={64} placeholder="e.g. TH-1234ABCD" value={schoolCode}
                      onChange={(e) => setSchoolCode(e.target.value)}
                      className="mt-1.5 w-full rounded-xl border border-[#E3E0D9] bg-[#FBFBFA] px-3.5 py-2.5 text-sm font-medium text-[#0B0C0F] outline-none focus:border-[#FF6026] focus:bg-white transition"
                    />
                  </div>}
                </div>
              </form>

              {/* Step 4: Payment method (Matching Image 4) */}
              <section className="rounded-[28px] border border-[#E3E0D9] bg-white p-6 sm:p-7 shadow-[0px_4px_20px_rgba(0,0,0,0.03)]">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-6 items-center justify-center rounded-full bg-[#0B0C0F] text-xs font-bold text-white">
                    4
                  </div>
                  <h2 className="text-[17px] font-semibold text-[#0B0C0F]">
                    Payment method
                  </h2>
                </div>

                <p className="mt-4 text-sm text-[#5A5F6B]">
                  Choose UPI, a card, or net banking on Cashfree’s secure checkout.
                </p>
              </section>
            </div>

            {/* Right 5 Columns: Sticky Order Summary matching Image 3 */}
            <aside className="lg:col-span-5 lg:sticky lg:top-8 space-y-6">
              <div className="rounded-[28px] border border-[#E3E0D9] bg-white p-6 sm:p-7 shadow-[0px_4px_20px_rgba(0,0,0,0.03)]">
                
                {renewOnly ? <h3 className="text-xl font-bold">Renew learner subscription</h3> : <>
                {/* Course Image Preview */}
                <div className="relative h-[180px] w-full rounded-2xl bg-[#F4F3EE] overflow-hidden flex items-center justify-center p-4">
                  <Image
                    src={course.image || "/images/tracks-games.png"}
                    alt={course.title}
                    width={220}
                    height={160}
                    className="object-contain"
                  />
                </div>

                {/* Track Badge & Title */}
                <div className="mt-5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#FF6026]">
                    {course.trackName.toUpperCase()} · {course.grades.toUpperCase()}
                  </span>
                  <h3 className="mt-1 text-[20px] font-bold text-[#0B0C0F] leading-tight">
                    {course.title}
                  </h3>
                  <p className="mt-1.5 text-xs text-[#5A5F6B] leading-relaxed">
                    {course.parts !== undefined ? course.duration : "6 weekly live classes, 90 min each · Saturdays 10:00 AM · starts 6 Dec"}
                  </p>
                </div>

                </>}
                {/* Price Breakdown */}
                <div className="mt-6 space-y-2.5 border-t border-[#ECE9E2] pt-5 text-xs text-[#5A5F6B]">
                  <div className="flex justify-between">
                    <span>Subscription</span>
                    <span className="font-semibold text-[#0B0C0F]">
                      {alreadyCovered ? "Included" : formatEnrollmentAmount(payTodayAmount)}
                    </span>
                  </div>
                  {!renewOnly && course.kitIncluded&&<div className="flex justify-between">
                    <span>Course kit</span>
                    <span className="font-semibold text-[#1F9D55]">Included</span>
                  </div>}
                  <div className="flex justify-between">
                    <span>Extra fees</span>
                    <span className="font-semibold text-[#0B0C0F]">₹0</span>
                  </div>
                </div>

                {/* Pay Today Amount */}
                <div className="mt-5 border-t border-[#ECE9E2] pt-4 flex items-center justify-between">
                  <span className="text-sm font-semibold text-[#0B0C0F]">
                    Pay today
                  </span>
                  <span className="text-2xl font-bold tracking-tight text-[#0B0C0F]">
                    {formatEnrollmentAmount(alreadyCovered ? 0 : payTodayAmount)}
                  </span>
                </div>

                {!renewOnly && <>
                {/* OUR PROMISE Box matching Image 3 */}
                <div className="mt-6 rounded-2xl border border-[#FFE5D8] bg-[#FFF8F5] p-4 text-xs">
                  <div className="font-bold uppercase tracking-wider text-[#FF6026] text-[10px]">
                    OUR PROMISE
                  </div>
                  <p className="mt-1 text-[#5A5F6B] leading-relaxed">
                    If {studentFirstName} attends six of eight classes and cannot demonstrate a working project on Demo Day, contact us to request a refund.
                  </p>
                </div>

                </>}
                <label className="mt-4 flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={termsAccepted} onChange={event => setTermsAccepted(event.target.checked)} />
                  <span>I agree to the <Link href="/legal/terms" className="underline">enrollment terms</Link> and <Link href="/legal/child-safety" className="underline">child safety policy</Link>.</span>
                </label>
                {/* Pay Button */}
                {!renewOnly && unavailable && <button type="button" onClick={refresh}>Retry loading course</button>}
                {targetStudentId && coverage?.studentId !== targetStudentId && (
                  coverageFailure === targetStudentId
                    ? <button type="button" onClick={() => { setCoverageFailure(null); setCoverageAttempt(attempt => attempt + 1); }}>Retry checking plan status</button>
                    : <p role="status">Checking the learner’s subscription…</p>
                )}
                <button
                  type="submit"
                  form="checkout-parent-details"
                  disabled={isProcessing || !termsAccepted || (renewOnly ? !mayRenew : !live) ||
                    (!!studentIdParam && !targetStudent) || (!!targetStudentId && coverage?.studentId !== targetStudentId)}
                  className="mt-6 flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#FF6026] to-[#FF7A45] px-6 py-4 text-sm font-semibold text-white shadow-[0px_4px_16px_rgba(255,96,38,0.35)] transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] disabled:opacity-70 cursor-pointer"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Checking enrolment...
                    </>
                  ) : (
                    <>
                      {renewOnly ? `Renew for ${formatEnrollmentAmount(payTodayAmount)}` : alreadyCovered ? "Enrol with current plan" : `Pay ${formatEnrollmentAmount(payTodayAmount)} and enrol`}
                      <ArrowRight className="size-4" />
                    </>
                  )}
                </button>

                {errorMessage && (
                  <p className="mt-2 text-center text-xs text-red-600">
                    {errorMessage}
                  </p>
                )}
              </div>
            </aside>
          </div>
        </div>
      </main>
    </div>
  );
}
