import type { NextRequest } from "next/server";
import { z } from "zod";
import { dashboardRequest, database, DashboardError, readBody } from "@backend/admin/access";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { hashPassword, verifyPassword } from "@backend/auth/crypto";
import { adminLocales, adminTimeZones, defaultAdminPreferences, type AdminPreferences } from "@shared/lib/admin-preferences";
import { adminAreas, adminRoles, alertOptions, ruleCards, ruleDefaults, type AdminRole, type RuleSection, type RuleSnapshot } from "@shared/lib/admin-settings";

const photo = z.string().max(2_796_230).refine(value => {
  if (!value) return true;
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2]!, "base64");
  return bytes.length <= 2 * 1024 * 1024 && (match[1] === "png"
    ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    : bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")));
});
const patch = z.object({
  displayName: z.string().trim().max(100).optional(),
  locale: z.enum(adminLocales).optional(),
  timeZone: z.enum(adminTimeZones).optional(),
  clock: z.enum(["12", "24"]).optional(),
  alerts: z.object(Object.fromEntries(alertOptions.map(([key]) => [key, z.boolean().optional()]))).strict().optional(),
  details: z.object({
    roleTitle: z.string().trim().max(80), phone: z.string().trim().regex(/^(\+?[0-9 ()-]{7,24})?$/),
    areas: z.array(z.enum(adminAreas)).max(4), note: z.string().trim().max(240), photo,
  }).strict().optional(),
}).strict().refine(value => Object.keys(value).length > 0);

const sectionSchema = z.enum(["classes", "commerce"]);
const operation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("password"), current: z.string().trim().min(1).max(256),
    next: z.string().min(10).max(128).regex(/\d/).regex(/[^\p{L}\p{N}\s]/u).refine(value => value.trim() === value) }),
  z.object({ action: z.literal("sessions") }),
  z.object({ action: z.literal("member"), id: z.string().min(1).max(160), role: z.enum(adminRoles), disabled: z.boolean() }),
  z.object({ action: z.literal("rules"), section: sectionSchema, revision: z.number().int().nonnegative(),
    values: z.record(z.union([z.string(), z.boolean()])) }),
]);

type StoredPreferences = Partial<AdminPreferences> & { _id: string; updatedAt?: Date };
type StoredRules = Omit<RuleSnapshot, "editable"> & { _id: RuleSection };
const project = { _id: 0, id: 1, fullName: 1, username: 1, email: 1, createdAt: 1, adminRole: 1, adminDisabled: 1 } as const;
const adminQuery = { role: "SUPER_ADMIN" };
const adminCanManage = (role?: AdminRole) => !role;

function preferences(row?: StoredPreferences | null, phone?: string): AdminPreferences {
  return {
    displayName: row?.displayName ?? defaultAdminPreferences.displayName,
    locale: row?.locale ?? defaultAdminPreferences.locale,
    timeZone: row?.timeZone ?? defaultAdminPreferences.timeZone,
    clock: row?.clock ?? defaultAdminPreferences.clock,
    alerts: { ...defaultAdminPreferences.alerts, ...row?.alerts },
    details: { ...defaultAdminPreferences.details, phone: phone || "", ...row?.details },
  };
}

function editableRules(section: RuleSection, role?: AdminRole) {
  return ruleCards[section].flatMap(card => {
    const owner = section === "classes" ? "Operations admin" : card.title === "Certificates" ? "Academic reviewer" : "Finance admin";
    return !role || role === owner ? card.fields.map(field => field.key) : [];
  });
}
function ruleSnapshot(section: RuleSection, row?: StoredRules | null, role?: AdminRole): RuleSnapshot {
  return { values: { ...ruleDefaults(section), ...row?.values }, history: row?.history ?? [],
    revision: row?.revision ?? 0, editable: editableRules(section, role) };
}

