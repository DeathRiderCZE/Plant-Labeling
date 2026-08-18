import { desc } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { datasets, pointCloudFiles } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  try {
    const db = getDb();
    const [rows, files] = await Promise.all([
      db.select().from(datasets).orderBy(desc(datasets.updatedAt)),
      db.select({ datasetId: pointCloudFiles.datasetId, workflowStatus: pointCloudFiles.workflowStatus, deletedAt: pointCloudFiles.deletedAt }).from(pointCloudFiles),
    ]);
    return Response.json({ datasets: rows.map((dataset) => {
      const datasetFiles = files.filter((file) => file.datasetId === dataset.id && !file.deletedAt);
      const reviewed = datasetFiles.filter((file) => file.workflowStatus === "reviewed").length;
      return { ...dataset, fileCount: datasetFiles.length, reviewedCount: reviewed };
    }) });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Datasets unavailable" }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_project")) return forbidden("manage_project");
  const payload = (await request.json().catch(() => ({}))) as { name?: string; description?: string; species?: string };
  const name = payload.name?.trim();
  if (!name) return Response.json({ error: "name is required" }, { status: 400 });
  try {
    const id = crypto.randomUUID();
    const raw = getRawDb();
    const labelRows = [
      ["none", "None", "#7d8a84", "q", 0],
      ["leaf", "Leaf", "#8bd450", "w", 10],
      ["stem", "Stem", "#e6bb55", "e", 20],
      ["root", "Root", "#d98252", "r", 30],
      ["petiole", "Petiole", "#b99ae8", "t", 40],
    ] as const;
    await raw.batch([
      raw.prepare("INSERT INTO datasets (id, name, description, species, created_by) VALUES (?, ?, ?, ?, ?)")
        .bind(id, name, payload.description?.trim() || "", payload.species?.trim() || "", actor.userId),
      ...labelRows.map(([labelId, labelName, color, shortcut, sortOrder]) => raw.prepare("INSERT INTO labels (id, dataset_id, group_name, name, color, shortcut, sort_order) VALUES (?, ?, 'Labels', ?, ?, ?, ?)")
        .bind(labelId, id, labelName, color, shortcut, sortOrder)),
      raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) VALUES (?, ?, '', ?, ?, 'dataset.created', ?, '{}')")
        .bind(crypto.randomUUID(), id, actor.userId, actor.email, `Created dataset ${name}`),
    ]);
    return Response.json({ id, name }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Dataset could not be created" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "manage_project")) return forbidden("manage_project");
  const payload = (await request.json().catch(() => ({}))) as { id?: string; name?: string };
  const id = payload.id?.trim();
  const name = payload.name?.trim();
  if (!id || !name) return Response.json({ error: "id and name are required" }, { status: 400 });
  try {
    const raw = getRawDb();
    const [updateResult] = await raw.batch([
      raw.prepare("UPDATE datasets SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(name, id),
      raw.prepare("INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json) SELECT ?, id, '', ?, ?, 'dataset.renamed', ?, '{}' FROM datasets WHERE id = ?")
        .bind(crypto.randomUUID(), actor.userId, actor.email, `Renamed dataset to ${name}`, id),
    ]);
    if (!updateResult.meta.changes) return Response.json({ error: "Dataset not found" }, { status: 404 });
    return Response.json({ id, name });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Dataset could not be renamed" }, { status: 503 });
  }
}
