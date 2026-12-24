"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import base from "./TutorAccess.module.css";
import { portalDestination } from "@/lib/auth-redirect";
import { notifySessionChange } from "@/lib/session-change";
import css from "./AdminAccess.module.css";

type Step = "login" | "invite" | "verify" | "request";

export function AdminAccess({ redirect }: { redirect: string | null }) {
  const [step, setStep] = useState<Step>("login");
  const [invite, setInvite] = useState("");
  const [visible, show] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState("");
  const [masked, mask] = useState("");
  const [deadline, expire] = useState(0);
  const [left, tick] = useState(0);

  useEffect(() => {
    const token = new URLSearchParams(location.hash.slice(1)).get("invite");
    if (token) {
      setInvite(token);
      setStep("invite");
      history.replaceState(history.state, "", location.pathname + location.search);
    }
  }, []);
  useEffect(() => {
    if (step !== "verify") return;
    const timer = window.setInterval(() => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      tick(seconds);
      if (!seconds) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [deadline, step]);

  function change(next: Step) {
    setStep(next);
    notify("");
    show(false);
  }
  async function submit(fields: FormData, resend = false) {
    setBusy(true);
    notify("");
    try {
      const action = resend ? "resend" : step === "invite" ? "accept" : step;
      const data = {
        ...Object.fromEntries(fields),
        action,
        portal: "admin",
        token: action === "accept" ? invite : undefined,
        code: action === "verify" ? String(fields.get("code")).replace(/\s/g, "") : undefined,
      };
      const response = await fetch(step === "login" ? "/api/auth/login" : "/api/auth/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Please try again.");
      if (result.verificationRequired) {
        mask(result.email);
        expire(Date.now() + result.expiresIn * 1000);
        tick(result.expiresIn);
        change("verify");
        if (resend) notify("A new code was sent. The original deadline still applies.");
      } else if (step === "request") {
        change("login");
        notify("Request sent to Thinkova management. Check your email for an invitation after approval.");
      } else if ((step === "verify" || step === "login") && result.success) {
        try {
          notifySessionChange();
        } catch {
          /* Navigation still reloads the session when browser storage is disabled. */
        }
        location.assign(portalDestination("/admin", redirect));
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }
  const setup = step === "invite",
    verify = step === "verify",
    request = step === "request";
  const photo = verify
    ? "/images/admin-verify.png"
    : setup
      ? "/images/admin-invite.png"
      : "/images/admin-login.png";
  return (
    <main id="main" className={base.screen + " " + css.screen} data-step={step}>
      <aside className={base.brand}>
        <Image src={photo} fill priority unoptimized sizes="43vw" alt="" className={css.photo} />
        <Link href="/" className={base.logo}>
          <Image alt="" width={40} height={39} src="/images/tutor/27da8b4254d51627.svg" />
          <Image alt="Thinkova" width={108} height={21} src="/images/tutor/71fa3dd5240bb025.svg" />
        </Link>
        <div>
          <h2>
            Run Thinkova,
            <br />
            smoothly.
          </h2>
          <p>
            Tutors, batches and learners,
            <br />
            all in one place.
          </p>
        </div>
      </aside>
      <form
        key={step}
        method="post"
        className={base.form}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(new FormData(e.currentTarget));
        }}
      >
        <nav>
          {(["login", "invite"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              disabled={busy}
              aria-pressed={tab === (setup || request ? "invite" : "login")}
              onClick={() => change(tab)}
            >
              {tab === "login" ? "Log in" : "Invite"}
            </button>
          ))}
        </nav>
        <header>
          {setup && <small>STEP 1 OF 3</small>}
          <h1>
            {verify
              ? "Verify it is you"
              : setup
                ? "Set up your admin account"
                : request
                  ? "Request admin access"
                  : "Admin Log in"}
          </h1>
          <p>
            {verify
              ? "Enter the 6-digit code sent to your work email."
              : setup
                ? "You were invited as an admin. Use the email from your invite."
                : request
                  ? "Thinkova management will review your work email."
                  : "Use your Thinkova work account. Two-step verification is required."}
          </p>
        </header>
        {verify ? (
          <>
            <label>
              6-digit code
              <input
                name="code"
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{3} ?[0-9]{3}"
                placeholder="000 000"
              />
            </label>
            <label>
              Work email
              <span>
                <input readOnly value={masked} />
                <button
                  type="button"
                  disabled={busy || !left}
                  onClick={() => void submit(new FormData(), true)}
                >
                  Resend
                </button>
              </span>
            </label>
            <strong>
              {left
                ? "Code expires in " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0")
                : "Code expired. Start again."}
            </strong>
          </>
        ) : (
          <>
            {setup && (
              <label>
                Full name
                <input
                  name="fullName"
                  autoComplete="name"
                  placeholder="e.g. Rohan Verma"
                  required
                  minLength={2}
                  maxLength={100}
                />
              </label>
            )}
            <label>
              Email
              <input
                name="email"
                type="email"
                required
                autoComplete="username"
                placeholder={setup ? "you@thinkova.in" : "admin@thinkova.in"}
              />
            </label>
            {!request && (
              <label>
                Password
                <span>
                  <input
                    type={visible ? "text" : "password"}
                    name="password"
                    required
                    minLength={setup ? 12 : 1}
                    autoComplete={setup ? "new-password" : "current-password"}
                    placeholder={setup ? "At least 12 characters" : "Enter password"}
                  />
                  <button type="button" onClick={() => show(!visible)}>
                    {visible ? "Hide" : "Show"}
                  </button>
                </span>
              </label>
            )}
            {step === "login" && <Link href="/forgot-password">Forgot password?</Link>}
          </>
        )}
        {message && <p role="status">{message}</p>}
        <button className={base.primary} disabled={busy || (verify && !left)}>
          {busy
            ? "Please wait…"
            : request
              ? "Send request"
              : setup
                ? "Create account"
                : verify
                  ? "Verify and continue"
                  : "Log in"}
          <ArrowRight size={16} />
        </button>
        {!request && <div className={base.or}>or</div>}
        {verify || request ? (
          <button type="button" className={base.google} disabled={busy} onClick={() => change("login")}>
            Back to log in
          </button>
        ) : (
          <button type="button" disabled className={base.google} title="Google sign-in is not configured">
            Continue with Google{!setup && " Workspace"}
          </button>
        )}
        {setup ? (
          <footer>By creating an account you agree to the Admin terms and Privacy policy.</footer>
        ) : (
          !request && (
            <footer>
              {verify ? "Need help? " : "Need access? "}
              <button type="button" disabled={busy} onClick={() => change("request")}>
                {verify ? "Contact the Thinkova owner" : "Ask your owner for an invite"}
              </button>
            </footer>
          )
        )}
      </form>
    </main>
  );
}
