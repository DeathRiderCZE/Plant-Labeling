import type { Point3D } from "./pcd";

export type NormalVector = { x: number; y: number; z: number };
export type NormalIndex = { points: Point3D[]; cellSize: number; buckets: Map<string, number[]>; cache: Map<number, NormalVector | null> };
export type RegionGrowthIndex = {
  points: Point3D[];
  extent: number;
  bucketCache: Map<number, { cellSize: number; buckets: Map<string, number[]>; averageSpacing?: number }>;
};

export type RegionGrowthOptions = {
  normalIndex?: NormalIndex;
  growthIndex?: RegionGrowthIndex;
  normalAngle?: number;
  smooth?: boolean;
};

function cloudExtent(points: Point3D[]) {
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  points.forEach((point) => {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y); minZ = Math.min(minZ, point.z);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y); maxZ = Math.max(maxZ, point.z);
  });
  return Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0.001);
}

export function createRegionGrowthIndex(points: Point3D[]): RegionGrowthIndex {
  return { points, extent: cloudExtent(points), bucketCache: new Map() };
}

export function createNormalIndex(points: Point3D[]): NormalIndex {
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  points.forEach((point) => {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y); minZ = Math.min(minZ, point.z);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y); maxZ = Math.max(maxZ, point.z);
  });
  const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0.001);
  const cellSize = extent / Math.max(5, Math.cbrt(points.length) * 0.62);
  const buckets = new Map<string, number[]>();
  const key = (point: Point3D) => `${Math.floor(point.x / cellSize)}:${Math.floor(point.y / cellSize)}:${Math.floor(point.z / cellSize)}`;
  points.forEach((point, index) => {
    const bucketKey = key(point);
    const bucket = buckets.get(bucketKey);
    if (bucket) bucket.push(index); else buckets.set(bucketKey, [index]);
  });
  return { points, cellSize, buckets, cache: new Map() };
}

