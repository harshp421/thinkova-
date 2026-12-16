"use client";

import { useState, useEffect, Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Shield, ShieldCheck } from "lucide-react";
import { Logo } from "@/components/ui/Logo";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";
import { AuthRoleSwitcher, type AuthRole } from "@/components/auth/AuthRoleSwitcher";
import { safeAuthRedirect, portalDestination } from "@/lib/auth-redirect";
import { useAuth } from "@/lib/auth-context";

interface SignUpViewProps {
  initialRole?: AuthRole;
}

function SignUpForm({ initialRole }: SignUpViewProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const prefilledEmail = searchParams?.get("email") || "";
  const redirect = safeAuthRedirect(
    searchParams.get("redirectTo") || searchParams.get("redirect")
  );
  const { signup } = useAuth();

  const requested = searchParams.get("role");
  const resolvedRole: AuthRole = initialRole || (requested === "tutor" || requested === "admin" ? requested : "student");
  const isTutor = resolvedRole === "tutor";
  const isAdmin = resolvedRole === "admin";

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState(prefilledEmail);
  const [phone, setPhone] = useState("");
  const [whatsappUpdates, setWhatsappUpdates] = useState(true);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (prefilledEmail && !email) {
      setEmail(prefilledEmail);
    }
  }, [prefilledEmail, email]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAdmin) return;
    if (!fullName.trim()) {
      setErrorMessage(
        isAdmin
          ? "Please enter administrator full name."
          : isTutor
          ? "Please enter tutor's full name."
          : "Please enter parent's full name."
      );
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }
    const cleanPhone = phone.replace(/\D/g, "");
    if (cleanPhone.length < 10) {
      setErrorMessage("Please enter a valid 10-digit WhatsApp phone number.");
      return;
    }
    if (password.length < 6) {
      setErrorMessage("Password must be at least 6 characters.");
      return;
    }

    setErrorMessage(null);
    setIsLoading(true);

    const result = await signup({
      role: isTutor ? "tutor" : "student",
      fullName: fullName.trim(),
      email: email.trim().toLowerCase(),
      phone: cleanPhone,
      password,
      whatsappUpdates,
    });

    setIsLoading(false);

    if (result.success) {
      router.push(portalDestination(result.redirectTo, redirect));
    } else {
      setErrorMessage(result.error || "Signup could not be completed. Please try again.");
    }
  };

  const stepLabel = isAdmin
    ? "Administrator Portal"
    : isTutor
    ? "Tutor Onboarding"
    : "Step 1 of 2";

  const heading = isAdmin
    ? "Administrator access"
    : isTutor
    ? "Create a tutor account"
    : "Create a student account";

  const subtitle = isAdmin
    ? "Administrator accounts are issued internally. Contact ThinkOva operations for access."
    : isTutor
    ? "Register your tutor details. Your school cohorts will be linked once approved."
    : "Parents manage the account. You'll add your child on the next step.";

  const nameLabel = isAdmin
    ? "Administrator full name"
    : isTutor
    ? "Tutor's full name"
    : "Parent's full name";

  const namePlaceholder = isAdmin
    ? "e.g. Ananya Rao"
    : isTutor
    ? "e.g. Rohit Verma"
    : "e.g. Priya Sharma";

  const emailPlaceholder = isAdmin
    ? "admin@thinkova.ai"
    : isTutor
    ? "rohit.tutor@thinkova.ai"
    : "you@example.com";

  return (
    <div className="relative flex min-h-screen w-full flex-col lg:flex-row bg-[#F8F7F4] text-[#0B0C0F]">
      <LoadingSessionOverlay
        isOpen={isLoading}
        message={
          isAdmin
            ? "Creating your admin account..."
            : isTutor
            ? "Creating your tutor account..."
            : "Creating your student account..."
        }
        subMessage="Setting up safety guardrails and preparing your ThinkOva workspace."
      />

      {/* Left Column: Dark Photo Showcase */}
      <div className="relative flex w-full flex-col justify-between overflow-hidden bg-[#0B0C0F] p-8 sm:p-12 lg:w-1/2 lg:min-h-screen lg:p-16">
        <Image
          src="/images/auth-rover-girl.jpg"
          alt="Student holding robotics rover"
          fill
          priority
          sizes="(max-width: 1024px) 100vw, 50vw"
          className="object-cover opacity-60"
        />

        <div className="absolute inset-0 bg-gradient-to-t from-[#0B0C0F] via-[#0B0C0F]/50 to-transparent" />

        <div className="relative z-10">
          <Logo className="inline-block" />
        </div>

        <div className="relative z-10 max-w-[520px] pt-40 lg:pt-0">
          <h2 className="font-display text-[32px] sm:text-[40px] lg:text-[44px] font-normal leading-[1.1] tracking-[-0.025em] text-white">
            Don&apos;t just use technology.
            <br />
            Build with it.
          </h2>
          <p className="mt-4 text-sm sm:text-[15px] leading-[23px] text-white/80">
            Robotics, electronics, AI, games and design for Grades 5–11.
            <br />
            Live classes with a trained tutor. A real project every course.
          </p>
        </div>
      </div>

      {/* Right Column: Clean Signup Form */}
      <div className="flex w-full flex-col items-center justify-center p-6 sm:p-12 lg:w-1/2 lg:min-h-screen lg:p-16">
        <div className="w-full max-w-[420px]">
          <AuthRoleSwitcher
            activeMode="signup"
            activeRole={resolvedRole}
            redirectParam={redirect}
          />

          <div className="mt-8 text-[11px] font-bold uppercase tracking-wider text-[#FF6026]">
            {stepLabel}
          </div>

          <h1 className="mt-1.5 text-[32px] font-bold tracking-tight text-[#0B0C0F]">
            {heading}
          </h1>
          <p className="mt-1.5 text-sm leading-[22px] text-[#667085]">{subtitle}</p>

          {isTutor && (
            <div className="mt-4 flex items-center gap-2.5 rounded-2xl border border-indigo-200/80 bg-indigo-50/80 p-3.5 text-xs text-indigo-900 shadow-sm">
              <ShieldCheck className="size-4 shrink-0 text-indigo-600" />
              <span>
                <strong>Tutor verification:</strong> An administrator will review your application before you can sign in.
              </span>
            </div>
          )}

          {isAdmin && (
            <div className="mt-4 flex items-center gap-2.5 rounded-2xl border border-amber-200/80 bg-amber-50/80 p-3.5 text-xs text-amber-900 shadow-sm">
              <Shield className="size-4 shrink-0 text-amber-600" />
              <span>
                <strong>Admin approval required:</strong> Already have an administrator account?{" "}
                <Link href="/login-admin" className="font-bold underline">
                  Admin sign-in
                </Link>
              </span>
            </div>
          )}

          {errorMessage && (
            <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-medium text-red-700">
              {errorMessage}
            </div>
          )}

          {!isAdmin && <>
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="fullName" className="block text-xs font-semibold text-[#0B0C0F] mb-1.5">
                {nameLabel}
              </label>
              <input
                id="fullName"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder={namePlaceholder}
                required
                className="w-full rounded-xl border border-[#DCD8CF] bg-white px-4 py-3 text-sm text-[#0B0C0F] placeholder-[#8F94A0] shadow-sm outline-none transition focus:border-[#FF6026] focus:ring-2 focus:ring-[#FF6026]/15"
              />
            </div>

            <div>
              <label htmlFor="email" className="block text-xs font-semibold text-[#0B0C0F] mb-1.5">
                Email
              </label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={emailPlaceholder}
                required
                className="w-full rounded-xl border border-[#DCD8CF] bg-white px-4 py-3 text-sm text-[#0B0C0F] placeholder-[#8F94A0] shadow-sm outline-none transition focus:border-[#FF6026] focus:ring-2 focus:ring-[#FF6026]/15"
              />
            </div>

            <div>
              <label htmlFor="phone" className="block text-xs font-semibold text-[#0B0C0F] mb-1.5">
                WhatsApp Phone Number
              </label>
              <div className="relative flex items-center">
                <span className="absolute left-3.5 text-xs font-bold text-[#8F94A0] select-none">
                  +91
                </span>
                <input
                  id="phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="98765 43210"
                  required
                  className="w-full rounded-xl border border-[#DCD8CF] bg-white py-3 pl-12 pr-4 text-sm text-[#0B0C0F] placeholder-[#8F94A0] shadow-sm outline-none transition focus:border-[#FF6026] focus:ring-2 focus:ring-[#FF6026]/15"
                />
              </div>
              <p className="mt-1 text-[11px] text-[#8F94A0]">
                {isTutor || isAdmin
                  ? "Used for account alerts and cohort notifications."
                  : "We'll send your welcome orientation and child's weekly lab reports here."}
              </p>
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-semibold text-[#0B0C0F] mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  required
                  className="w-full rounded-xl border border-[#DCD8CF] bg-white px-4 py-3 pr-14 text-sm text-[#0B0C0F] placeholder-[#8F94A0] shadow-sm outline-none transition focus:border-[#FF6026] focus:ring-2 focus:ring-[#FF6026]/15"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#667085] hover:text-[#0B0C0F] transition"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </div>

            {!isAdmin && (
              <div className="flex items-center gap-2 pt-1">
                <input
                  id="waUpdates"
                  type="checkbox"
                  checked={whatsappUpdates}
                  onChange={(e) => setWhatsappUpdates(e.target.checked)}
                  className="size-4 rounded accent-[#FF6026]"
                />
                <label htmlFor="waUpdates" className="text-xs text-[#5A5F6B] cursor-pointer">
                  {isTutor
                    ? "Send my tutor application confirmation on WhatsApp"
                    : "Send welcome guide & child reports on WhatsApp"}
                </label>
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-2xl bg-[#FF6026] py-3.5 px-6 text-sm font-semibold text-white shadow-[0_4px_16px_rgba(255,96,38,0.28)] transition hover:bg-[#E8531C] active:scale-[0.99] disabled:opacity-60"
            >
              {isLoading ? (
                <>
                  <Loader2 className="size-4 animate-spin text-white" />
                  Creating account...
                </>
              ) : (
                "Create account →"
              )}
            </button>
          </form>

          <p className="mt-8 text-center text-xs leading-[18px] text-[#8F94A0]">
            By creating an account you agree to the{" "}
            <Link href="/legal/terms" className="underline hover:text-[#0B0C0F]">
              Terms of service
            </Link>{" "}
            and{" "}
            <Link href="/legal/privacy" className="underline hover:text-[#0B0C0F]">
              Privacy policy
            </Link>
            .
          </p>
          </>}
        </div>
      </div>
    </div>
  );
}

export function SignUpView({ initialRole }: SignUpViewProps) {
  return (
    <Suspense
      fallback={
        <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F8F7F4]">
          <LoadingSessionOverlay isOpen={true} />
        </div>
      }
    >
      <SignUpForm initialRole={initialRole} />
    </Suspense>
  );
}
