export const FIRST_INSTALLMENT = 3000;
const INSTALLMENT_SURCHARGE = 500;

export type Parts = { first: number; second: number; due: number } | null;
export function enrollmentPricing(full: number, parts?: Parts) {
  if (parts) return { ...parts, full, total: parts.first + parts.second, split: true };
  if (parts === null) return { full, first: 0, second: 0, total: full, split: false, due: 0 };
  return {
    full,
    split: true,
    due: 5,
    first: FIRST_INSTALLMENT,
    second: full + INSTALLMENT_SURCHARGE - FIRST_INSTALLMENT,
    total: full + INSTALLMENT_SURCHARGE,
  };
}

export function formatEnrollmentAmount(amount: number) {
  return `₹${amount.toLocaleString("en-IN")}`;
}