function deviceLabel(agent: unknown) {
  if (typeof agent !== "string") return "Browser session";
  const browser = agent.match(/(Edg|Chrome|Firefox|Safari)\//)?.[1] ?? "Browser";
  const platform = agent.match(/Android|iPhone|iPad|Windows|Macintosh|Linux/)?.[0];
  return (browser === "Edg" || /Edg\//.test(agent) ? "Edge" : browser)
    + (platform ? " on " + (platform === "Macintosh" ? "Mac" : platform) : "");
}

export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor => {
    const view = req.nextUrl.searchParams.get("view");
    const session = view === "security" ? await getSessionFromRequest(req) : null;
    return database("commerce").withDatabase(async db => {
      const users = db.collection("users");
      const settings = db.collection<StoredPreferences>("admin_preferences");
      if (view === "team") {
        const members = await users.find(adminQuery, { projection: project }).sort({ fullName: 1, id: 1 }).toArray();
        const [saved, sessions, invites] = await Promise.all([
          settings.find({}, { projection: { displayName: 1, "details.areas": 1 } }).toArray(),
          db.collection("sessions").aggregate<{ _id: string; lastActive: Date }>([
            { $match: { userId: { $in: members.map(member => member.id) }, expiresAt: { $gt: new Date() } } },
            { $group: { _id: "$userId", lastActive: { $max: "$expiresAt" } } },
          ]).toArray(),
          db.collection("admin_pending_invites").find({ expiresAt: { $gt: new Date() } }).toArray(),
        ]);
        const profiles = new Map(saved.map(row => [row._id, row]));
        const active = new Map(sessions.map(row => [row._id, new Date(+row.lastActive - 30 * 86400_000)]));
        const emails = new Set(members.map(member => member.email));
        return { manageable: adminCanManage(members.find(member => member.id === actor)?.adminRole), actor,
          members: [
            ...members.map(({ adminRole, adminDisabled, ...member }) => ({
              ...member, fullName: profiles.get(member.id)?.displayName || member.fullName,
              role: adminRole ?? "Full administrator", status: adminDisabled ? "Disabled" : "Active",
              areas: profiles.get(member.id)?.details?.areas ?? [], lastActive: active.get(member.id),
            })),
            ...invites.filter(invite => !emails.has(invite.email)).map(invite => ({
              id: invite.email, email: invite.email, username: invite.email, createdAt: invite.createdAt,
              role: "Full administrator", status: "Invited", areas: [],
            })),
          ],
        };
      }
      const profile = await users.findOne({ id: actor, ...adminQuery }, { projection: { ...project, phone: 1 } });
      if (view === "rules") {
        const section = sectionSchema.parse(req.nextUrl.searchParams.get("section"));
        return ruleSnapshot(section, await db.collection<StoredRules>("admin_platform_rules").findOne({ _id: section }), profile?.adminRole);
      }
      if (view === "security") {
        const devices = await db.collection("sessions").find({ userId: actor, expiresAt: { $gt: new Date() } },
          { projection: { id: 1, expiresAt: 1, userAgent: 1 } }).sort({ expiresAt: -1 }).limit(50).toArray();
        return { devices: devices.map(device => ({
          label: deviceLabel(device.userAgent), current: device.id === session?.sessionId, expiresAt: device.expiresAt,
        })) };
      }
      return { profile, preferences: preferences(await settings.findOne({ _id: actor }), profile?.phone) };
    });
  });
}

export function PATCH(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor => {
    const { alerts, ...changes } = patch.parse(await readBody(req, 2_850_000));
    return database("commerce").withDatabase(async db => {
      const user = await db.collection("users").findOne({ id: actor, ...adminQuery }, { projection: { phone: 1 } });
      if (!user) throw new DashboardError(404, "Admin account unavailable.");
      const saved = await db.collection<StoredPreferences>("admin_preferences").findOneAndUpdate(
        { _id: actor }, { $set: { ...changes, ...Object.fromEntries(Object.entries(alerts ?? {}).map(([key, value]) =>
          ["alerts." + key, value])), updatedAt: new Date() } }, { upsert: true, returnDocument: "after" },
      );
      return { preferences: preferences(saved, user.phone) };
    });
  });
}

