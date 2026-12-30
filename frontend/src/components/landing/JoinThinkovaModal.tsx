"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth-context";

export type LandingCourseKey = "ai" | "iot" | "rob";
export type LandingPlanKey = "y" | "m";

type ModalStep = "form" | "pay" | "failed" | "done";

interface JoinThinkovaModalProps {
  open: boolean;
  initialCourse: LandingCourseKey;
  initialPlan: LandingPlanKey;
  onClose: () => void;
  onPlanSync?: (plan: LandingPlanKey) => void;
}

interface FieldErrors {
  studentName?: string;
  grade?: string;
  phone?: string;
  email?: string;
  password?: string;
  consent?: string;
}

const COURSE_NAMES: Record<LandingCourseKey, string> = {
  ai: "AI",
  iot: "IoT",
  rob: "Robotics",
};

const FIRST_LESSON: Record<
  LandingCourseKey,
  { title: string; minutes: number; game: string }
> = {
  ai: { title: "What is AI?", minutes: 15, game: "Mystery Machine" },
  iot: { title: "What makes a thing smart?", minutes: 15, game: "Smart Swap" },
  rob: { title: "What is a robot?", minutes: 15, game: "Inside the Robot's Head" },
};

const PLAN_LABELS: Record<LandingPlanKey, string> = {
  y: "Yearly plan",
  m: "Monthly plan",
};

const PLAN_PRICES: Record<LandingPlanKey, string> = {
  y: "₹2,999",
  m: "₹349",
};

function cleanIndianPhone(value: string): string {
  return value.replace(/[\s-]/g, "").replace(/^(\+91|91(?=\d{10}$)|0)/, "");
}

function isValidIndianMobile(value: string): boolean {
  return /^[6-9]\d{9}$/.test(cleanIndianPhone(value));
}

function mapCourseToTrack(course: LandingCourseKey): string {
  if (course === "iot") return "electronics";
  if (course === "rob") return "robotics";
  return "ai";
}

