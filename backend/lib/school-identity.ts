import type { ClientSession, Db } from "mongodb";

// Historical checkout-generated rows must remain addressable for payment reconciliation.
export function generatedSchool(school: { officialName?: string; schoolUid?: string } | Record<string, unknown>) {
  return Boolean(school.schoolUid && school.officialName === "Partner School (" + school.schoolUid + ")");
}

export const visibleSchool = {
  $expr: { $ne: ["$officialName", { $concat: ["Partner School (", { $ifNull: ["$schoolUid", ""] }, ")"] }] },
};

export async function generatedSchoolIds(db: Db, session?: ClientSession) {
  return db.collection("schools").distinct("id", {
    officialName: /^Partner School \(/, $nor: [visibleSchool],
  }, { session });
}
