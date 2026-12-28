import { type NextRequest } from "next/server";
import { z } from "zod";
import { database, DashboardError, dashboardRequest, readBody } from "@backend/admin/access";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { hashPassword, verifyPassword } from "@backend/auth/crypto";

const windowSchema = z.object({
  day: z.number().int().min(0).max(6),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
const preferences = z.object({ portfolio: z.boolean(), doubts: z.boolean(), classes: z.boolean() }).partial();
const photo = z
  .string()
  .max(2_796_230)
  .refine((value) => {
    if (!value) return true;
    if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(value)) return false;
    const bytes = Buffer.from(value.split(",")[1]!, "base64");
    return (
      bytes.length <= 2 * 1024 * 1024 &&
      (value.startsWith("data:image/png")
        ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
        : bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")))
    );
  });
const input = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("profile"),
    fullName: z.string().trim().min(2).max(100),
    roleTitle: z.string().trim().max(80),
    phone: z
      .string()
      .trim()
      .regex(/^(\+?[0-9 ()-]{7,24})?$/),
    bio: z.string().trim().max(240),
    focus: z
      .array(z.enum(["AI & machine learning", "Robotics & electronics", "Game design", "Product design"]))
      .max(4),
    photo,
  }),
  z.object({ action: z.literal("availability"), windows: z.array(windowSchema).max(28) }),
  z.object({ action: z.literal("preferences"), preferences }),
  z.object({ action: z.literal("read"), ids: z.array(z.string().max(250)).max(200) }),
  z.object({
    action: z.literal("password"),
    current: z.string().trim().min(1).max(256),
    next: z
      .string()
      .min(10)
      .max(128)
      .regex(/\d/)
      .regex(/[^\p{L}\p{N}\s]/u)
      .refine(password => password === password.trim()),
  }),
  z.object({ action: z.literal("sessions") }),
]);
async function tutorRecord(userId: string) {
  const row = await database("schools").withDatabase((db) =>
    db.collection("tutors").findOne({ userId, status: "ACTIVE" }),
  );
  if (!row) throw new DashboardError(403, "Active tutor profile required.");
  return row;
}
function deviceLabel(agent: unknown) {
  if (typeof agent !== "string") return "Browser session";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Chrome\//.test(agent)
      ? "Chrome"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Safari\//.test(agent)
          ? "Safari"
          : "Browser";
  const os = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad/.test(agent)
      ? "iOS"
      : /Windows/.test(agent)
        ? "Windows"
        : /Macintosh/.test(agent)
          ? "Mac"
          : /Linux/.test(agent)
            ? "Linux"
            : "";
  return os ? browser + " on " + os : browser;
}
export function GET(req: NextRequest) {
  return dashboardRequest(req, "TUTOR", async (userId) => {
    const tutor = await tutorRecord(userId);
    const actor = await getSessionFromRequest(req);
    const account = await database("commerce").withDatabase(async (db) => {
      const user = await db
        .collection("users")
        .findOne({ id: userId }, { projection: { email: 1, phone: 1 } });
      const sessions = await db
        .collection("sessions")
        .find(
          { userId, expiresAt: { $gt: new Date() } },
          { projection: { id: 1, userAgent: 1, expiresAt: 1 } },
        )
        .sort({ expiresAt: -1 })
        .limit(50)
        .toArray();
      return {
        user,
        sessions: sessions.map((session) => ({
          current: session.id === actor?.sessionId,
          label: deviceLabel(session.userAgent),
          expiresAt: session.expiresAt,
        })),
      };
    });
    return {
      id: tutor.id,
      fullName: tutor.fullName || "",
      roleTitle: tutor.roleTitle ?? "Tutor",
      email: account.user?.email ?? tutor.email ?? "",
      phone: tutor.phone ?? account.user?.phone ?? "",
      bio: tutor.bio ?? "",
      focus: tutor.focus ?? [],
      photo: tutor.photo ?? "",
      subject: tutor.subject ?? "",
      legacyAvailability: tutor.availability ?? "",
      windows: tutor.availabilityWindows ?? [],
      preferences: { portfolio: true, doubts: true, classes: true, ...tutor.notificationPreferences },
      read: tutor.notificationRead ?? [],
      sessions: account.sessions,
    };
  });
}

