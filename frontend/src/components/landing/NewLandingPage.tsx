"use client";

import { memo, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth-context";
import {
  JoinThinkovaModal,
  type LandingCourseKey,
  type LandingPlanKey,
} from "./JoinThinkovaModal";
import { LANDING_BODY_HTML } from "./landing-html";
import "./landing.css";

declare global {
  interface Window {
    __initThinkovaLanding?: (root: HTMLElement) => () => void;
  }
}

const LandingBody = memo(function LandingBody() {
  return <div dangerouslySetInnerHTML={{ __html: LANDING_BODY_HTML }} />;
});

export function NewLandingPage() {
  const { user } = useAuth();
  const rootRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinCourse, setJoinCourse] = useState<LandingCourseKey>("ai");
  const [joinPlan, setJoinPlan] = useState<LandingPlanKey>("y");

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const handleJoinClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || !root.contains(target)) return;
      const trigger = target.closest<HTMLElement>("[data-join]");
      if (!trigger) return;
      e.preventDefault();
      openerRef.current = trigger;

      const requestedCourse = trigger.dataset.course;
      if (requestedCourse === "ai" || requestedCourse === "iot" || requestedCourse === "rob") {
        setJoinCourse(requestedCourse);
      }

      const checkedPlan = root.querySelector<HTMLInputElement>('input[name="pl"]:checked')?.value;
      if (checkedPlan === "m" || checkedPlan === "y") {
        setJoinPlan(checkedPlan);
      }

      setJoinOpen(true);
    };

    root.addEventListener("click", handleJoinClick);
    return () => {
      root.removeEventListener("click", handleJoinClick);
    };
  }, []);

  const handleCloseJoin = () => {
    setJoinOpen(false);
    requestAnimationFrame(() => {
      if (openerRef.current?.isConnected) {
        openerRef.current.focus({ preventScroll: true });
      }
    });
  };

  const handlePlanSync = (selectedPlan: LandingPlanKey) => {
    const root = rootRef.current;
    if (!root) return;
    const radio = root.querySelector<HTMLInputElement>(`input[name="pl"][value="${selectedPlan}"]`);
    if (radio && !radio.checked) {
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    document.documentElement.classList.add("tv-landing-active");
    let cancelled = false;
    let cleanup: (() => void) | undefined;

    const start = () => {
      if (cancelled || !rootRef.current || !window.__initThinkovaLanding) return;
      cleanup = window.__initThinkovaLanding(rootRef.current);
    };

    if (window.__initThinkovaLanding) {
      start();
    } else {
      const existing = document.querySelector<HTMLScriptElement>(
        'script[data-thinkova-landing-engine="true"]'
      );
      if (existing) {
        existing.addEventListener("load", start, { once: true });
      } else {
        const script = document.createElement("script");
        script.src = "/landing/engine.js";
        script.async = true;
        script.dataset.thinkovaLandingEngine = "true";
        script.addEventListener("load", start, { once: true });
        document.body.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      cleanup?.();
      document.documentElement.classList.remove("tv-landing-active");
    };
  }, []);

  return (
    <div className="tv-landing" ref={rootRef}>
      <a className="skip" href="#play">
        Skip to the games
      </a>
      <header className="nav" id="nav">
        <div className="in">
          <a className="logo" href="#top" aria-label="Thinkova, back to the top">
            <svg viewBox="0 0 173 36" aria-hidden="true">
              <path d="M1.43994 13.6797H10.0799L17.2799 27.1797V34.9197L1.43994 13.6797Z" fill="currentColor" />
              <path d="M34.56 13.6797H25.92L18.72 27.1797V34.9197L34.56 13.6797Z" fill="currentColor" />
              <path d="M13.5 7.2002C13.5 8.39367 13.9741 9.53826 14.818 10.3822C15.6619 11.2261 16.8065 11.7002 18 11.7002C19.1935 11.7002 20.3381 11.2261 21.182 10.3822C22.0259 9.53826 22.5 8.39367 22.5 7.2002C22.5 6.00672 22.0259 4.86213 21.182 4.01821C20.3381 3.1743 19.1935 2.7002 18 2.7002C16.8065 2.7002 15.6619 3.1743 14.818 4.01821C13.9741 4.86213 13.5 6.00672 13.5 7.2002Z" fill="#FF6B2C" />
              <path d="M56.2081 29.6097C54.2064 29.6097 52.7218 29.1259 51.7543 28.1584C50.7869 27.1909 50.3031 25.723 50.3031 23.7547V10.2932L54.857 8.5918V23.9048C54.857 24.6054 55.0572 25.1225 55.4575 25.4561C55.8578 25.7898 56.4583 25.9566 57.259 25.9566C57.5593 25.9566 57.8429 25.9399 58.1097 25.9065C58.3766 25.8398 58.6435 25.7564 58.9104 25.6563V29.1593C58.6435 29.2927 58.2599 29.3928 57.7594 29.4595C57.2924 29.5596 56.7753 29.6097 56.2081 29.6097ZM47.4507 17.1991V13.7462H58.9104V17.1991H47.4507Z" fill="currentColor" />
              <path d="M61.312 29.2595V7.34082H65.8659V29.2595H61.312ZM72.1212 29.2595V19.6513C72.1212 18.7839 71.9044 18.15 71.4707 17.7497C71.0369 17.316 70.4031 17.0991 69.569 17.0991C68.8684 17.0991 68.2346 17.2659 67.6674 17.5995C67.1003 17.8998 66.6666 18.3335 66.3663 18.9006C66.0327 19.4678 65.8659 20.135 65.8659 20.9024L65.4655 17.1992C65.9993 16.0649 66.75 15.1475 67.7175 14.4469C68.7183 13.7796 69.936 13.446 71.3706 13.446C73.072 13.446 74.3898 13.9298 75.3239 14.8972C76.2247 15.8647 76.6751 17.1492 76.6751 18.7505V29.2595H72.1212Z" fill="currentColor" />
              <path d="M79.8276 29.2603V13.7471H84.3815V29.2603H79.8276Z" fill="currentColor" />
              <path d="M87.7349 29.2597V13.7465H92.1887V17.3997H92.2887V29.2597H87.7349ZM98.5441 29.2597V19.6516C98.5441 18.7842 98.3272 18.1503 97.8935 17.7499C97.4598 17.3162 96.8259 17.0994 95.9919 17.0994C95.2913 17.0994 94.6574 17.2662 94.0903 17.5998C93.5231 17.9001 93.0894 18.3338 92.7892 18.9009C92.4555 19.4681 92.2887 20.1353 92.2887 20.9026L91.8884 17.1995C92.4222 16.0652 93.1728 15.1477 94.1403 14.4471C95.1412 13.7799 96.3589 13.4463 97.7934 13.4463C99.4949 13.4463 100.813 13.93 101.747 14.8975C102.648 15.865 103.098 17.1494 103.098 18.7508V29.2597H98.5441Z" fill="currentColor" />
              <path d="M106.25 29.2595V7.34082H110.804V29.2595H106.25ZM116.209 29.2595L109.753 21.2026L116.059 13.7463H121.313L113.907 21.9032L114.157 20.452L121.614 29.2595H116.209Z" fill="currentColor" />
              <path d="M130.621 29.56C128.92 29.56 127.418 29.2264 126.117 28.5591C124.849 27.8585 123.849 26.9077 123.115 25.7067C122.414 24.4723 122.064 23.0545 122.064 21.4531C122.064 19.8517 122.414 18.4505 123.115 17.2495C123.849 16.0485 124.849 15.1144 126.117 14.4471C127.418 13.7799 128.92 13.4463 130.621 13.4463C132.356 13.4463 133.857 13.7799 135.125 14.4471C136.426 15.1144 137.427 16.0485 138.127 17.2495C138.828 18.4505 139.178 19.8517 139.178 21.4531C139.178 23.0545 138.828 24.4723 138.127 25.7067C137.393 26.9077 136.393 27.8585 135.125 28.5591C133.824 29.2264 132.322 29.56 130.621 29.56ZM130.621 25.9569C131.322 25.9569 131.972 25.7734 132.573 25.4065C133.14 25.0395 133.59 24.5224 133.924 23.8551C134.291 23.1879 134.474 22.3705 134.474 21.4031C134.474 20.0019 134.091 18.9176 133.323 18.1503C132.589 17.4163 131.689 17.0494 130.621 17.0494C129.553 17.0494 128.653 17.433 127.919 18.2003C127.151 18.9677 126.768 20.0352 126.768 21.4031C126.768 22.3705 126.951 23.1879 127.318 23.8551C127.652 24.5224 128.102 25.0395 128.669 25.4065C129.27 25.7734 129.92 25.9569 130.621 25.9569Z" fill="currentColor" />
              <path d="M145.534 29.2603L139.429 13.7471H144.333L149.087 28.2094H146.535L151.289 13.7471H156.093L149.938 29.2603H145.534Z" fill="currentColor" />
              <path d="M167.302 29.2597C167.169 28.826 167.086 28.3423 167.052 27.8085C166.985 27.3081 166.952 26.7242 166.952 26.057H166.852V18.7508C166.852 18.1169 166.635 17.6165 166.201 17.2495C165.801 16.9159 165.184 16.7491 164.35 16.7491C163.583 16.7491 162.982 16.8659 162.548 17.0994C162.081 17.3663 161.781 17.7666 161.648 18.3004H157.294C157.494 16.8992 158.211 15.7316 159.446 14.7974C160.68 13.8967 162.365 13.4463 164.5 13.4463C166.735 13.4463 168.453 13.9467 169.654 14.9476C170.822 15.9151 171.406 17.3329 171.406 19.2012V26.057C171.406 26.5574 171.439 27.0745 171.506 27.6083C171.573 28.1088 171.689 28.6592 171.856 29.2597H167.302ZM161.898 29.56C160.33 29.56 159.095 29.1763 158.195 28.409C157.294 27.6083 156.844 26.5574 156.844 25.2563C156.844 23.8218 157.377 22.6708 158.445 21.8034C159.546 20.9026 161.064 20.3188 162.999 20.0519L167.553 19.4514V22.1037L163.749 22.6541C162.949 22.7876 162.348 23.0044 161.948 23.3047C161.581 23.6383 161.397 24.0887 161.397 24.6558C161.397 25.1562 161.581 25.5399 161.948 25.8068C162.315 26.0737 162.799 26.2071 163.399 26.2071C164.367 26.2071 165.184 25.9569 165.851 25.4565C166.518 24.9227 166.852 24.3222 166.852 23.655L167.252 26.057C166.819 27.2247 166.135 28.0921 165.201 28.6592C164.3 29.2597 163.199 29.56 161.898 29.56Z" fill="currentColor" />
              <path d="M79.2775 9.09269C79.2237 9.49555 79.2567 9.90524 79.3742 10.2943C79.4917 10.6834 79.691 11.0428 79.9587 11.3486C80.2265 11.6544 80.5564 11.8995 80.9266 12.0674C81.2967 12.2352 81.6984 12.3221 82.1049 12.3221C82.5113 12.3221 82.913 12.2352 83.2832 12.0674C83.6533 11.8995 83.9833 11.6544 84.251 11.3486C84.5187 11.0428 84.718 10.6834 84.8355 10.2943C84.953 9.90524 84.986 9.49555 84.9323 9.09269C84.986 8.68983 84.953 8.28014 84.8355 7.89107C84.718 7.502 84.5187 7.14253 84.251 6.83674C83.9833 6.53095 83.6533 6.28591 83.2832 6.11802C82.913 5.95013 82.5113 5.86328 82.1049 5.86328C81.6984 5.86328 81.2967 5.95013 80.9266 6.11802C80.5564 6.28591 80.2265 6.53095 79.9587 6.83674C79.691 7.14253 79.4917 7.502 79.3742 7.89107C79.2567 8.28014 79.2237 8.68983 79.2775 9.09269Z" fill="#FF6B2C" />
            </svg>
          </a>
          <nav id="links" aria-label="Main">
            <a href="#play">Games</a>
            <a href="#lesson">A lesson</a>
            <a href="#courses">Courses</a>
            <a href="#parents">Parents</a>
            <a href="#price">Price</a>
            <a href="#schools">Schools</a>
          </nav>
          <div className="nav-actions">
            {user ? (
              <Link
                href={
                  user.role === "TUTOR"
                    ? "/tutor"
                    : user.role === "SUPER_ADMIN"
                      ? "/admin"
                      : "/who-is-learning"
                }
                className="nav-user"
              >
                <span className="nav-user-avatar">
                  {(user.fullName || user.email || "P")[0]?.toUpperCase() || "P"}
                </span>
                <span className="nav-user-label">
                  {user.role === "TUTOR"
                    ? "Tutor dashboard"
                    : user.role === "SUPER_ADMIN"
                      ? "Admin dashboard"
                      : "Who's learning"}
                </span>
              </Link>
            ) : (
              <Link href="/login" className="nav-login">
                Log in
              </Link>
            )}
            <button type="button" className="b sm" data-join="nav">
              Join Thinkova
            </button>
          </div>
          <button
            type="button"
            className="burger"
            id="burger"
            aria-expanded="false"
            aria-controls="links"
            aria-label="Menu"
          >
            <i />
            <i />
            <i />
          </button>
        </div>
      </header>
      <LandingBody />
      <JoinThinkovaModal
        open={joinOpen}
        initialCourse={joinCourse}
        initialPlan={joinPlan}
        onClose={handleCloseJoin}
        onPlanSync={handlePlanSync}
      />
    </div>
  );
}
