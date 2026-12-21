import { MongoClient } from "mongodb";

// These salted hashes correspond to the team's shared, development-only credentials.
// Neither account may authenticate in production (see test-admin.ts).
const accounts = [
  {
    id: "admin_test_gunvanth",
    email: "gunvanth-admin@gmail.com",
    role: "SUPER_ADMIN",
    fullName: "Test Admin",
    flag: "THINKOVA_ENABLE_TEST_ADMIN",
    passwordHash: "42a587ecc62a197b6ff077654cbbebc1:61016e255ae7ea1e72f14374f6705cb0b4e707b077899f3b1763aee0083166d824bf318a8bcb1678382cd55f0c4cdcba71c7bf0fc82e8d695f2b03a9cc1cd9a8",
  },
  {
    id: "tutor_test_gunvanth",
    email: "gunvanth-tutor@gmail.com",
    role: "TUTOR",
    fullName: "Test Tutor",
    flag: "THINKOVA_ENABLE_TEST_TUTOR",
    passwordHash: "3d48b150c6d7e5aabcdcad5d0b0e9e20:d626359a70d25846c5aaf67a1ac2854ddb4361bdb16104456c3a5f0a0ba3fe05a1da0709bfd50d17d4b5501ef0420de052ea00b9309f3d99b82490c60bf83a5b",
  },
];
const profileId = "profile_test_gunvanth";

async function identity(collection, id, email, extra = {}) {
  const records = await collection.find({ $or: [{ id }, { email }, ...(extra.userId ? [{ userId: extra.userId }] : [])] }).limit(2).toArray();
  if (records.length > 1 || records.some((row) => row.id !== id || row.email !== email || Object.entries(extra).some(([key, value]) => row[key] !== value))) {
    throw Error(`Conflicting ${collection.collectionName} identity for the reserved development account.`);
  }
  return records[0];
}

async function upsertReserved(collection, filter, update) {
  try {
    await collection.updateOne(filter, update, { upsert: true });
  } catch (error) {
    // A second developer may have created this exact test identity during startup.
    if (error?.code !== 11000) throw error;
    const result = await collection.updateOne(filter, update);
    if (!result.matchedCount) throw error;
  }
}

export async function provisionDevAccounts(config = process.env) {
  if (config.NODE_ENV !== "development" || process.env.NODE_ENV === "production") return [];
  const selected = accounts.filter((account) => config[account.flag] !== "false");
  if (!selected.length) return [];
  const tutor = selected.find((account) => account.role === "TUTOR");
  const commonUri = config.DATABASE_URL || config.MONGODB_URI || config.MONGO_URI;
  const commerceUri = config.STUDENTS_COMMERCE_DATABASE_URL || config.COMMERCE_DATABASE_URL || commonUri;
  const schoolsUri = config.SCHOOLS_DATABASE_URL || commonUri;
  if (!commerceUri?.startsWith("mongodb") || (tutor && !schoolsUri?.startsWith("mongodb"))) {
    throw Error("Configure the commerce and schools development MongoDB URLs to enable the shared test logins.");
  }
  const commerce = new MongoClient(commerceUri, { serverSelectionTimeoutMS: 10000 });
  const schools = tutor ? new MongoClient(schoolsUri, { serverSelectionTimeoutMS: 10000 }) : undefined;
  try {
    await Promise.all([commerce.connect(), schools?.connect()]);
    const users = commerce.db().collection("users");
    const existing = await Promise.all(selected.map((account) => identity(users, account.id, account.email, { role: account.role })));
    const now = new Date();
    if (tutor) {
      const profiles = schools.db().collection("tutors");
      const profile = await identity(profiles, profileId, tutor.email, { userId: tutor.id });
      // Make the dedicated profile usable on a new development run without changing its assignments.
      if (profile?.status !== "ACTIVE" || profile?.backgroundVerified !== true) {
        await upsertReserved(profiles, { _id: profile?._id ?? profileId, id: profileId, email: tutor.email, userId: tutor.id }, {
        $set: { status: "ACTIVE", backgroundVerified: true },
        $setOnInsert: { fullName: tutor.fullName, phone: "0000000000", createdAt: now, tracks: ["Robotics", "AI & Agents"], grades: [5, 6, 7, 8, 9, 10, 11], availability: "All days" },
        });
      }
      const saved = await profiles.findOne({ id: profileId, email: tutor.email, userId: tutor.id, status: "ACTIVE", backgroundVerified: true });
      if (!saved) throw Error("Could not verify the linked development tutor profile.");
    }
    for (const [index, account] of selected.entries()) {
      const old = existing[index];
      if (old?.passwordHash !== account.passwordHash) {
        await upsertReserved(users, { _id: old?._id ?? account.id, id: account.id, email: account.email, role: account.role }, {
          $set: { passwordHash: account.passwordHash },
          $setOnInsert: { username: account.email, fullName: account.fullName, isEmailVerified: false, isPhoneVerified: false, consentTimestamp: now, createdAt: now },
          $unset: { resetPasswordToken: "", resetPasswordExpires: "" },
        });
      }
      const saved = await users.findOne({ id: account.id, email: account.email, role: account.role });
      if (saved?.passwordHash !== account.passwordHash) throw Error("Could not verify development account.");
    }
    return selected.map((account) => account.email);
  } finally {
    await Promise.allSettled([commerce.close(), schools?.close()]);
  }
}
