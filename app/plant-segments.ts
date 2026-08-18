import type { CanopyPlant } from "./annotation-format.ts";
import type { Point3D } from "./pcd.ts";

type LabelSummary = { id: string; name: string };
type AssignmentChange = { index: number; next?: string };

export function createWholeScanPlant(
  points: Point3D[],
  id = crypto.randomUUID(),
  name = "Plant 1",
): CanopyPlant {
  return {
    id,
    name,
    pointIndices: [...new Set(points.map((point, index) => point.sourceIndex ?? index))],
    hidden: false,
    highlightBoundary: false,
    parts: [],
  };
}

export function splitPlantBySelection(
  plants: CanopyPlant[],
  plantId: string,
  selectedPointIndices: ReadonlySet<number>,
  newPlant: Pick<CanopyPlant, "id" | "name">,
  createId: () => string = () => crypto.randomUUID(),
): CanopyPlant[] {
  const plantIndex = plants.findIndex((plant) => plant.id === plantId);
  if (plantIndex < 0) return plants;
  const source = plants[plantIndex];
  const sourcePoints = new Set(source.pointIndices);
  const moved = new Set([...selectedPointIndices].filter((index) => sourcePoints.has(index)));
  if (!moved.size || moved.size === sourcePoints.size) return plants;

  const remainingParts: CanopyPlant["parts"] = [];
  const movedParts: CanopyPlant["parts"] = [];
  source.parts.forEach((part) => {
    const remainingIndices = part.pointIndices.filter((index) => !moved.has(index));
    const movedIndices = part.pointIndices.filter((index) => moved.has(index));
    if (remainingIndices.length) remainingParts.push({ ...part, pointIndices: remainingIndices });
    if (movedIndices.length) movedParts.push({
      ...part,
      id: remainingIndices.length ? createId() : part.id,
      pointIndices: movedIndices,
    });
  });

  const first: CanopyPlant = {
    ...source,
    pointIndices: source.pointIndices.filter((index) => !moved.has(index)),
    parts: remainingParts,
  };
  const second: CanopyPlant = {
    id: newPlant.id,
    name: newPlant.name,
    pointIndices: source.pointIndices.filter((index) => moved.has(index)),
    hidden: source.hidden,
    highlightBoundary: source.highlightBoundary,
    parts: movedParts,
  };
  const next = [...plants];
  next.splice(plantIndex, 1, first, second);
  return next;
}

export function mergePlants(plants: CanopyPlant[], selectedPlantIds: ReadonlySet<string>): CanopyPlant[] {
  const selected = plants.filter((plant) => selectedPlantIds.has(plant.id));
  if (selected.length < 2) return plants;
  const target = selected[0];
  const selectedIds = new Set(selected.map((plant) => plant.id));
  const merged: CanopyPlant = {
    ...target,
    pointIndices: [...new Set(selected.flatMap((plant) => plant.pointIndices))],
    hidden: selected.every((plant) => plant.hidden),
    highlightBoundary: selected.some((plant) => plant.highlightBoundary),
    parts: selected.flatMap((plant) => plant.parts),
  };
  return plants.flatMap((plant) => plant.id === target.id ? [merged] : selectedIds.has(plant.id) ? [] : [plant]);
}

/**
 * Keeps the selected plant's class segments aligned with annotation edits.
 * An empty plant adopts the first edited points; a clustered plant only accepts
 * edits to points that already belong to it.
 */
