import { eq } from "drizzle-orm";
import { getDb } from "../../../db";
import { auditEvents, folders, pointCloudFiles } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

type FolderState = { id: string; parentId: string | null; name: string; color: string; sortOrder: number; deleted: boolean };
type FileState = { id: string; folderId: string | null; name: string; sortOrder: number; deleted: boolean };

export async function PUT(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_project")) return forbidden("manage_project");
  const payload = (await request.json().catch(() => ({}))) as { datasetId?: string; folders?: FolderState[]; files?: FileState[] };
  const datasetId = payload.datasetId?.trim();
  if (!datasetId || !Array.isArray(payload.folders) || !Array.isArray(payload.files) || payload.folders.length + payload.files.length > 5000) {
    return Response.json({ error: "A valid project-tree snapshot is required" }, { status: 400 });
  }
  const validFolder = (folder: FolderState) => typeof folder.id === "string" && folder.id.length > 0 && folder.id.length <= 200
    && typeof folder.name === "string" && folder.name.trim().length > 0 && folder.name.length <= 255
    && (folder.parentId === null || typeof folder.parentId === "string") && /^#[0-9a-f]{6}$/i.test(folder.color) && Number.isInteger(folder.sortOrder);
  const validFile = (file: FileState) => typeof file.id === "string" && file.id.length > 0 && file.id.length <= 200
    && typeof file.name === "string" && file.name.trim().length > 0 && file.name.length <= 255
    && (file.folderId === null || typeof file.folderId === "string") && Number.isInteger(file.sortOrder);
  if (!payload.folders.every(validFolder) || !payload.files.every(validFile)) return Response.json({ error: "Project-tree snapshot contains invalid items" }, { status: 400 });

  try {
    const db = getDb();
    const now = new Date().toISOString();
    for (const folder of payload.folders) {
      const [existing] = await db.select({ datasetId: folders.datasetId }).from(folders).where(eq(folders.id, folder.id)).limit(1);
      if (!existing || existing.datasetId !== datasetId) continue;
      await db.update(folders).set({
        parentId: folder.parentId, name: folder.name.trim(), color: folder.color, sortOrder: folder.sortOrder,
        deletedAt: folder.deleted ? now : null, updatedBy: actor.userId, updatedAt: now,
      }).where(eq(folders.id, folder.id));
    }
    for (const file of payload.files) {
      const [existing] = await db.select({ datasetId: pointCloudFiles.datasetId }).from(pointCloudFiles).where(eq(pointCloudFiles.id, file.id)).limit(1);
      if (!existing || existing.datasetId !== datasetId) continue;
      await db.update(pointCloudFiles).set({
        folderId: file.folderId, name: file.name.trim(), sortOrder: file.sortOrder,
        deletedAt: file.deleted ? now : null, updatedBy: actor.userId, updatedAt: now,
      }).where(eq(pointCloudFiles.id, file.id));
    }
    await db.insert(auditEvents).values({
      id: crypto.randomUUID(), datasetId, fileId: "", actorId: actor.userId, actorEmail: actor.email,
      action: "project.tree.restored", summary: "Restored the previous project-tree state",
      metadataJson: JSON.stringify({ folders: payload.folders.length, files: payload.files.length }),
    });
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Project-tree state could not be restored" }, { status: 503 });
  }
}
