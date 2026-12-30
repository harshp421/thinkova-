"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { allCourses } from "@shared/data/tracks";
import { useEnrollmentPricing } from "./use-enrollment-pricing";
import { readEnrollmentPlan, type EnrollmentPlan } from "./enrollment-plan";

function useSelection() {
  const [plan, setPlan] = useState<EnrollmentPlan | null>(null);
  const [courseId, setCourseId] = useState("robotics-starter");
  const course = allCourses.find(item => item.id === courseId);
  const quote = useEnrollmentPricing(courseId);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setPlan(readEnrollmentPlan(params));
  }, []);
  return { ...quote, plan: plan ?? "monthly", previewPlan: plan ?? "yearly", setPlan, courseId, setCourseId, course };
}

const Selection = createContext<ReturnType<typeof useSelection> | null>(null);

export function EnrollmentSelection({ children }: { children: ReactNode }) {
  const selection = useSelection();
  return <Selection.Provider value={selection}>{children}</Selection.Provider>;
}

export function useEnrollmentSelection() {
  const value = useContext(Selection);
  if (!value) throw new Error("EnrollmentSelection provider missing");
  return value;
}
