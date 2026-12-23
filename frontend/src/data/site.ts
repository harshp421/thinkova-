import { subscriptionPriceSummary, subscriptionGstLabel } from "@shared/lib/subscription-pricing";
import type { NavLink } from "@/types";

const defaultWhatsapp = "919606626152";
const whatsappDigits = (process.env.NEXT_PUBLIC_WHATSAPP_NUMBER || defaultWhatsapp).replace(/\D/g, "");

const formatWhatsappLabel = (digits: string) => {
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return digits ? `+${digits}` : "";
};

const defaultEmail = "info@thinkova.ai";
const email = process.env.NEXT_PUBLIC_CONTACT_EMAIL || defaultEmail;
const city = process.env.NEXT_PUBLIC_CONTACT_CITY ?? "";

export const siteConfig = {
  name: "ThinkOva",
  title: "ThinkOva · An eight-week AI course for Grades 5–8",
  description:
    `Don't just use AI. Build with it. Thinkova offers after-school courses taught by trained tutors. ${subscriptionPriceSummary}. ${subscriptionGstLabel}.`,
  url: process.env.NEXT_PUBLIC_SITE_URL ?? "https://www.thinkova.ai",
  schoolName: process.env.NEXT_PUBLIC_SCHOOL_NAME ?? "",
  batchStartDate: process.env.NEXT_PUBLIC_BATCH_START ?? "",
  /** Falls back to the section that explains how to join when no enrolment URL is configured. */
  classVideoUrl: process.env.NEXT_PUBLIC_CLASS_VIDEO_URL || "",
  loginUrl: "/login",
  signupUrl: "/signup",
  enrolUrl: process.env.NEXT_PUBLIC_ENROL_URL || "/#enrol",
  bookingUrl: process.env.NEXT_PUBLIC_BOOKING_URL || "/#school-pack",
  whatsappUrl: whatsappDigits ? `https://wa.me/${whatsappDigits}` : "/#contact",
  whatsappLabel: formatWhatsappLabel(whatsappDigits),
  emailUrl: email ? `mailto:${email}` : "/#contact",
  emailLabel: email || "info@thinkova.ai",
  cityLabel: city || "",
  backendUrl: "",
};

export const navLinks: NavLink[] = [
  { label: "The course", href: "/#course" },
  { label: "Levels", href: "/#levels" },
  { label: "Safety", href: "/#safety" },
  { label: "Fees", href: "/#fees" },
  { label: "FAQ", href: "/#faq" },
  { label: "For schools", href: "/#schools" },
];

export const legalLinks = {
  privacy: "/legal/privacy",
  childSafety: "/legal/child-safety",
  refunds: "/legal/refunds",
  terms: "/legal/terms",
  partnerTerms: "/legal/partner-terms",
  curriculum: "/downloads/ThinkOva-Eight-Week-Curriculum.pdf",
} as const;

export const legalPages: Record<string, { title: string; note: string }> = {
  privacy: { title: "Privacy", note: "The privacy policy" },
  "child-safety": { title: "Child safety policy", note: "The full child safety policy (tools we use, what we collect, who sees it, and how to reach us)" },
  refunds: { title: "Refunds", note: "The refund terms" },
  terms: { title: "Terms", note: "The terms of service" },
  "partner-terms": { title: "Partner terms", note: "The one-page school partner agreement" },
  curriculum: { title: "Full curriculum", note: "The full curriculum PDF" },
};
