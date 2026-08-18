import { eq } from "drizzle-orm";
import { getDb } from "../../../db";
import { auditEvents, folders, pointCloudFiles } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

type FolderPatch = {
  folderIds?: string[];
  name?: string;
  parentId?: string | null;
  color?: string;
  deleted?: boolean;
  sortOrder?: number;
};

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_project")) return forbidden("manage_project");
  const payload = (await request.json().catch(() => ({}))) as { id?: string; datasetId?: string; parentId?: string | null; name?: string; color?: string; sortOrder?: number };
  const datasetId = payload.datasetId?.trim();
  const name = payload.name?.trim();
  const id = payload.id?.trim() || crypto.randomUUID();
  if (!datasetId || !name || name.length > 255 || id.length > 200 || (payload.color && !/^#[0-9a-f]{6}$/i.test(payload.color))) {
    return Response.json({ error: "A valid datasetId, folder id, name, and color are required" }, { status: 400 });
  }
  try {
    const db = getDb();
    if (payload.parentId) {
      const [parent] = await db.select().from(folders).where(eq(folders.id, payload.parentId)).limit(1);
      if (!parent || parent.datasetId !== datasetId || parent.deletedAt) return Response.json({ error: "Parent folder is invalid" }, { status: 400 });
    }
    await db.insert(folders).values({
      id, datasetId, parentId: payload.parentId ?? null, name, color: payload.color ?? "#789180",
      sortOrder: Number.isInteger(payload.sortOrder) ? payload.sortOrder! : 0,
      createdBy: actor.userId, updatedBy: actor.userId,
    });
    await db.insert(auditEvents).values({
      id: crypto.randomUUID(), datasetId, fileId: "", actorId: actor.userId, actorEmail: actor.email,
      action: "folder.created", summary: `Created folder ${name}`, metadataJson: JSON.stringify({ folderId: id, parentId: payload.parentId ?? null }),
    });
    return Response.json({ id, name }, { status: 201 });
  } catch {
    return Response.json({ error: "Folder could not be created" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_project")) return forbidden("manage_project");
  const payload = (await request.json().catch(() => ({}))) as FolderPatch;
  const folderIds = [...new Set(payload.folderIds?.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 200) ?? [])];
  const name = payload.name?.trim();
  if (!folderIds.length || folderIds.length > 100) return Response.json({ error: "1-100 folderIds are required" }, { status: 400 });
  if (payload.name !== undefined && (!name || name.length > 255 || folderIds.length !== 1)) return Response.json({ error: "A valid name can be applied to exactly one folder" }, { status: 400 });
  if (payload.color !== undefined && !/^#[0-9a-f]{6}$/i.test(payload.color)) return Response.json({ error: "color is invalid" }, { status: 400 });

  try {
    const db = getDb();
    const now = new Date().toISOString();
    const allFolders = await db.select().from(folders);
    const byId = new Map(allFolders.map((folder) => [folder.id, folder]));
    const effectiveFolderIds = new Set(folderIds);
    if (payload.deleted !== undefined) {
      let added = true;
      while (added) {
        added = false;
        allFolders.forEach((folder) => {
          if (folder.parentId && effectiveFolderIds.has(folder.parentId) && !effectiveFolderIds.has(folder.id)) {
            effectiveFolderIds.add(folder.id);
            added = true;
          }
        });
      }
    }
    const changed: string[] = [];
    for (const folderId of effectiveFolderIds) {
      const folder = byId.get(folderId);
      if (!folder) continue;
      if (payload.parentId) {
        const parent = byId.get(payload.parentId);
        if (!parent || parent.datasetId !== folder.datasetId || parent.deletedAt) return Response.json({ error: "Target folder is invalid" }, { status: 400 });
        let cursor: typeof parent | undefined = parent;
        while (cursor) {
          if (cursor.id === folderId) return Response.json({ error: "A folder cannot be moved into itself or its descendants" }, { status: 400 });
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
      }
      const updates: Partial<typeof folders.$inferInsert> = { updatedBy: actor.userId, updatedAt: now };
      if (name !== undefined) updates.name = name;
      if (payload.parentId !== undefined) updates.parentId = payload.parentId;
      if (payload.color !== undefined) updates.color = payload.color;
      if (payload.deleted !== undefined) updates.deletedAt = payload.deleted ? now : null;
      if (payload.sortOrder !== undefined) updates.sortOrder = payload.sortOrder;
      await db.update(folders).set(updates).where(eq(folders.id, folderId));
      await db.insert(auditEvents).values({
        id: crypto.randomUUID(), datasetId: folder.datasetId, fileId: "", actorId: actor.userId, actorEmail: actor.email,
        action: payload.deleted ? "folder.trashed" : payload.deleted === false ? "folder.restored" : payload.parentId !== undefined ? "folder.moved" : name ? "folder.renamed" : "folder.updated",
        summary: payload.deleted ? `Moved ${folder.name} to Trash` : payload.deleted === false ? `Restored ${folder.name}` : payload.parentId !== undefined ? `Moved ${folder.name}` : name ? `Renamed ${folder.name} to ${name}` : `Updated ${folder.name}`,
        metadataJson: JSON.stringify({ folderId, previousName: folder.name, name, parentId: payload.parentId, deleted: payload.deleted }),
      });
      changed.push(folderId);
    }
    if (payload.deleted !== undefined) {
      const affectedFiles = await db.select({ id: pointCloudFiles.id, folderId: pointCloudFiles.folderId }).from(pointCloudFiles);
      for (const file of affectedFiles) {
        if (file.folderId && effectiveFolderIds.has(file.folderId)) {
          await db.update(pointCloudFiles).set({ deletedAt: payload.deleted ? now : null, updatedBy: actor.userId, updatedAt: now }).where(eq(pointCloudFiles.id, file.id));
        }
      }
    }
    return Response.json({ ok: true, changed });
  } catch {
    return Response.json({ error: "Folders could not be updated" }, { status: 503 });
  }
}