export function JoinThinkovaModal({
  open,
  initialCourse,
  initialPlan,
  onClose,
  onPlanSync,
}: JoinThinkovaModalProps) {
  const { signup, addStudent } = useAuth();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const paymentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [step, setStep] = useState<ModalStep>("form");
  const [studentName, setStudentName] = useState("");
  const [grade, setGrade] = useState("");
  const [course, setCourse] = useState<LandingCourseKey>(initialCourse);
  const [plan, setPlan] = useState<LandingPlanKey>(initialPlan);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [checkingResult, setCheckingResult] = useState<"ok" | "fail" | null>(null);

  // Track created email so clicking "Change details" doesn't re-hit duplicate 409
  const [createdEmail, setCreatedEmail] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (paymentTimerRef.current) clearTimeout(paymentTimerRef.current);
    };
  }, []);

  // Sync course & plan whenever the dialog opens from a different trigger
  useEffect(() => {
    if (!open) return;
    if (paymentTimerRef.current) {
      clearTimeout(paymentTimerRef.current);
      paymentTimerRef.current = null;
    }
    setCourse(initialCourse);
    setPlan(initialPlan);
    setStep("form");
    setServerError("");
    setCheckingResult(null);
    setErrors({});
  }, [open, initialCourse, initialPlan]);

  // Open/close native <dialog>
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;

    if (open) {
      if (!dlg.open) {
        dlg.showModal();
      }
      dlg.scrollTop = 0;
      const focusTarget = step === "form" ? firstInputRef.current : headingRef.current;
      requestAnimationFrame(() => focusTarget?.focus());
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open, step]);

  const clearFieldError = (field: keyof FieldErrors) => {
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
    if (serverError) setServerError("");
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    const nextErrors: FieldErrors = {};
    const trimmedName = studentName.trim();
    const numericGrade = Number(grade);
    const cleanedPhone = cleanIndianPhone(phone);
    const trimmedEmail = email.trim().toLowerCase();

    if (trimmedName.length < 2) {
      nextErrors.studentName = "Enter the student’s first name.";
    }
    if (!Number.isInteger(numericGrade) || numericGrade < 5 || numericGrade > 11) {
      nextErrors.grade = "Choose a grade.";
    }
    if (!isValidIndianMobile(phone)) {
      nextErrors.phone = "Enter a 10-digit mobile number.";
    }
    if (!/^\S+@\S+\.\S{2,}$/.test(trimmedEmail)) {
      nextErrors.email = "Enter an email like name@example.com.";
    }
    if (password.length < 6) {
      nextErrors.password = "Password must be at least 6 characters.";
    }
    if (!consent) {
      nextErrors.consent = "A parent or guardian needs to agree first.";
    }

    setErrors(nextErrors);
    setServerError("");

    const firstInvalid = Object.keys(nextErrors)[0] as keyof FieldErrors | undefined;
    if (firstInvalid) {
      const idMap: Record<keyof FieldErrors, string> = {
        studentName: "j1",
        grade: "j2",
        phone: "j5",
        email: "j6",
        password: "j8",
        consent: "j7",
      };
      document.getElementById(idMap[firstInvalid])?.focus();
      return;
    }

    // If this exact email was already signed up during this modal session, jump straight to Check and pay
    if (createdEmail === trimmedEmail) {
      onPlanSync?.(plan);
      setStep("pay");
      if (dialogRef.current) dialogRef.current.scrollTop = 0;
      return;
    }

    setIsSubmitting(true);
    try {
      const courseLabel = COURSE_NAMES[course];
      const signupResult = await signup({
        role: "student",
        fullName: trimmedName,
        email: trimmedEmail,
        phone: cleanedPhone,
        password,
        whatsappUpdates: true,
        studentName: trimmedName,
        courseName: courseLabel,
      });

      if (!signupResult.success) {
        setServerError(signupResult.error || "Could not create your account. Please try again.");
        return;
      }

      setCreatedEmail(trimmedEmail);
      onPlanSync?.(plan);

      await addStudent({
        fullName: trimmedName,
        currentGrade: numericGrade,
        schoolName: "",
        preferredTrack: mapCourseToTrack(course),
      });

      setStep("pay");
      if (dialogRef.current) dialogRef.current.scrollTop = 0;
    } catch {
      setServerError("Something went wrong. Please check your connection and try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const runPaymentOutcome = (outcome: "ok" | "fail") => {
    if (checkingResult) return;
    setCheckingResult(outcome);
    paymentTimerRef.current = setTimeout(() => {
      paymentTimerRef.current = null;
      setCheckingResult(null);
      setStep(outcome === "ok" ? "done" : "failed");
      if (dialogRef.current) dialogRef.current.scrollTop = 0;
    }, 1000);
  };

  const firstLesson = FIRST_LESSON[course];

  return (
    <dialog
      id="dlg"
      ref={dialogRef}
      aria-labelledby="dt"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="dwrap" id="dw">
        <button type="button" className="x" data-x onClick={onClose}>
          Close
        </button>

        {step === "form" && (
          <>
            <h2 id="dt">Join Thinkova</h2>
            <p>A parent or guardian fills this in with the student.</p>

            {serverError && (
              <div className="join-error" role="alert">
                <span>{serverError}</span>
                {serverError.toLowerCase().includes("already exists") && (
                  <>
                    {" "}
                    <Link href="/login">Log in instead →</Link>
                  </>
                )}
              </div>
            )}

            <form id="jf" onSubmit={handleSubmit} noValidate>
              <div className="f">
                <label htmlFor="j1">Student’s first name</label>
                <input
                  ref={firstInputRef}
                  id="j1"
                  autoComplete="off"
                  value={studentName}
                  onChange={(e) => {
                    setStudentName(e.target.value);
                    clearFieldError("studentName");
                  }}
                  aria-invalid={Boolean(errors.studentName) || undefined}
                  aria-describedby={errors.studentName ? "j1-e" : undefined}
                />
                {errors.studentName && (
                  <p className="er" id="j1-e">
                    {errors.studentName}
                  </p>
                )}
              </div>

              <div className="f">
                <label htmlFor="j2">Grade</label>
                <select
                  id="j2"
                  value={grade}
                  onChange={(e) => {
                    setGrade(e.target.value);
                    clearFieldError("grade");
                  }}
                  aria-invalid={Boolean(errors.grade) || undefined}
                  aria-describedby={errors.grade ? "j2-e" : undefined}
                >
                  <option value="">Choose</option>
                  {[5, 6, 7, 8, 9, 10, 11].map((g) => (
                    <option key={g} value={String(g)}>
                      {g}
                    </option>
                  ))}
                </select>
                {errors.grade && (
                  <p className="er" id="j2-e">
                    {errors.grade}
                  </p>
                )}
              </div>

              <div className="f">
                <label htmlFor="j3">First course</label>
                <select
                  id="j3"
                  value={course}
                  onChange={(e) => setCourse(e.target.value as LandingCourseKey)}
                >
                  <option value="ai">AI</option>
                  <option value="iot">IoT</option>
                  <option value="rob">Robotics</option>
                </select>
              </div>

              <div className="f">
                <label htmlFor="j4">Plan</label>
                <select
                  id="j4"
                  value={plan}
                  onChange={(e) => setPlan(e.target.value as LandingPlanKey)}
                >
                  <option value="y">Yearly, ₹2,999</option>
                  <option value="m">Monthly, ₹349</option>
                </select>
              </div>

              <div className="f">
                <label htmlFor="j5">Parent’s mobile number</label>
                <input
                  id="j5"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    clearFieldError("phone");
                  }}
                  aria-invalid={Boolean(errors.phone) || undefined}
                  aria-describedby={errors.phone ? "j5-e" : undefined}
                />
                {errors.phone && (
                  <p className="er" id="j5-e">
                    {errors.phone}
                  </p>
                )}
              </div>

              <div className="f">
                <label htmlFor="j6">Parent’s email</label>
                <input
                  id="j6"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    clearFieldError("email");
                  }}
                  aria-invalid={Boolean(errors.email) || undefined}
                  aria-describedby={errors.email ? "j6-e" : undefined}
                />
                {errors.email && (
                  <p className="er" id="j6-e">
                    {errors.email}
                  </p>
                )}
              </div>

              <div className="f wide">
                <label htmlFor="j8">Password</label>
                <div className="pw-wrap">
                  <input
                    id="j8"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="At least 6 characters"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearFieldError("password");
                    }}
                    aria-invalid={Boolean(errors.password) || undefined}
                    aria-describedby={errors.password ? "j8-e" : undefined}
                  />
                  <button
                    type="button"
                    className="pw-toggle"
                    onClick={() => setShowPassword((prev) => !prev)}
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
                {errors.password && (
                  <p className="er" id="j8-e">
                    {errors.password}
                  </p>
                )}
              </div>

              <label className="ck wide">
                <input
                  type="checkbox"
                  id="j7"
                  checked={consent}
                  onChange={(e) => {
                    setConsent(e.target.checked);
                    clearFieldError("consent");
                  }}
                  aria-invalid={Boolean(errors.consent) || undefined}
                  aria-describedby={errors.consent ? "j7-e" : undefined}
                />
                <span>
                  I’m the student’s parent or guardian, and I agree to Thinkova creating their account.
                </span>
                {errors.consent && (
                  <p className="er" id="j7-e">
                    {errors.consent}
                  </p>
                )}
              </label>

              <button type="submit" className="b wide" disabled={isSubmitting}>
                {isSubmitting ? "Creating account…" : "Continue to payment"}
              </button>
            </form>
          </>
        )}

        {step === "pay" && (
          <>
            <h2 id="dt" ref={headingRef} tabIndex={-1}>
              Check and pay
            </h2>
            <div className="bill">
              <div>
                <span>
                  {studentName.trim()}, Grade {grade}
                </span>
                <span>Starts with {COURSE_NAMES[course]}</span>
              </div>
              <div>
                <span>{PLAN_LABELS[plan]}</span>
                <span>18% GST included</span>
              </div>
              <div className="t">
                <span>To pay today</span>
                <span>{PLAN_PRICES[plan]}</span>
              </div>
            </div>
            <p>The plan opens every course and doesn’t renew by itself.</p>
            <div className="note">
              Prototype: no money moves here. Choose which result you want to see.
            </div>
            <div className="acts">
              <button
                type="button"
                className="b"
                disabled={checkingResult !== null}
                onClick={() => runPaymentOutcome("ok")}
              >
                {checkingResult === "ok" ? "Checking payment" : "Payment goes through"}
              </button>
              <button
                type="button"
                className="b line"
                disabled={checkingResult !== null}
                onClick={() => runPaymentOutcome("fail")}
              >
                {checkingResult === "fail" ? "Checking payment" : "Payment fails"}
              </button>
              <button
                type="button"
                className="b line"
                disabled={checkingResult !== null}
                onClick={() => setStep("form")}
              >
                Change details
              </button>
            </div>
          </>
        )}

        {step === "failed" && (
          <>
            <h2 id="dt" ref={headingRef} tabIndex={-1}>
              The payment didn’t go through
            </h2>
            <p>
              You haven’t been given access yet, and your details are saved. If your bank shows the
              money as taken, send us a message before you pay again.
            </p>
            <div className="acts" style={{ marginTop: 24 }}>
              <button type="button" className="b" onClick={() => setStep("pay")}>
                Try payment again
              </button>
              <a
                className="b line"
                href="https://wa.me/919606626152"
                target="_blank"
                rel="noopener noreferrer"
              >
                Message us on WhatsApp
              </a>
            </div>
          </>
        )}

        {step === "done" && (
          <>
            <div className="okk" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h2 id="dt" ref={headingRef} tabIndex={-1}>
              You’re in, {studentName.trim()}
            </h2>
            <p>
              Your first lesson is “{firstLesson.title}”. It takes about {firstLesson.minutes}{" "}
              minutes, and the game is {firstLesson.game}.
            </p>
            <p style={{ marginTop: 12 }}>
              We’d email the receipt to {email.trim().toLowerCase()}.
            </p>
            <div className="acts" style={{ marginTop: 24 }}>
              <button type="button" className="b" onClick={onClose}>
                Back to the site
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
