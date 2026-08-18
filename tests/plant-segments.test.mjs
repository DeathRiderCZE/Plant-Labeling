import assert from "node:assert/strict";
import test from "node:test";

import {
  applyChangesToSelectedPlant,
  createWholeScanPlant,
  findSegmentInteriorGaps,
  mergePlants,
  splitPlantBySelection,
} from "../app/plant-segments.ts";

test("creates one default plant containing the complete point cloud", () => {
  const plant = createWholeScanPlant([
    { x: 0, y: 0, z: 0, sourceIndex: 4 },
    { x: 1, y: 0, z: 0, sourceIndex: 8 },
  ], "whole-scan", "Plant 1");
  assert.equal(plant.id, "whole-scan");
  assert.deepEqual(plant.pointIndices, [4, 8]);
  assert.deepEqual(plant.parts, []);
});

test("splits a whole plant by the current point selection and preserves class parts", () => {
  const plants = [{
    id: "plant-1", name: "Plant 1", pointIndices: [1, 2, 3, 4], hidden: false, highlightBoundary: true,
    parts: [{ id: "leaf-1", name: "Leaf segment", labelId: "leaf", pointIndices: [1, 2, 3], hidden: false }],
  }];
  const next = splitPlantBySelection(plants, "plant-1", new Set([3, 4]), { id: "plant-2", name: "Plant 2" }, () => "leaf-2");
  assert.deepEqual(next.map((plant) => plant.pointIndices), [[1, 2], [3, 4]]);
  assert.deepEqual(next[0].parts[0].pointIndices, [1, 2]);
  assert.deepEqual(next[1].parts[0].pointIndices, [3]);
  assert.equal(next[1].parts[0].id, "leaf-2");
});

test("merges selected whole plants without discarding their class segments", () => {
  const plants = [
    { id: "plant-1", name: "Plant 1", pointIndices: [1, 2], hidden: false, highlightBoundary: true, parts: [{ id: "part-1", name: "Leaf", labelId: "leaf", pointIndices: [1], hidden: false }] },
    { id: "plant-2", name: "Plant 2", pointIndices: [3, 4], hidden: false, highlightBoundary: true, parts: [{ id: "part-2", name: "Stem", labelId: "stem", pointIndices: [3], hidden: false }] },
  ];
  const next = mergePlants(plants, new Set(["plant-1", "plant-2"]));
  assert.equal(next.length, 1);
  assert.deepEqual(next[0].pointIndices, [1, 2, 3, 4]);
  assert.deepEqual(next[0].parts.map((part) => part.id), ["part-1", "part-2"]);
});

test("creates and updates class segments inside the selected plant", () => {
  const plants = [{ id: "plant-1", name: "Plant 1", pointIndices: [1, 2, 3], hidden: false, highlightBoundary: false, parts: [] }];
  const next = applyChangesToSelectedPlant(plants, "plant-1", [{ index: 1, next: "leaf" }, { index: 99, next: "leaf" }], [{ id: "leaf", name: "Leaf" }]);
  assert.equal(next[0].parts.length, 1);
  assert.deepEqual(next[0].parts[0].pointIndices, [1]);
  assert.equal(next[0].parts[0].name, "Leaf segment");
});

test("fills only unlabeled points bracketed inside a segment", () => {
  const points = [
    { x: -1, y: 0, z: 0, sourceIndex: 1 },
    { x: 1, y: 0, z: 0, sourceIndex: 2 },
    { x: 0, y: -1, z: 0, sourceIndex: 3 },
    { x: 0, y: 1, z: 0, sourceIndex: 4 },
    { x: 0, y: 0, z: 0, sourceIndex: 5 },
    { x: 4, y: 4, z: 0, sourceIndex: 6 },
  ];
  assert.deepEqual(findSegmentInteriorGaps(points, [1, 2, 3, 4], [5, 6], new Map()), [5]);
  assert.deepEqual(findSegmentInteriorGaps(points, [1, 2, 3, 4], [5], new Map([[5, "leaf"]])), []);
});
