import { asc, eq } from "drizzle-orm";
import { getDb, getRawDb } from "../../../db";
import { labels, plantInstances, plantParts, pointCloudFiles } from "../../../db/schema";
import { actorFromRequest } from "../actor";
import { forbidden, hasPermission } from "../../authz";

type PlantPayload = {
  id: string;
  name: string;
  pointIndices: number[];
  hidden: boolean;
  highlightBoundary: boolean;
  parts: Array<{ id: string; name: string; labelId: string; pointIndices: number[]; hidden: boolean }>;
};

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  const fileId = new URL(request.url).searchParams.get("fileId");
  if (!fileId) return Response.json({ error: "fileId is required" }, { status: 400 });
  const db = getDb();
  const [plants, parts] = await Promise.all([
    db.select().from(plantInstances).where(eq(plantInstances.fileId, fileId)).orderBy(asc(plantInstances.sortOrder)),
    db.select().from(plantParts).where(eq(plantParts.fileId, fileId)).orderBy(asc(plantParts.sortOrder)),
  ]);
  return Response.json({ plants: plants.map((plant) => ({
    id: plant.id,
    name: plant.name,
    pointIndices: (() => {
      const stored = JSON.parse(plant.pointIndicesJson) as number[];
      return stored.length ? stored : [...new Set(parts.filter((part) => part.plantId === plant.id).flatMap((part) => JSON.parse(part.pointIndicesJson) as number[]))];
    })(),
    hidden: plant.hidden,
    highlightBoundary: plant.highlightBoundary,
    parts: parts.filter((part) => part.plantId === plant.id).map((part) => ({
      id: part.id,
      name: part.name,
      labelId: part.labelId,
      pointIndices: JSON.parse(part.pointIndicesJson) as number[],
      hidden: part.hidden,
    })),
  })) });
}

