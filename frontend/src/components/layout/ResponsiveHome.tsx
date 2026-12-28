"use client";

import dynamic from "next/dynamic";
import { useSyncExternalStore, type ReactNode } from "react";

const Mobile = dynamic(() => import("@/components/mobile/MobileView").then(module => module.MobileView));
const Tablet = dynamic(() => import("@/components/tablet/TabletView").then(module => module.TabletView));
const breakpoints = ["(min-width: 768px)", "(min-width: 1024px)"] as const;
function subscribe(change: () => void) {
  const queries = breakpoints.map(query => window.matchMedia(query));
  for (const query of queries) query.addEventListener("change", change);
  return () => {
    for (const query of queries) query.removeEventListener("change", change);
  };
}
function layout() {
  return window.matchMedia(breakpoints[1]).matches ? "desktop" : window.matchMedia(breakpoints[0]).matches ? "tablet" : "mobile";
}

export function ResponsiveHome({ children, header }: { children: ReactNode; header: ReactNode }) {
  const viewport = useSyncExternalStore(subscribe, layout, () => "desktop");
  if (viewport === "mobile") return <>{header}<Mobile /></>;
  if (viewport === "tablet") return <Tablet />;
  return <div className="hidden lg:block w-full bg-[#0B0C0F] text-white selection:bg-[#FF6B2C] selection:text-white">
    {header}{children}
  </div>;
}
