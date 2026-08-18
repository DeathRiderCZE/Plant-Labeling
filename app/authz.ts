import { eq } from "drizzle-orm";
import { getDb, getRawDb } from "../db";
import { appUsers } from "../db/schema";

export type AppRole = "admin" | "reviewer" | "annotator";

export type Actor = {
  userId: string;
  email: string;
  displayName: string;
  role: AppRole;
  isPreview: boolean;
};

export type Permission =
  | "manage_users"
  | "manage_project"
  | "manage_labels"
  | "manage_files"
  | "review_files"
  | "annotate"
  | "download";

const ROLE_PERMISSIONS: Record<AppRole, ReadonlySet<Permission>> = {
  admin: new Set(["manage_users", "manage_project", "manage_labels", "manage_files", "review_files", "annotate", "download"]),
  reviewer: new Set(["review_files", "annotate", "download"]),
  annotator: new Set(["annotate", "download"]),
};

export function hasPermission(actor: Actor, permission: Permission) {
  return ROLE_PERMISSIONS[actor.role].has(permission);
}

export function forbidden(permission: Permission) {
  return Response.json({ error: `This account does not have the ${permission.replaceAll("_", " ")} permission` }, { status: 403 });
}

type Identity = { userId: string; email: string; displayName: string };

export async function resolveIdentity(identity: Identity): Promise<Actor | null> {
  const raw = getRawDb();
  const now = new Date().toISOString();
  const email = identity.email.toLowerCase();
  await raw.prepare(`INSERT INTO app_users (user_id, email, display_name, role, is_preview, active, created_by, created_at, updated_at, last_seen_at)
    VALUES (?, ?, COALESCE((SELECT display_name FROM app_role_grants WHERE email = ? AND active = 1), ?), COALESCE((SELECT role FROM app_role_grants WHERE email = ? AND active = 1), CASE WHEN EXISTS (SELECT 1 FROM app_users WHERE is_preview = 0) THEN 'annotator' ELSE 'admin' END), 0, 1, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET email = excluded.email,
      display_name = COALESCE((SELECT display_name FROM app_role_grants WHERE email = excluded.email AND active = 1), excluded.display_name),
      role = COALESCE((SELECT role FROM app_role_grants WHERE email = excluded.email AND active = 1), app_users.role),
      active = COALESCE((SELECT active FROM app_role_grants WHERE email = excluded.email), app_users.active),
      last_seen_at = excluded.last_seen_at`)
    .bind(identity.userId, email, email, identity.displayName, email, identity.userId, now, now, now).run();

  const [row] = await getDb().select().from(appUsers).where(eq(appUsers.userId, identity.userId)).limit(1);
  if (!row?.active || !isAppRole(row.role)) return null;
  return { userId: row.userId, email: row.email, displayName: row.displayName, role: row.role, isPreview: row.isPreview };
}

export async function resolvePreviewToken(token: string): Promise<Actor | null> {
  if (!token || token.length > 200) return null;
  const db = getDb();
  const [row] = await db.select().from(appUsers).where(eq(appUsers.previewToken, token)).limit(1);
  if (!row?.active || !row.isPreview || !isAppRole(row.role)) return null;
  await db.update(appUsers).set({ lastSeenAt: new Date().toISOString() }).where(eq(appUsers.userId, row.userId));
  return { userId: row.userId, email: row.email, displayName: row.displayName, role: row.role, isPreview: true };
}

export function localAdmin(): Actor {
  return { userId: "local-preview-user", email: "preview@local", displayName: "Local admin", role: "admin", isPreview: true };
}

export function isAppRole(value: string): value is AppRole {
  return value === "admin" || value === "reviewer" || value === "annotator";
}
