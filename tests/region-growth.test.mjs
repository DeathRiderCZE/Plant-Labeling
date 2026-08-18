import assert from "node:assert/strict";
import test from "node:test";
import { regionGrow } from "../app/region-growth.ts";

function point(x, y = 0, z = 0) {
  return { x, y, z, r: 128, g: 128, b: 128 };
}

test("smooth growth does not bridge from an isolated seed into a dense cloud", () => {
  const denseCloud = Array.from({ length: 16 }, (_, index) => point(0.18 + index * 0.01));
  const points = [point(0), ...denseCloud, point(1)];

  const regularSelection = regionGrow(points, 0, 120);
  const smoothSelection = regionGrow(points, 0, 120, { smooth: true });

  assert.ok(regularSelection.length > 1);
  assert.deepEqual(smoothSelection, [0]);
});

test("smooth growth follows normally spaced connected points", () => {
  const points = Array.from({ length: 20 }, (_, index) => point(index * 0.01));
  const selection = regionGrow(points, 8, 120, { smooth: true });
  assert.equal(selection.length, points.length);
});
