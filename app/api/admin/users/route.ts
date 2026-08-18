import { asc, eq } from "drizzle-orm";
import { getDb, getRawDb } from "../../../../db";
import { appUsers, auditEvents } from "../../../../db/schema";
import { forbidden, hasPermission, isAppRole } from "../../../authz";
import { actorFromRequest } from "../../actor";

const DEFAULT_PREVIEWS = [
  { userId: "preview-admin", email: "preview-admin@canopy.local", displayName: "Preview admin", role: "admin" },
  { userId: "preview-reviewer", email: "preview-reviewer@canopy.local", displayName: "Preview reviewer", role: "reviewer" },
  { userId: "preview-annotator", email: "preview-annotator@canopy.local", displayName: "Preview annotator", role: "annotator" },
] as const;

function previewToken() {
  return `${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
}

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_users")) return forbidden("manage_users");
  try {
    const raw = getRawDb();
    const now = new Date().toISOString();
    await raw.batch(DEFAULT_PREVIEWS.map((preview) => raw.prepare(`INSERT OR IGNORE INTO app_users
      (user_id, email, display_name, role, is_preview, preview_token, active, created_by, created_at, updated_at, last_seen_at)
      VALUES (?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?)`)
      .bind(preview.userId, preview.email, preview.displayName, preview.role, previewToken(), actor.userId, now, now, now)));
    const users = await getDb().select().from(appUsers).orderBy(asc(appUsers.isPreview), asc(appUsers.role), asc(appUsers.displayName));
    return Response.json({
      users: users.map((user) => ({
        userId: user.userId,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        active: user.active,
        isPreview: user.isPreview,
        previewPath: user.isPreview && user.previewToken ? `/api/preview?token=${encodeURIComponent(user.previewToken)}` : null,
        lastSeenAt: user.lastSeenAt,
      })),
      permissions: {
        admin: ["All project, file, workflow, label and user permissions"],
        reviewer: ["Annotate including finished files", "Review and finish files", "Return files for revision", "Download files"],
        annotator: ["Annotate editable files", "Send to review", "Take back own review submission", "Download files"],
      },
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Users are unavailable" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_users")) return forbidden("manage_users");
  const payload = (await request.json().catch(() => ({}))) as { userId?: string; role?: string; active?: boolean };
  if (!payload.userId || (payload.role !== undefined && !isAppRole(payload.role)) || (payload.active !== undefined && typeof payload.active !== "boolean")) {
    return Response.json({ error: "A valid user, role, or active state is required" }, { status: 400 });
  }
  if (payload.userId === actor.userId && (payload.role && payload.role !== "admin" || payload.active === false)) {
    return Response.json({ error: "You cannot remove your own administrator access" }, { status: 400 });
  }
  try {
    const db = getDb();
    const [target] = await db.select().from(appUsers).where(eq(appUsers.userId, payload.userId)).limit(1);
    if (!target) return Response.json({ error: "User not found" }, { status: 404 });
    const updates: Partial<typeof appUsers.$inferInsert> = { updatedAt: new Date().toISOString() };
    if (payload.role) updates.role = payload.role;
    if (payload.active !== undefined) updates.active = payload.active;
    await db.update(appUsers).set(updates).where(eq(appUsers.userId, payload.userId));
    await db.insert(auditEvents).values({
      id: crypto.randomUUID(), datasetId: "", fileId: "", actorId: actor.userId, actorEmail: actor.email,
      action: "user.access.updated", summary: `Updated access for ${target.email}`,
      metadataJson: JSON.stringify({ targetUserId: target.userId, previousRole: target.role, role: payload.role, active: payload.active }),
    });
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "User access could not be updated" }, { status: 503 });
  }
}
