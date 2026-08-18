import assert from "node:assert/strict";
import test from "node:test";

import { buildPointCloudAnnotation, buildSegmentsDatasetExport, createZip, parsePointCloudAnnotation } from "../app/annotation-format.ts";

const classes = [
  { id: "none", name: "None", color: "#7d8a84" },
  { id: "leaf", name: "Leaf", color: "#8bd450" },
  { id: "stem", name: "Stem", color: "#e6bb55" },
];

test("round-trips Segments.ai point annotations with Canopy plant instances", () => {
  const assignments = new Map([[0, "leaf"], [1, "leaf"], [2, "stem"], [4, "leaf"]]);
  const plants = [{
    id: "plant-1",
    name: "Plant 1",
    pointIndices: [0, 1, 2],
    hidden: false,
    highlightBoundary: true,
    parts: [
      { id: "leaf-1", name: "Leaf 1", labelId: "leaf", pointIndices: [0, 1], hidden: false },
      { id: "stem-1", name: "Stem 1", labelId: "stem", pointIndices: [2], hidden: true },
    ],
  }];

  const exported = buildPointCloudAnnotation("sample.pcd", 5, classes, assignments, plants);
  assert.equal(exported.format_version, "0.1");
  assert.equal(exported.point_annotations.length, 5);
  assert.equal(exported.point_annotations[3], 0);
  assert.equal(exported.canopy.plants[0].parts.length, 2);
  assert.deepEqual(exported.canopy.plants[0].point_indices, [0, 1, 2]);
  assert.notEqual(exported.point_annotations[0], exported.point_annotations[4], "unassigned class points remain a separate object");

  const imported = parsePointCloudAnnotation(exported, 5, classes);
  assert.deepEqual([...imported.assignments], [...assignments]);
  assert.equal(imported.plants[0].name, "Plant 1");
  assert.deepEqual(imported.plants[0].pointIndices, [0, 1, 2]);
  assert.deepEqual(imported.plants[0].parts[0].pointIndices, [0, 1]);
  assert.equal(imported.plants[0].parts[1].hidden, true);
});

test("rejects annotation files whose point order cannot match the PCD", () => {
  const exported = buildPointCloudAnnotation("sample.pcd", 3, classes, new Map(), []);
  assert.throws(() => parsePointCloudAnnotation(exported, 4, classes), /does not match the PCD/);
});

test("imports a complete Segments.ai dataset export and creates missing classes", () => {
  const wrapped = {
    name: "Tomato export",
    dataset: {
      task_type: "pointcloud-segmentation",
      task_attributes: { categories: [
        { id: 1, name: "Embryonic leaf", color: [0, 113, 188] },
        { id: 2, name: "Leaf", color: [216, 82, 24] },
      ] },
      samples: [{
        name: "sample.pcd",
        labels: { "ground-truth": { label_status: "LABELED", attributes: {
          annotations: [{ id: 1, category_id: 1, attributes: {} }, { id: 2, category_id: 2, attributes: {} }],
          point_annotations: [1, 2, 0],
          format_version: "0.1",
        } } },
      }],
    },
  };
  const imported = parsePointCloudAnnotation(wrapped, 3, classes, "sample.pcd");
  const embryonic = imported.classes.find((item) => item.name === "Embryonic leaf");
  assert.ok(embryonic);
  assert.equal(embryonic.color, "#0071bc");
  assert.equal(imported.assignments.get(0), embryonic.id);
  assert.equal(imported.assignments.get(1), "leaf");
  assert.equal(imported.sampleName, "sample.pcd");
});

test("exports a complete Segments.ai dataset wrapper", () => {
  const annotation = buildPointCloudAnnotation("sample.pcd", 2, classes, new Map([[0, "leaf"]]), []);
  const exported = buildSegmentsDatasetExport("Tomatoes", classes, [{ name: "sample.pcd", annotation }]);
  assert.equal(exported.dataset.task_type, "pointcloud-segmentation");
  assert.equal(exported.dataset.samples[0].labels["ground-truth"].attributes.format_version, "0.1");
  assert.deepEqual(exported.dataset.task_attributes.categories[0].color, [139, 212, 80]);
});

test("creates a standards-readable ZIP container", async () => {
  const zip = createZip([{ name: "sample.txt", content: new TextEncoder().encode("canopy") }]);
  const bytes = new Uint8Array(await zip.arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
  assert.match(new TextDecoder().decode(bytes), /sample\.txt/);
});