export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor => {
    const input = operation.parse(await readBody(req));
    const session = input.action === "sessions" || input.action === "password" ? await getSessionFromRequest(req) : null;
    return database("commerce").withDatabase(async db => {
      const users = db.collection("users");
      const user = await users.findOne({ id: actor, ...adminQuery });
      if (!user) throw new DashboardError(404, "Admin account unavailable.");
      if (input.action === "sessions") {
        if (!session) throw new DashboardError(401, "Sign in again.");
        await db.collection("sessions").deleteMany({ userId: actor, id: { $ne: session.sessionId } });
        return { ok: true };
      }
      if (input.action === "password") {
        if (!session) throw new DashboardError(401, "Sign in again.");
        if (!user.passwordHash || !(await verifyPassword(input.current, user.passwordHash)))
          throw new DashboardError(422, "Current password is incorrect.");
        const hashes: string[] = [user.passwordHash, ...(user.adminPasswordHistory ?? [])].slice(0, 3);
        if ((await Promise.all(hashes.map(hash => verifyPassword(input.next, hash)))).some(Boolean))
          throw new DashboardError(422, "Choose a password different from your last three.");
        const result = await users.updateOne({ _id: user._id, passwordHash: user.passwordHash }, {
          $set: { passwordHash: await hashPassword(input.next), adminPasswordHistory: hashes.slice(0, 2) },
          $unset: { resetPasswordToken: "", resetPasswordExpires: "" },
        });
        if (!result.modifiedCount) throw new DashboardError(409, "Password changed. Try again.");
        await db.collection("sessions").deleteMany({ userId: actor, id: { $ne: session.sessionId } });
        return { ok: true };
      }
      if (input.action === "member") {
        if (!adminCanManage(user.adminRole) || input.id === actor) throw new DashboardError(403, "This member cannot be changed.");
        const member = await users.findOne({ id: input.id, ...adminQuery });
        if (!member) throw new DashboardError(404, "Admin member unavailable.");
        const result = await users.updateOne({ _id: member._id, adminRole: member.adminRole ?? null, adminDisabled: member.adminDisabled ?? null }, {
          $set: { adminRole: input.role, adminDisabled: input.disabled },
        });
        if (!result.matchedCount) throw new DashboardError(409, "This member changed. Reload the directory and try again.");
        if (input.disabled) await db.collection("sessions").deleteMany({ userId: input.id });
        return { ok: true };
      }
      const rules = db.collection<StoredRules>("admin_platform_rules");
      const { section, revision, values } = input;
      const stored = await rules.findOne({ _id: section });
      const previous = ruleSnapshot(section, stored, user.adminRole);
      if (revision !== previous.revision) throw new DashboardError(409, "Rules changed. Discard your draft to reload the latest rules.");
      const fields = new Map(ruleCards[section].flatMap(card => card.fields.map(field => [field.key, field] as const)));
      const name = await db.collection<StoredPreferences>("admin_preferences").findOne({ _id: actor }, { projection: { displayName: 1 } });
      const history = Object.entries(values).flatMap(([key, after]) => {
        const field = fields.get(key);
        if (!field || !(field.options ? typeof after === "string" && field.options.includes(after) : typeof after === "boolean"))
          throw new DashboardError(422, "Choose an available rule value.");
        const before = previous.values[key]!;
        if (before === after) return [];
        if (!previous.editable.includes(key)) throw new DashboardError(403, "Your role cannot change this rule.");
        return [{ label: field.label, before, after, actor: name?.displayName || user.fullName || user.email, at: new Date().toISOString() }];
      });
      if (!history.length) return previous;
      const updated = await rules.findOneAndUpdate({ _id: section, revision }, {
        $set: { values: { ...previous.values, ...values }, history: [...history, ...previous.history].slice(0, 50) },
        $inc: { revision: 1 },
      }, { upsert: !stored, returnDocument: "after" });
      if (!updated) throw new DashboardError(409, "Rules changed. Discard your draft to reload the latest rules.");
      return ruleSnapshot(section, updated, user.adminRole);
    });
  });
}