export async function PUT(request: Request) {
  const actor = await actorFromRequest(request);
  if (!actor) return Response.json({ error: "Authentication required" }, { status: 401 });
  if (!hasPermission(actor, "annotate")) return forbidden("annotate");
  const payload = await request.json() as { fileId?: string; expectedVersion?: number; plants?: PlantPayload[] };
  if (!payload.fileId || !Number.isInteger(payload.expectedVersion) || !Array.isArray(payload.plants) || payload.plants.length > 200) {
    return Response.json({ error: "fileId, expectedVersion and a bounded plants list are required" }, { status: 400 });
  }
  const ids = new Set<string>();
  const claimedPlantPoints = new Set<number>();
  const claimedPartPoints = new Set<number>();
  let indexedPoints = 0;
  for (const plant of payload.plants) {
    if (!plant.id || plant.id.length > 120 || !plant.name?.trim() || plant.name.length > 100 || ids.has(plant.id) || typeof plant.hidden !== "boolean" || typeof plant.highlightBoundary !== "boolean" || !Array.isArray(plant.pointIndices) || plant.pointIndices.length > 200_000 || !Array.isArray(plant.parts) || plant.parts.length > 500) return Response.json({ error: "Plant hierarchy is invalid" }, { status: 400 });
    if (plant.pointIndices.some((index) => !Number.isInteger(index) || index < 0)) return Response.json({ error: "Plant contains an invalid point index" }, { status: 400 });
    if (plant.pointIndices.some((index) => claimedPlantPoints.has(index))) return Response.json({ error: "A point cannot belong to more than one plant" }, { status: 400 });
    const plantPointSet = new Set(plant.pointIndices);
    plant.pointIndices.forEach((index) => claimedPlantPoints.add(index));
    indexedPoints += plant.pointIndices.length;
    ids.add(plant.id);
    for (const part of plant.parts) {
      if (!part.id || part.id.length > 120 || !part.name?.trim() || part.name.length > 100 || !part.labelId || part.labelId.length > 120 || ids.has(part.id) || typeof part.hidden !== "boolean" || !Array.isArray(part.pointIndices) || part.pointIndices.length > 200_000) return Response.json({ error: "Plant part is invalid" }, { status: 400 });
      if (part.pointIndices.some((index) => !Number.isInteger(index) || index < 0)) return Response.json({ error: "Plant part contains an invalid point index" }, { status: 400 });
      if (part.pointIndices.some((index) => claimedPartPoints.has(index))) return Response.json({ error: "A point cannot belong to more than one plant part" }, { status: 400 });
      if (part.pointIndices.some((index) => !plantPointSet.has(index))) return Response.json({ error: "A plant part contains a point outside its plant" }, { status: 400 });
      part.pointIndices.forEach((index) => claimedPartPoints.add(index));
      ids.add(part.id);
      indexedPoints += part.pointIndices.length;
    }
  }
  if (indexedPoints > 500_000) return Response.json({ error: "Plant hierarchy is too large" }, { status: 413 });

  const db = getDb();
  const [file] = await db.select().from(pointCloudFiles).where(eq(pointCloudFiles.id, payload.fileId)).limit(1);
  if (!file) return Response.json({ error: "Point-cloud file not found" }, { status: 404 });
  if ([...claimedPlantPoints].some((index) => index >= file.pointCount)) return Response.json({ error: "Plant contains a point outside the PCD" }, { status: 400 });
  const validLabels = new Set((await db.select({ id: labels.id }).from(labels).where(eq(labels.datasetId, file.datasetId))).map((label) => label.id));
  if (payload.plants.some((plant) => plant.parts.some((part) => part.labelId === "none" || !validLabels.has(part.labelId)))) {
    return Response.json({ error: "Plant parts must use a class defined by the dataset" }, { status: 400 });
  }
  if (file.workflowStatus === "reviewed") return Response.json({ error: "Finished files are locked" }, { status: 423 });
  if (file.version !== payload.expectedVersion) return Response.json({ error: "The file changed in another session", currentVersion: file.version }, { status: 409 });

  const now = new Date().toISOString();
  const nextVersion = file.version + 1;
  const raw = getRawDb();
  const statements = [
    raw.prepare("UPDATE point_cloud_files SET version = ?, updated_by = ?, updated_at = ? WHERE id = ? AND version = ?").bind(nextVersion, actor.userId, now, file.id, file.version),
    raw.prepare("DELETE FROM plant_parts WHERE file_id = ? AND EXISTS (SELECT 1 FROM point_cloud_files WHERE id = ? AND version = ? AND updated_by = ? AND updated_at = ?)").bind(file.id, file.id, nextVersion, actor.userId, now),
    raw.prepare("DELETE FROM plant_instances WHERE file_id = ? AND EXISTS (SELECT 1 FROM point_cloud_files WHERE id = ? AND version = ? AND updated_by = ? AND updated_at = ?)").bind(file.id, file.id, nextVersion, actor.userId, now),
  ];
  payload.plants.forEach((plant, plantIndex) => {
    statements.push(raw.prepare(`INSERT INTO plant_instances (id, file_id, name, point_indices_json, hidden, highlight_boundary, sort_order, created_by, updated_by, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM point_cloud_files WHERE id = ? AND version = ? AND updated_by = ? AND updated_at = ?)`)
      .bind(plant.id, file.id, plant.name.trim().slice(0, 100), JSON.stringify(plant.pointIndices), plant.hidden, plant.highlightBoundary, plantIndex, actor.userId, actor.userId, now, now, file.id, nextVersion, actor.userId, now));
    plant.parts.forEach((part, partIndex) => statements.push(raw.prepare(`INSERT INTO plant_parts (id, plant_id, file_id, label_id, name, point_indices_json, hidden, sort_order, created_by, updated_by, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM point_cloud_files WHERE id = ? AND version = ? AND updated_by = ? AND updated_at = ?)`)
      .bind(part.id, plant.id, file.id, part.labelId, part.name.trim().slice(0, 100), JSON.stringify(part.pointIndices), part.hidden, partIndex, actor.userId, actor.userId, now, now, file.id, nextVersion, actor.userId, now)));
  });
  statements.push(raw.prepare(`INSERT INTO audit_events (id, dataset_id, file_id, actor_id, actor_email, action, summary, metadata_json, created_at)
    SELECT ?, ?, ?, ?, ?, 'plants.updated', ?, ?, ? WHERE EXISTS (SELECT 1 FROM point_cloud_files WHERE id = ? AND version = ? AND updated_by = ? AND updated_at = ?)`)
    .bind(crypto.randomUUID(), file.datasetId, file.id, actor.userId, actor.email, `Updated plant hierarchy (${payload.plants.length} plants)`, JSON.stringify({ plants: payload.plants.length, parts: payload.plants.reduce((count, plant) => count + plant.parts.length, 0) }), now, file.id, nextVersion, actor.userId, now));
  const results = await raw.batch(statements);
  if (!results[0]?.meta.changes) {
    const [latest] = await db.select({ version: pointCloudFiles.version }).from(pointCloudFiles).where(eq(pointCloudFiles.id, file.id)).limit(1);
    return Response.json({ error: "The file changed in another session", currentVersion: latest?.version ?? file.version }, { status: 409 });
  }
  return Response.json({ version: nextVersion, plants: payload.plants }, { status: 200 });
}
