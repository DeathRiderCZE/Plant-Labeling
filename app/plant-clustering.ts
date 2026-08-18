import type { Point3D } from "./pcd";
import { createRegionGrowthIndex, regionGrow } from "./region-growth.ts";

export type PlantCluster = { pointIndices: number[]; center: { x: number; y: number; z: number } };

function centerOf(points: Point3D[], indices: number[]) {
  const total = indices.reduce((sum, index) => {
    const point = points[index];
    return { x: sum.x + point.x, y: sum.y + point.y, z: sum.z + point.z };
  }, { x: 0, y: 0, z: 0 });
  const count = Math.max(1, indices.length);
  return { x: total.x / count, y: total.y / count, z: total.z / count };
}

function squaredDistance(first: PlantCluster["center"], second: PlantCluster["center"]) {
  return (first.x - second.x) ** 2 + (first.y - second.y) ** 2 + (first.z - second.z) ** 2;
}

/**
 * Finds spatially disconnected point-cloud components and keeps at most the
 * requested number of plant instances. Small disconnected fragments are
 * attached to the nearest substantial component instead of becoming noise.
 */
export function clusterPointCloudPlants(points: Point3D[], maximumPlants = 5): PlantCluster[] {
  if (!points.length || maximumPlants < 1) return [];
  const growthIndex = createRegionGrowthIndex(points);
  const visited = new Uint8Array(points.length);
  const components: PlantCluster[] = [];

  for (let seedIndex = 0; seedIndex < points.length; seedIndex += 1) {
    if (visited[seedIndex]) continue;
    const indices = regionGrow(points, seedIndex, 12, { growthIndex, smooth: false })
      .filter((index) => !visited[index]);
    if (!indices.length) indices.push(seedIndex);
    indices.forEach((index) => { visited[index] = 1; });
    components.push({ pointIndices: indices, center: centerOf(points, indices) });
  }

  components.sort((first, second) => second.pointIndices.length - first.pointIndices.length);
  const meaningfulMinimum = Math.max(8, Math.floor(points.length * 0.002));
  const substantial = components.filter((component) => component.pointIndices.length >= meaningfulMinimum);
  const plantCount = Math.min(maximumPlants, Math.max(1, substantial.length));
  const plants = components.slice(0, plantCount).map((component) => ({
    pointIndices: [...component.pointIndices],
    center: { ...component.center },
  }));

  components.slice(plantCount).forEach((component) => {
    let targetIndex = 0;
    let nearest = Infinity;
    plants.forEach((plant, index) => {
      const distance = squaredDistance(plant.center, component.center);
      if (distance < nearest) { nearest = distance; targetIndex = index; }
    });
    const target = plants[targetIndex];
    target.pointIndices.push(...component.pointIndices);
    target.center = centerOf(points, target.pointIndices);
  });

  return plants
    .map((plant) => ({
      pointIndices: plant.pointIndices.map((index) => points[index].sourceIndex ?? index),
      center: plant.center,
    }))
    .sort((first, second) => first.center.x - second.center.x || first.center.y - second.center.y);
}
