"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Check } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { portalDestination } from "@/lib/auth-redirect";
import css from "./TutorAccess.module.css";

export function TutorAccess({ invite = false, redirect }: { invite?: boolean; redirect?: string | null }) {
  const { login } = useAuth();
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [reset, setReset] = useState(false);
  const [sent, setSent] = useState(false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [linked, setLinked] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [availability, setAvailability] = useState("");
  useEffect(() => {
    if (!invite) return;
    const token = new URLSearchParams(location.hash.slice(1)).get("invite");
    if (token) {
      setCode(token);
      setLinked(true);
      history.replaceState(null, "", location.pathname + location.search);
    }
  }, [invite]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (invite && step === 1) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return setError("Enter the invitation code supplied by management.");
      if (password !== password.trim()) return setError("Remove spaces at the start or end of the password.");
      setStep(2);
      return;
    }
    setBusy(true);
    try {
      if (reset || (invite && step === 2)) {
        const response = await fetch(reset ? "/api/auth/forgot-password" : "/api/auth/tutor-invite", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            reset
              ? { email, portal: "tutor" }
              : { code, email, fullName, password, subject, availability, accepted: true },
          ),
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error || "Please try again.");
        if (reset) setSent(true);
        else {
          setCode("");
          setStep(3);
        }
        return;
      }
      const result = await login(email.trim(), password, "tutor");
      if (!result.success) throw Error(result.error || "Please check your credentials.");
      setPassword("");
      router.replace(portalDestination(result.redirectTo, redirect ?? null));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" className={css.screen}>
      <aside className={css.brand}>
        <Image
          alt=""
          priority
          fill
          sizes="(max-width: 760px) 100vw, 47vw"
          className={css.photo}
          src={
            invite && step !== 3 ? "/images/tutor/6623b3514e90dc15.png" : "/images/tutor/6492dc08da3f6834.png"
          }
        />
        <Link href="/" className={css.logo}>
          <Image alt="" width={40} height={39} src="/images/tutor/27da8b4254d51627.svg" />
          <Image alt="Thinkova" width={108} height={21} src="/images/tutor/71fa3dd5240bb025.svg" />
        </Link>
        <div>
          <h2>
            Teach what you love.
            <br />
            See it built.
          </h2>
          <p>
            Live classes, doubts and real projects
            <br />
            for Grades 5–11.
          </p>
        </div>
      </aside>
      <form className={css.form} onSubmit={submit}>
        {!reset && step !== 3 && (
          <nav>
            <Link aria-current={!invite ? "page" : undefined} href="/login-tutor">
              Log in
            </Link>
            <Link aria-current={invite ? "page" : undefined} href="/signup-tutor">
              Invite
            </Link>
          </nav>
        )}
        {step === 3 && <Check className="rounded-full bg-[#ffe3d4] p-4 text-orange-600" size={64} />}
        {invite && (
          <small>
            STEP {step} OF 3{step === 3 ? " · DONE" : ""}
          </small>
        )}
        <header>
          <h1>
            {reset
              ? "Forgot password"
              : !invite
                ? "Welcome back, tutor"
                : step === 1
                  ? "Set up your tutor account"
                  : step === 2
                    ? "Your teaching profile"
                    : "You are all set, " + fullName.trim().split(" ")[0]}
          </h1>
          <p>
            {reset
              ? sent
                ? "If a tutor account exists, check your inbox for a reset link."
                : "Enter your tutor email to receive a password reset link."
              : !invite
                ? "Log in with the email your Thinkova invite was sent to."
                : step === 1
                  ? "Thinkova invited you. Use the name and email from your invite."
                  : step === 2
                    ? "Tell management what you teach and when you are available."
                    : "Your account is ready. Management can now assign your first batches."}
          </p>
        </header>
        {step === 1 && !sent && (
          <>
            {invite && !linked && (
              <label>
                Invitation code
                <input
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.trim())}
                  placeholder="Ask management for your invitation"
                />
              </label>
            )}
            {invite && (
              <label>
                Full name
                <input
                  required
                  minLength={2}
                  maxLength={100}
                  autoComplete="name"
                  placeholder="e.g. Ananya Sharma"
                  value={fullName}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            <label>
              Email
              <input
                type="email"
                required
                autoComplete="username"
                placeholder="you@school.in"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {!reset && (
              <div>
                <label>
                  Password
                  <span>
                    <input
                      type={show ? "text" : "password"}
                      autoComplete={invite ? "new-password" : "current-password"}
                      required
                      minLength={invite ? 8 : 1}
                      maxLength={invite ? 128 : undefined}
                      placeholder={invite ? "At least 8 characters" : "Enter your password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button type="button" onClick={() => setShow(!show)}>
                      {show ? "Hide" : "Show"}
                    </button>
                  </span>
                </label>
                {!invite && (
                  <button
                    type="button"
                    className="float-right mt-2"
                    onClick={() => {
                      setReset(true);
                      setError("");
                    }}
                  >
                    Forgot password?
                  </button>
                )}
              </div>
            )}
          </>
        )}
        {step === 2 && (
          <>
            <label>
              Teaching subject
              <input
                required
                minLength={2}
                maxLength={100}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="e.g. Robotics"
              />
            </label>
            <label>
              Availability
              <input
                required
                minLength={2}
                maxLength={250}
                value={availability}
                onChange={(e) => setAvailability(e.target.value)}
                placeholder="e.g. Mondays, 4–6 PM IST"
              />
            </label>
            <label className="flex items-center gap-2">
              <input required type="checkbox" />I accept the tutor agreement supplied by management.
            </label>
            <button
              type="button"
              onClick={() => {
                setStep(1);
                setError("");
              }}
            >
              Back to account details
            </button>
          </>
        )}
        {step === 3 && (
          <div className="space-y-4 rounded-2xl bg-white p-6">
            <p>Teaching profile · {subject}</p>
            <p>Availability · {availability}</p>
            <p>✓ Tutor agreement accepted</p>
          </div>
        )}
        {error && (
          <p role="alert" className="text-red-800">
            {error}
          </p>
        )}
        {!sent && (
          <button className={css.primary} disabled={busy}>
            {busy
              ? "Please wait…"
              : reset
                ? "Send reset link"
                : !invite
                  ? "Log in"
                  : step === 1
                    ? "Continue"
                    : step === 2
                      ? "Finish setup"
                      : "Go to dashboard"}
            <ArrowRight size={18} />
          </button>
        )}
        {reset ? (
          <button
            type="button"
            onClick={() => {
              setReset(false);
              setSent(false);
              setError("");
            }}
          >
            Back to log in
          </button>
        ) : step === 1 ? (
          <>
            <div className={css.or}>or</div>
            <button
              disabled
              type="button"
              className={css.google}
              title="Google sign-in is unavailable. Use your tutor email and password."
            >
              Continue with Google
            </button>
            <footer>
              {invite ? (
                <>
                  Already have credentials? <Link href="/login-tutor">Log in</Link>
                </>
              ) : (
                <>
                  Got an invite? <Link href="/signup-tutor">Set up your tutor account</Link>
                </>
              )}
            </footer>
          </>
        ) : step === 3 ? (
          <Link href="/login-tutor">Return to log in</Link>
        ) : null}
      </form>
    </main>
  );
}
