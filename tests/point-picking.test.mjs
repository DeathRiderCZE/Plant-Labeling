import assert from "node:assert/strict";
import test from "node:test";

import { cameraDepthSizeScale, pickFrontmostProjectedPoint } from "../app/point-picking.ts";

test("camera-distance sizing makes near points larger than far points", () => {
  assert.ok(cameraDepthSizeScale(10, 0, 10) > cameraDepthSizeScale(0, 0, 10));
  assert.equal(cameraDepthSizeScale(-5, 0, 10), cameraDepthSizeScale(0, 0, 10));
});

test("overlapping point picking favors the layer closest to the camera", () => {
  const far = { id: "far", x: 100, y: 100, depth: 2, radius: 3 };
  const near = { id: "near", x: 102, y: 100, depth: 9, radius: 3 };
  assert.equal(pickFrontmostProjectedPoint([far, near], 100, 100, 12)?.id, "near");
});

test("point picking still respects an unambiguous screen position", () => {
  const intended = { id: "intended", x: 20, y: 20, depth: 1, radius: 2 };
  const unrelated = { id: "unrelated", x: 35, y: 20, depth: 20, radius: 2 };
  assert.equal(pickFrontmostProjectedPoint([intended, unrelated], 20, 20, 20)?.id, "intended");
});
