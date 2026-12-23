"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";

export type AuthRole = "student" | "tutor" | "admin";
export type AuthMode = "login" | "signup";

interface AuthRoleSwitcherProps {
  activeMode: AuthMode;
  activeRole?: AuthRole;
  redirectParam?: string | null;
}

const ROLES: { id: AuthRole; label: string }[] = [
  { id: "student", label: "Student" },
  { id: "tutor", label: "Tutor" },
  { id: "admin", label: "Admin" },
];

export function AuthRoleSwitcher({
  activeMode,
  activeRole,
  redirectParam,
}: AuthRoleSwitcherProps) {
  const [openMenu, setOpenMenu] = useState<AuthMode | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenu]);

  const buildHref = (mode: AuthMode, role: AuthRole) => {
    const base = `/${mode}-${role}`;
    if (!redirectParam || (activeRole && activeRole !== role)) return base;
    const key = mode === "signup" ? "redirectTo" : "redirect";
    return `${base}?${key}=${encodeURIComponent(redirectParam)}`;
  };

  const toggleMenu = (mode: AuthMode) => {
    setOpenMenu((prev) => (prev === mode ? null : mode));
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="inline-flex w-full rounded-full bg-[#EAE6DE] p-1">
        <button
          type="button"
          onClick={() => toggleMenu("login")}
          aria-expanded={openMenu === "login"}
          className={`flex w-1/2 items-center justify-center gap-1.5 rounded-full py-2.5 text-center text-sm font-semibold transition cursor-pointer ${
            activeMode === "login"
              ? "bg-white text-[#0B0C0F] shadow-sm"
              : "text-[#5A5F6B] hover:text-[#0B0C0F]"
          }`}
        >
          <span>Log in as</span>
          <ChevronDown
            className={`size-4 transition-transform ${
              openMenu === "login" ? "rotate-180" : ""
            }`}
          />
        </button>

        <button
          type="button"
          onClick={() => toggleMenu("signup")}
          aria-expanded={openMenu === "signup"}
          className={`flex w-1/2 items-center justify-center gap-1.5 rounded-full py-2.5 text-center text-sm font-semibold transition cursor-pointer ${
            activeMode === "signup"
              ? "bg-white text-[#0B0C0F] shadow-sm"
              : "text-[#5A5F6B] hover:text-[#0B0C0F]"
          }`}
        >
          <span>Sign up as</span>
          <ChevronDown
            className={`size-4 transition-transform ${
              openMenu === "signup" ? "rotate-180" : ""
            }`}
          />
        </button>
      </div>

      {openMenu && (
        <div
          role="menu"
          className={`absolute top-full z-20 mt-1.5 w-1/2 rounded-2xl border border-[#DCD8CF] bg-[#F8F7F4] p-1.5 shadow-md ${
            openMenu === "login" ? "left-0" : "right-0"
          }`}
        >
          <div className="flex flex-col gap-0.5">
            {ROLES.filter(role => openMenu !== "signup" || role.id === "student").map((role) => {
              const isSelected = activeMode === openMenu && activeRole === role.id;
              return (
                <Link
                  key={`${openMenu}-${role.id}`}
                  href={buildHref(openMenu, role.id)}
                  role="menuitem"
                  onClick={() => setOpenMenu(null)}
                  className={`rounded-xl px-3.5 py-2 text-sm transition ${
                    isSelected
                      ? "bg-[#EAE6DE] font-semibold text-[#0B0C0F]"
                      : "font-medium text-[#5A5F6B] hover:bg-[#EAE6DE]/70 hover:text-[#0B0C0F]"
                  }`}
                >
                  {role.label}
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
