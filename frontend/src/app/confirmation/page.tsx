"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, Calendar, ArrowRight, Download, Sparkles, AlertCircle, RefreshCw } from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { useAuth } from "@/lib/auth-context";
import { checkoutParentSignIn } from "@/lib/auth-redirect";
import { getCourseById } from "@shared/data/tracks";
import { isSubscriptionPlan } from "@shared/lib/subscription-pricing";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";

export default function ConfirmationPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const [receipt, setReceipt] = useState<{ courseId: string; studentName: string; studentId?: string; subscriptionPlan?: string; schoolName?: string; enrollmentId?:string; orderType?:string; courseTitle?:string; batchCode?:string; batchStartDate?:string } | null>(null);

  const courseId = searchParams.get("courseId") || "robotics-starter";
  const course = getCourseById(receipt?.courseId || courseId);
  const retryParams = new URLSearchParams({ courseId: receipt?.courseId || course.id });
  const retryStudent = receipt?.studentId || searchParams.get("studentId");
  const retryPlan = receipt?.subscriptionPlan || searchParams.get("plan");
  if (retryStudent) retryParams.set("studentId", retryStudent);
  const isRenewal = searchParams.get("renew") === "1";
  if (isRenewal) retryParams.set("renew", "1");
  if (isSubscriptionPlan(retryPlan)) retryParams.set("enrolPlan", retryPlan);

  const orderId = searchParams.get("order_id") || searchParams.get("orderId");
  const studentName = receipt?.studentName || user?.fullName || "Learner";
  const studentFirstName = studentName.split(" ")[0];
  const parentEmail = user?.email || "your registered email";


  const [isVerifying, setIsVerifying] = useState(Boolean(orderId));
  const [isPaidVerified, setIsPaidVerified] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [paidDisplay, setPaidDisplay] = useState(
    ""
  );

  const [statusCheck, setStatusCheck] = useState(0);
  const [signInRequired, setSignInRequired] = useState(false);
  const [paymentPending, setPaymentPending] = useState(Boolean(orderId));
  useEffect(() => {
    if (!orderId) {
      setIsVerifying(false);
      setPaymentPending(false);
      setVerificationError("No payment order reference was provided.");
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let checks = 0;
    setIsPaidVerified(false);
    setIsVerifying(true);
    setVerificationError(null);
    setSignInRequired(false);
    async function check(id: string) {
      try {
        const response = await fetch("/api/cashfree/order?orderId=" + encodeURIComponent(id), {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
          cache: "no-store",
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setSignInRequired(true);
          setPaymentPending(true);
          setVerificationError("Sign in with the parent account used for this checkout.");
          return;
        }
        if (!response.ok) throw Error(data.error || "Unable to check your payment.");
        setReceipt(data);
        if (data.isPaid) {
          setIsPaidVerified(true);
          setPaymentPending(false);
          setPaidDisplay(Number(data.amount).toLocaleString("en-IN"));
          return;
        }
        const pending = data.dbStatus !== "FAILED" && data.dbStatus !== "EXPIRED";
        setPaymentPending(pending);
        setVerificationError(pending
          ? "Your payment is awaiting confirmation. If you were debited, check the status before attempting another payment."
          : "The order has closed. Check the status again if your account was debited.");
        if (pending && ++checks < 5) timer = setTimeout(() => void check(id), 6000);
      } catch (err) {
        if (!controller.signal.aborted) {
          setPaymentPending(true);
          setVerificationError(err instanceof Error ? err.message : "Unable to check your payment.");
        }
      } finally {
        if (!controller.signal.aborted) setIsVerifying(false);
      }
    }
    void check(orderId);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [orderId, statusCheck]);

  const handleDownloadInvoice = () => {
    alert("Downloading official tax invoice PDF for " + studentName + "...");
  };

  const handleAddToCalendar = () => {
    router.push("/home");
  };

  if (isVerifying) {
    return (
      <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F4F3EE]">
        <LoadingSessionOverlay
          isOpen={true}
          message="Verifying payment confirmation with Cashfree..."
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-full bg-[#F9F8F5] text-[#0B0C0F] selection:bg-[#FF6026] selection:text-white">
      {/* Shared Dark Sidebar */}
      <AppSidebar activeItem="explore" />

      {/* Main Confirmation Container */}
      <div className="flex-1 min-w-0 flex flex-col items-center justify-center p-6 sm:p-10 lg:p-12 overflow-y-auto">
        {!isPaidVerified ? (
          /* Payment Not Completed / Verification Notice */
          <div className="w-full max-w-[560px] rounded-[32px] border border-[#FFE0D0] bg-white p-8 sm:p-10 shadow-lg text-center">
            <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-amber-500 text-white shadow-[0_8px_20px_rgba(245,158,11,0.3)]">
              <AlertCircle className="size-7 stroke-[2.5]" />
            </div>

            <h1 className="mt-6 font-display text-[26px] sm:text-[30px] font-bold tracking-tight text-[#0B0C0F]">
              {paymentPending ? "Payment pending" : "Payment incomplete"}
            </h1>
            <p className="mt-2 text-xs sm:text-sm text-[#667085] leading-relaxed">
              {verificationError || "We could not find a completed payment for this enrollment session."}
            </p>

            <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
              {signInRequired && (
                <Link className="font-semibold underline" href={checkoutParentSignIn("/confirmation?" + searchParams)}>
                  Sign in as a parent
                </Link>
              )}
              {!paymentPending && <button
                type="button"
                onClick={() => router.push(receipt?.orderType === "INSTALLMENT_2" && receipt.enrollmentId ? "/parent/payments?enrollmentId=" + encodeURIComponent(receipt.enrollmentId) : "/checkout?" + retryParams)}
                className="flex w-full sm:w-1/2 items-center justify-center gap-2 rounded-2xl bg-[#FF6026] py-3.5 px-5 text-xs sm:text-sm font-semibold text-white shadow-[0_4px_16px_rgba(255,96,38,0.35)] transition hover:bg-[#E8531C] active:scale-[0.99] cursor-pointer"
              >
                <span>Retry Payment</span>
                <ArrowRight className="size-4" />
              </button>}

              {orderId && !signInRequired && (
                <button
                  type="button"
                  onClick={() => setStatusCheck(check => check + 1)}
                  className="flex w-full sm:w-1/2 items-center justify-center gap-2 rounded-2xl border border-[#DCD8CF] bg-white py-3.5 px-5 text-xs sm:text-sm font-semibold text-[#0B0C0F] shadow-sm transition hover:bg-[#F2EFE9] active:scale-[0.99] cursor-pointer"
                >
                  <RefreshCw className="size-4 text-[#8F94A0]" />
                  <span>Check Status Again</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          /* Enrolment Verified Success */
          <div className="w-full max-w-[560px] rounded-[32px] border border-[#EAE6DE] bg-white p-8 sm:p-10 shadow-lg text-center">
            {/* Green Checkmark Badge matching Image 5 */}
            <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-[#10B981] text-white shadow-[0_8px_20px_rgba(16,185,129,0.3)]">
              <Check className="size-7 stroke-[3]" />
            </div>

            {/* Heading */}
            <h1 className="mt-6 font-display text-[28px] sm:text-[34px] font-bold tracking-tight text-[#0B0C0F]">
              {receipt?.orderType === "INSTALLMENT_2" ? "Second installment paid" : isRenewal ? "Subscription renewed" : studentFirstName + " is enrolled"}
            </h1>
            <p className="mt-2 text-xs sm:text-sm text-[#667085]">
              Enrollment confirmation for{" "}
              <span className="font-semibold text-[#0B0C0F]">{parentEmail}</span> and WhatsApp.
            </p>

            {/* Grey Receipt Details Box matching Image 5 */}
            <div className="mt-6 rounded-2xl bg-[#F9F8F5] p-5 text-xs sm:text-sm text-left border border-[#F0ECE1] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[#8F94A0]">Course</span>
                <span className="font-bold text-[#0B0C0F]">{receipt?.courseTitle || course.title}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#8F94A0]">Batch</span>
                <span className="font-bold text-[#0B0C0F]">{receipt?.batchCode || "See your schedule"}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#8F94A0]">School</span>
                <span className="font-bold text-[#0B0C0F]">
                  {receipt?.schoolName || "Your school"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#8F94A0]">Paid</span>
                <span className="font-bold text-[#0B0C0F]">₹{paidDisplay}</span>
              </div>
            </div>

            {/* What happens next */}
            <div className="mt-8 text-left">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#0B0C0F]">
                What happens next
              </h2>

              <div className="mt-4 space-y-3.5">
                <div className="flex items-start gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#FFF2EB] text-xs font-bold text-[#FF6026]">
                    1
                  </span>
                  <p className="text-xs sm:text-sm text-[#0B0C0F] pt-0.5">
                    Check the course schedule and any materials you need
                  </p>
                </div>

                <div className="flex items-start gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#FFF2EB] text-xs font-bold text-[#FF6026]">
                    2
                  </span>
                  <p className="text-xs sm:text-sm text-[#0B0C0F] pt-0.5">
                    Join class 10 minutes early to test your mic
                  </p>
                </div>

                <div className="flex items-start gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#FFF2EB] text-xs font-bold text-[#FF6026]">
                    3
                  </span>
                  <p className="text-xs sm:text-sm text-[#0B0C0F] pt-0.5">
                    Your first build task opens after class
                  </p>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="mt-8 flex flex-col sm:flex-row items-center gap-3">
              <button
                type="button"
                onClick={() => router.push(receipt?.studentId
                  ? `/learning/${encodeURIComponent(receipt.studentId)}?${new URLSearchParams({ courseId: receipt.courseId })}`
                  : "/learning")}
                className="flex w-full sm:w-1/2 items-center justify-center gap-2 rounded-2xl bg-[#FF6026] py-3.5 px-5 text-xs sm:text-sm font-semibold text-white shadow-[0_4px_16px_rgba(255,96,38,0.35)] transition hover:bg-[#E8531C] active:scale-[0.99] cursor-pointer"
              >
                <span>Go to My learning</span>
                <ArrowRight className="size-4" />
              </button>

              <button
                type="button"
                onClick={handleAddToCalendar}
                className="flex w-full sm:w-1/2 items-center justify-center gap-2 rounded-2xl border border-[#DCD8CF] bg-white py-3.5 px-5 text-xs sm:text-sm font-semibold text-[#0B0C0F] shadow-sm transition hover:bg-[#F2EFE9] active:scale-[0.99] cursor-pointer"
              >
                <Calendar className="size-4 text-[#8F94A0]" />
                <span>Add class to calendar</span>
              </button>
            </div>

            {/* Invoice PDF Link */}
            <div className="mt-6 text-center">
              <button
                type="button"
                onClick={handleDownloadInvoice}
                className="text-xs font-semibold text-[#FF6026] hover:underline"
              >
                Download invoice (PDF)
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

