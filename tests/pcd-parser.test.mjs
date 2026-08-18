import assert from "node:assert/strict";
import test from "node:test";
import { inspectPcdHeader, parsePcd } from "../app/pcd.ts";

function encodeText(value) {
  return new TextEncoder().encode(value);
}

function joinBytes(...parts) {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  parts.forEach((part) => {
    output.set(part, offset);
    offset += part.length;
  });
  return output.buffer;
}

test("parses an ASCII PCD cloud", () => {
  const source = `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z intensity\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH 2\nHEIGHT 1\nPOINTS 2\nDATA ascii\n1 2 3 0.5\n-4 5 6 0.9\n`;
  const points = parsePcd(encodeText(source).buffer);
  assert.equal(points.length, 2);
  assert.deepEqual(points[0], { x: 1, y: 2, z: 3, r: 128, g: 188, b: 118, intensity: 0.5, sourceIndex: 0 });
  assert.equal(points[1].x, -4);
});

test("preserves optional surface normals", () => {
  const source = `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z normal_x normal_y normal_z\nSIZE 4 4 4 4 4 4\nTYPE F F F F F F\nCOUNT 1 1 1 1 1 1\nWIDTH 1\nHEIGHT 1\nPOINTS 1\nDATA ascii\n1 2 3 0 0.5 0.866\n`;
  const [point] = parsePcd(encodeText(source).buffer);
  assert.equal(point.nx, 0);
  assert.equal(point.ny, 0.5);
  assert.equal(point.nz, 0.866);
  assert.equal(point.sourceIndex, 0);
});

test("parses the standard binary XYZ layout used by production examples", () => {
  const header = encodeText("# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 2\nHEIGHT 1\nPOINTS 2\nDATA binary\n");
  const payload = new Uint8Array(24);
  const view = new DataView(payload.buffer);
  [1.25, -2.5, 3.75, 9, 8, 7].forEach((value, index) => view.setFloat32(index * 4, value, true));
  const points = parsePcd(joinBytes(header, payload));
  assert.equal(points.length, 2);
  assert.deepEqual(points.map(({ x, y, z }) => [x, y, z]), [[1.25, -2.5, 3.75], [9, 8, 7]]);
  assert.deepEqual(points.map(({ sourceIndex }) => sourceIndex), [0, 1]);
});

test("rejects binary-compressed PCD with a clear message", () => {
  const source = encodeText("FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nPOINTS 1\nDATA binary_compressed\n");
  assert.throws(() => parsePcd(source.buffer), /Binary-compressed PCD is not supported/);
});

test("rejects macOS AppleDouble metadata masquerading as a PCD", () => {
  const bytes = new Uint8Array([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]);
  assert.throws(() => parsePcd(bytes.buffer), /AppleDouble metadata/);
});

test("reads the authoritative point count without decoding the point payload", () => {
  const source = encodeText("FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 125000\nHEIGHT 1\nPOINTS 125000\nDATA binary\n");
  const header = inspectPcdHeader(source.buffer);
  assert.equal(header.declaredPoints, 125000);
  assert.equal(header.pointStride, 12);
  assert.equal(header.dataMode, "binary");
});

test("keeps source indices stable when an ASCII preview is decimated", () => {
  const rows = Array.from({ length: 50001 }, (_, index) => `${index} 0 0`).join("\n");
  const source = `FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 50001\nHEIGHT 1\nPOINTS 50001\nDATA ascii\n${rows}\n`;
  const points = parsePcd(encodeText(source).buffer);
  assert.equal(points[0].sourceIndex, 0);
  assert.equal(points[1].sourceIndex, 2);
});