export function applyChangesToSelectedPlant(
  plants: CanopyPlant[],
  selectedPlantId: string | null,
  changes: AssignmentChange[],
  labels: LabelSummary[],
  selectedPartId: string | null = null,
): CanopyPlant[] {
  if (!selectedPlantId || !changes.length) return plants;
  const plantIndex = plants.findIndex((plant) => plant.id === selectedPlantId);
  if (plantIndex < 0) return plants;
  const source = plants[plantIndex];
  const membership = new Set(source.pointIndices);
  const eligible = changes.filter((change) => !membership.size || membership.has(change.index));
  if (!eligible.length) return plants;

  const touched = new Set(eligible.map((change) => change.index));
  const parts = source.parts.map((part) => ({
    ...part,
    pointIndices: part.pointIndices.filter((index) => !touched.has(index)),
  }));
  eligible.forEach((change) => {
    if (!change.next || change.next === "none") return;
    let part = parts.find((candidate) => candidate.id === selectedPartId && candidate.labelId === change.next)
      ?? parts.find((candidate) => candidate.labelId === change.next);
    if (!part) {
      const labelName = labels.find((label) => label.id === change.next)?.name ?? "Class";
      part = {
        id: crypto.randomUUID(),
        name: `${labelName} segment`,
        labelId: change.next,
        pointIndices: [],
        hidden: false,
      };
      parts.push(part);
    }
    part.pointIndices.push(change.index);
  });

  const nextPlant: CanopyPlant = {
    ...source,
    pointIndices: membership.size ? source.pointIndices : [...new Set(eligible.map((change) => change.index))],
    parts: parts
      .map((part) => ({ ...part, pointIndices: [...new Set(part.pointIndices)] }))
      .filter((part) => part.pointIndices.length > 0),
  };
  const next = [...plants];
  next[plantIndex] = nextPlant;
  return next;
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Finds conservative unlabeled gaps enclosed by an existing segment. A point
 * must be close to several segment points and bracketed on at least two axes,
 * which avoids filling the entire axis-aligned bounding box of a curved leaf.
 */
export function findSegmentInteriorGaps(
  points: Point3D[],
  segmentPointIndices: number[],
  candidatePointIndices: number[],
  assignments: Map<number, string>,
): number[] {
  if (segmentPointIndices.length < 4 || !candidatePointIndices.length) return [];
  const bySource = new Map(points.map((point, index) => [point.sourceIndex ?? index, point]));
  const segmentPoints = segmentPointIndices.flatMap((index) => {
    const point = bySource.get(index);
    return point ? [{ index, point }] : [];
  });
  if (segmentPoints.length < 4) return [];

  const sample = segmentPoints.filter((_, index) => index % Math.max(1, Math.floor(segmentPoints.length / 160)) === 0).slice(0, 160);
  const neighborDistances = sample.flatMap(({ index, point }) => {
    let nearest = Infinity;
    segmentPoints.forEach(({ index: otherIndex, point: other }) => {
      if (index === otherIndex) return;
      nearest = Math.min(nearest, Math.hypot(point.x - other.x, point.y - other.y, point.z - other.z));
    });
    return Number.isFinite(nearest) && nearest > 0 ? [nearest] : [];
  });
  const spacing = median(neighborDistances);
  if (!spacing) return [];
  const radius = spacing * 2.8;
  const radiusSquared = radius * radius;
  const bucketKey = (point: Point3D) => `${Math.floor(point.x / radius)}:${Math.floor(point.y / radius)}:${Math.floor(point.z / radius)}`;
  const buckets = new Map<string, typeof segmentPoints>();
  segmentPoints.forEach((item) => {
    const key = bucketKey(item.point);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item); else buckets.set(key, [item]);
  });

  return [...new Set(candidatePointIndices)].filter((index) => {
    if (assignments.has(index)) return false;
    const point = bySource.get(index);
    if (!point) return false;
    const cellX = Math.floor(point.x / radius);
    const cellY = Math.floor(point.y / radius);
    const cellZ = Math.floor(point.z / radius);
    const neighbors: Point3D[] = [];
    for (let x = cellX - 1; x <= cellX + 1; x += 1) for (let y = cellY - 1; y <= cellY + 1; y += 1) for (let z = cellZ - 1; z <= cellZ + 1; z += 1) {
      (buckets.get(`${x}:${y}:${z}`) ?? []).forEach(({ point: neighbor }) => {
        const distanceSquared = (point.x - neighbor.x) ** 2 + (point.y - neighbor.y) ** 2 + (point.z - neighbor.z) ** 2;
        if (distanceSquared <= radiusSquared) neighbors.push(neighbor);
      });
    }
    if (neighbors.length < 4) return false;
    const bracketedAxes = ["x", "y", "z"].filter((axis) => {
      const coordinate = point[axis as keyof Pick<Point3D, "x" | "y" | "z">];
      return neighbors.some((neighbor) => neighbor[axis as keyof Pick<Point3D, "x" | "y" | "z">] < coordinate)
        && neighbors.some((neighbor) => neighbor[axis as keyof Pick<Point3D, "x" | "y" | "z">] > coordinate);
    }).length;
    return bracketedAxes >= 2;
  });
}