function growthBuckets(index: RegionGrowthIndex, sensitivity: number) {
  // A small quantization step keeps drag previews responsive without changing the
  // final gesture perceptibly. The expensive spatial hash is then reused.
  const bucketKey = Math.max(2, Math.round(sensitivity / 2) * 2);
  const cached = index.bucketCache.get(bucketKey);
  if (cached) return cached;
  const cellSize = index.extent * Math.max(0.004, bucketKey / 500);
  const buckets = new Map<string, number[]>();
  index.points.forEach((point, pointIndex) => {
    const key = `${Math.floor(point.x / cellSize)}:${Math.floor(point.y / cellSize)}:${Math.floor(point.z / cellSize)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(pointIndex); else buckets.set(key, [pointIndex]);
  });
  const result: { cellSize: number; buckets: Map<string, number[]>; averageSpacing?: number } = { cellSize, buckets };
  index.bucketCache.set(bucketKey, result);
  // Sensitivity is interactive, so keep only the most recently used hashes.
  if (index.bucketCache.size > 8) index.bucketCache.delete(index.bucketCache.keys().next().value as number);
  return result;
}

function pointNormal(index: NormalIndex, pointIndex: number): NormalVector | null {
  if (index.cache.has(pointIndex)) return index.cache.get(pointIndex) ?? null;
  const point = index.points[pointIndex];
  if (point.nx !== undefined && point.ny !== undefined && point.nz !== undefined) {
    const length = Math.hypot(point.nx, point.ny, point.nz) || 1;
    const normal = { x: point.nx / length, y: point.ny / length, z: point.nz / length };
    index.cache.set(pointIndex, normal);
    return normal;
  }
  const baseX = Math.floor(point.x / index.cellSize);
  const baseY = Math.floor(point.y / index.cellSize);
  const baseZ = Math.floor(point.z / index.cellSize);
  const candidates: Array<{ index: number; distance: number }> = [];
  for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -1; dz <= 1; dz += 1) {
    for (const candidateIndex of index.buckets.get(`${baseX + dx}:${baseY + dy}:${baseZ + dz}`) ?? []) {
      if (candidateIndex === pointIndex) continue;
      const candidate = index.points[candidateIndex];
      candidates.push({ index: candidateIndex, distance: (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2 + (candidate.z - point.z) ** 2 });
    }
  }
  candidates.sort((first, second) => first.distance - second.distance);
  const firstNeighbor = candidates[0] ? index.points[candidates[0].index] : null;
  let bestNormal: NormalVector | null = null;
  let bestMagnitude = 0;
  if (firstNeighbor) {
    const ax = firstNeighbor.x - point.x; const ay = firstNeighbor.y - point.y; const az = firstNeighbor.z - point.z;
    for (const candidate of candidates.slice(1, 14)) {
      const neighbor = index.points[candidate.index];
      const bx = neighbor.x - point.x; const by = neighbor.y - point.y; const bz = neighbor.z - point.z;
      const cross = { x: ay * bz - az * by, y: az * bx - ax * bz, z: ax * by - ay * bx };
      const magnitude = Math.hypot(cross.x, cross.y, cross.z);
      if (magnitude > bestMagnitude) {
        bestMagnitude = magnitude;
        bestNormal = { x: cross.x / magnitude, y: cross.y / magnitude, z: cross.z / magnitude };
      }
    }
  }
  index.cache.set(pointIndex, bestNormal);
  return bestNormal;
}

function pointDistance(first: Point3D, second: Point3D) {
  return Math.hypot(first.x - second.x, first.y - second.y, first.z - second.z);
}

function estimateAverageSpacing(points: Point3D[], buckets: Map<string, number[]>, cellSize: number) {
  if (points.length < 2) return cellSize;
  const sampleStep = Math.max(1, Math.floor(points.length / 256));
  const distances: number[] = [];
  for (let pointIndex = 0; pointIndex < points.length && distances.length < 256; pointIndex += sampleStep) {
    const point = points[pointIndex];
    const cellX = Math.floor(point.x / cellSize);
    const cellY = Math.floor(point.y / cellSize);
    const cellZ = Math.floor(point.z / cellSize);
    let nearest = Infinity;
    for (let offsetX = -1; offsetX <= 1; offsetX += 1) for (let offsetY = -1; offsetY <= 1; offsetY += 1) for (let offsetZ = -1; offsetZ <= 1; offsetZ += 1) {
      for (const candidateIndex of buckets.get(`${cellX + offsetX}:${cellY + offsetY}:${cellZ + offsetZ}`) ?? []) {
        if (candidateIndex === pointIndex) continue;
        nearest = Math.min(nearest, pointDistance(point, points[candidateIndex]));
      }
    }
    if (Number.isFinite(nearest) && nearest > 0 && nearest <= cellSize) distances.push(nearest);
  }
  if (!distances.length) return cellSize;
  distances.sort((first, second) => first - second);
  const trim = Math.floor(distances.length * 0.1);
  const stableDistances = distances.slice(trim, Math.max(trim + 1, distances.length - trim));
  return stableDistances.reduce((total, distance) => total + distance, 0) / stableDistances.length;
}

export function regionGrow(points: Point3D[], seedIndex: number, sensitivity: number, options: RegionGrowthOptions = {}) {
  const seed = points[seedIndex];
  if (!seed) return [];
  const growthIndex = options.growthIndex?.points === points ? options.growthIndex : createRegionGrowthIndex(points);
  const bucketIndex = growthBuckets(growthIndex, sensitivity);
  const worldRadius = bucketIndex.cellSize;
  const buckets = bucketIndex.buckets;

  const averageSpacing = options.smooth
    ? bucketIndex.averageSpacing ?? (bucketIndex.averageSpacing = estimateAverageSpacing(points, buckets, worldRadius))
    : worldRadius;
  let selectedAverageSpacing = averageSpacing;
  let selectedEdgeCount = 0;
  const selected = new Set<number>([seedIndex]);
  const queue = [seedIndex];
  const normalThreshold = Math.cos((options.normalAngle ?? 30) * Math.PI / 180);
  for (let queueIndex = 0; queueIndex < queue.length; queueIndex += 1) {
    const pointIndex = queue[queueIndex];
    const point = points[pointIndex];
    const cellX = Math.floor(point.x / worldRadius);
    const cellY = Math.floor(point.y / worldRadius);
    const cellZ = Math.floor(point.z / worldRadius);
    const sourceNormal = options.normalIndex ? pointNormal(options.normalIndex, pointIndex) : null;
    for (let offsetX = -1; offsetX <= 1; offsetX += 1) for (let offsetY = -1; offsetY <= 1; offsetY += 1) for (let offsetZ = -1; offsetZ <= 1; offsetZ += 1) {
      for (const candidateIndex of buckets.get(`${cellX + offsetX}:${cellY + offsetY}:${cellZ + offsetZ}`) ?? []) {
        if (selected.has(candidateIndex)) continue;
        const distance = pointDistance(point, points[candidateIndex]);
        const adaptiveRadius = options.smooth
          ? Math.min(worldRadius, Math.max(averageSpacing * 1.35, selectedAverageSpacing * 2.25))
          : worldRadius;
        if (distance > adaptiveRadius) continue;
        const candidateNormal = options.normalIndex ? pointNormal(options.normalIndex, candidateIndex) : null;
        const normalsMatch = !options.normalIndex || !sourceNormal || !candidateNormal
          || Math.abs(sourceNormal.x * candidateNormal.x + sourceNormal.y * candidateNormal.y + sourceNormal.z * candidateNormal.z) >= normalThreshold;
        if (!normalsMatch) continue;
        selected.add(candidateIndex);
        queue.push(candidateIndex);
        selectedAverageSpacing = selectedEdgeCount === 0
          ? distance
          : (selectedAverageSpacing * selectedEdgeCount + distance) / (selectedEdgeCount + 1);
        selectedEdgeCount += 1;
      }
    }
  }
  return [...selected];
}
