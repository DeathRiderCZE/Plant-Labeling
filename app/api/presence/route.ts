import { and, desc, eq, gt, lt } from "drizzle-orm";
import { getDb } from "../../../db";
import { presence } from "../../../db/schema";
import { actorColor, actorFromRequest } from "../actor";

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const url = new URL(request.url);
  const fileId = url.searchParams.get("fileId");
  const pageScope = url.searchParams.get("scope") === "page";
  if (!fileId && !pageScope) return Response.json({ error: "fileId is required" }, { status: 400 });
  try {
    const cutoff = new Date(Date.now() - 60_000).toISOString();
    const rows = await getDb().select().from(presence)
      .where(pageScope ? gt(presence.lastSeenAt, cutoff) : and(eq(presence.fileId, fileId!), gt(presence.lastSeenAt, cutoff)))
      .orderBy(desc(presence.lastSeenAt));
    const seen = new Set<string>();
    const activeRows = pageScope ? rows.filter((row) => {
      if (seen.has(row.userId)) return false;
      seen.add(row.userId);
      return true;
    }) : rows;
    return Response.json({ collaborators: activeRows });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Presence unavailable" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const payload = (await request.json().catch(() => ({}))) as { fileId?: string; activity?: string };
  if (!payload.fileId) return Response.json({ error: "fileId is required" }, { status: 400 });
  try {
    const db = getDb();
    const now = new Date().toISOString();
    await db.delete(presence).where(lt(presence.lastSeenAt, new Date(Date.now() - 24 * 60 * 60_000).toISOString()));
    await db.insert(presence).values({
      fileId: payload.fileId,
      userId: actor.userId,
      email: actor.email,
      displayName: actor.displayName,
      color: actorColor(actor.userId),
      activity: payload.activity?.slice(0, 80) || "Viewing",
      lastSeenAt: now,
    }).onConflictDoUpdate({
      target: [presence.fileId, presence.userId],
      set: {
        displayName: actor.displayName,
        email: actor.email,
        activity: payload.activity?.slice(0, 80) || "Viewing",
        lastSeenAt: now,
      },
    });
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Presence unavailable" }, { status: 503 });
  }
}

export async function DELETE(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const fileId = new URL(request.url).searchParams.get("fileId");
  if (!fileId) return Response.json({ error: "fileId is required" }, { status: 400 });
  try {
    await getDb().delete(presence).where(and(eq(presence.fileId, fileId), eq(presence.userId, actor.userId)));
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Presence unavailable" }, { status: 503 });
  }
}
