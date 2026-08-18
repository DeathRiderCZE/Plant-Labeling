import assert from "node:assert/strict";
import test from "node:test";

import { clusterPointCloudPlants } from "../app/plant-clustering.ts";

function cloudAround(offset, sourceOffset) {
  return Array.from({ length: 24 }, (_, index) => ({
    x: offset + index % 4 * 0.01,
    y: Math.floor(index / 4) % 3 * 0.01,
    z: Math.floor(index / 12) * 0.01,
    sourceIndex: sourceOffset + index,
  }));
}

test("clusters an unlabeled point cloud into spatially disconnected plants", () => {
  const points = [...cloudAround(-1, 100), ...cloudAround(1, 200)];
  const clusters = clusterPointCloudPlants(points, 5);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].pointIndices.length, 24);
  assert.equal(clusters[1].pointIndices.length, 24);
  assert.ok(clusters[0].pointIndices.every((index) => index >= 100 && index < 124));
  assert.ok(clusters[1].pointIndices.every((index) => index >= 200 && index < 224));
});

test("keeps the number of automatic plants bounded", () => {
  const points = Array.from({ length: 8 }, (_, index) => ({ x: index * 10, y: 0, z: 0, sourceIndex: index }));
  const clusters = clusterPointCloudPlants(points, 5);
  assert.equal(clusters.length, 1, "isolated noise is attached to one substantial plant");
  assert.deepEqual(clusters[0].pointIndices.sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
});