export function POST(req: NextRequest) {
  return dashboardRequest(req, "TUTOR", async (userId) => {
    const tutor = await tutorRecord(userId);
    const update = input.parse(await readBody(req, 2_850_000));
    if (update.action === "password" || update.action === "sessions") {
      const actor = await getSessionFromRequest(req);
      if (!actor) throw new DashboardError(401, "Sign in again.");
      const commerce = database("commerce");
      await commerce.transaction(() =>
        commerce.withDatabase(async (db, session) => {
          const sessions = db.collection("sessions");
          if (update.action === "sessions") {
            await sessions.deleteMany({ userId, id: { $ne: actor.sessionId } }, { session });
            return;
          }
          const users = db.collection("users");
          const user = await users.findOne({ id: userId, role: "TUTOR" }, { session });
          if (!user?.passwordHash || !(await verifyPassword(update.current, user.passwordHash)))
            throw new DashboardError(422, "Current password is incorrect.");
          const history = db.collection("password_history");
          const past = await history.findOne({ userId }, { session });
          const hashes: string[] = [user.passwordHash, ...(past?.hashes ?? [])].slice(0, 3);
          if ((await Promise.all(hashes.map(hash => verifyPassword(update.next, hash)))).some(Boolean))
            throw new DashboardError(422, "Choose a password different from your last three.");
          const saved = await users.updateOne(
            { id: userId, passwordHash: user.passwordHash },
            {
              $set: { passwordHash: await hashPassword(update.next) },
              $unset: { resetPasswordToken: "", resetPasswordExpires: "" },
            },
            { session },
          );
          if (!saved.modifiedCount) throw new DashboardError(409, "Password changed. Sign in and try again.");
          await history.updateOne(
            { userId },
            { $set: { hashes: hashes.slice(0, 2) } },
            { upsert: true, session },
          );
          await sessions.deleteMany({ userId }, { session });
        }),
      );
      return { ok: true };
    }
    return database("schools").withDatabase(async (db) => {
      const filter = { _id: tutor._id, userId, status: "ACTIVE" };
      const tutors = db.collection("tutors");
      if (update.action === "read") {
        await tutors.updateOne(filter, [
          {
            $set: {
              notificationRead: {
                $slice: [
                  { $setUnion: [{ $ifNull: ["$notificationRead", []] }, { $literal: update.ids }] },
                  -500,
                ],
              },
            },
          },
        ]);
      } else {
        let fields: Record<string, unknown>;
        if (update.action === "availability") {
          const windows = [...update.windows].sort((a, b) => a.day - b.day || a.start.localeCompare(b.start));
          if (
            windows.some(
              (w, i) =>
                w.start >= w.end || (i > 0 && windows[i - 1]!.day === w.day && windows[i - 1]!.end > w.start),
            )
          )
            throw new DashboardError(422, "Teaching windows must end after they start and cannot overlap.");
          fields = {
            availabilityWindows: windows,
            availability: windows
              .map(
                (w) =>
                  ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][w.day] +
                  " " +
                  w.start +
                  "–" +
                  w.end +
                  " IST",
              )
              .join(", "),
          };
        } else if (update.action === "preferences") {
          fields = Object.fromEntries(
            Object.entries(update.preferences).map(([key, value]) => [
              "notificationPreferences." + key,
              value,
            ]),
          );
        } else {
          const { action, ...profile } = update;
          fields = profile;
        }
        if (Object.keys(fields).length) await tutors.updateOne(filter, { $set: fields });
      }
      return { ok: true };
    });
  });
}
