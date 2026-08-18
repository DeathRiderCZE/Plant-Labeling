export type Point3D = {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  intensity: number;
  nx?: number;
  ny?: number;
  nz?: number;
  sourceIndex?: number;
};

type PcdDataMode = "ascii" | "binary" | "binary_compressed";

type PcdField = {
  name: string;
  size: number;
  type: string;
  count: number;
  byteOffset: number;
  valueOffset: number;
};

const MAX_PREVIEW_POINTS = 50_000;
const MAX_HEADER_BYTES = 1024 * 1024;

export type PcdHeaderInfo = {
  dataMode: PcdDataMode;
  declaredPoints: number;
  pointStride: number;
};

function parsePackedRgb(value: number): [number, number, number] {
  const integer = Number.isInteger(value)
    ? value >>> 0
    : new Uint32Array(new Float32Array([value]).buffer)[0];
  return [(integer >> 16) & 255, (integer >> 8) & 255, integer & 255];
}

function parseHeader(buffer: ArrayBuffer) {
  const signature = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  if (signature.length === 4 && signature[0] === 0x00 && signature[1] === 0x05 && signature[2] === 0x16 && signature[3] === 0x07) {
    throw new Error("This is a macOS AppleDouble metadata file, not a point cloud. Upload the matching .pcd file without the ._ prefix.");
  }
  const headerLength = Math.min(buffer.byteLength, MAX_HEADER_BYTES);
  const headerSample = new TextDecoder("ascii").decode(new Uint8Array(buffer, 0, headerLength));
  const dataMatch = /(?:^|\r?\n)DATA\s+(ascii|binary|binary_compressed)\s*\r?\n/i.exec(headerSample);
  if (!dataMatch) throw new Error("The PCD header is incomplete or exceeds 1 MB.");

  const dataMode = dataMatch[1].toLowerCase() as PcdDataMode;
  const dataOffset = dataMatch.index + dataMatch[0].length;
  const headerLines = headerSample.slice(0, dataMatch.index).replace(/\r/g, "").split("\n");
  const values = new Map<string, string[]>();
  headerLines.forEach((line) => {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) return;
    const [key, ...parts] = clean.split(/\s+/);
    values.set(key.toUpperCase(), parts);
  });

  const names = (values.get("FIELDS") ?? values.get("FIELD") ?? []).map((name) => name.toLowerCase());
  if (!names.includes("x") || !names.includes("y") || !names.includes("z")) {
    throw new Error("The PCD file needs x, y, and z fields.");
  }
  const sizes = values.get("SIZE")?.map(Number) ?? names.map(() => 4);
  const types = values.get("TYPE")?.map((type) => type.toUpperCase()) ?? names.map(() => "F");
  const counts = values.get("COUNT")?.map(Number) ?? names.map(() => 1);
  if (sizes.length !== names.length || types.length !== names.length || counts.length !== names.length) {
    throw new Error("The PCD FIELDS, SIZE, TYPE, and COUNT declarations do not align.");
  }

  let byteOffset = 0;
  let valueOffset = 0;
  const fields: PcdField[] = names.map((name, index) => {
    const size = sizes[index];
    const count = counts[index];
    if (![1, 2, 4, 8].includes(size) || !Number.isInteger(count) || count < 1) {
      throw new Error(`Unsupported PCD field layout for ${name}.`);
    }
    const field = { name, size, type: types[index], count, byteOffset, valueOffset };
    byteOffset += size * count;
    valueOffset += count;
    return field;
  });

  const declaredPoints = Number(values.get("POINTS")?.[0]
    ?? (Number(values.get("WIDTH")?.[0] ?? 0) * Number(values.get("HEIGHT")?.[0] ?? 1)));
  return {
    dataMode,
    dataOffset,
    fields,
    pointStride: byteOffset,
    declaredPoints: Number.isFinite(declaredPoints) && declaredPoints > 0 ? Math.floor(declaredPoints) : 0,
  };
}

export function inspectPcdHeader(buffer: ArrayBuffer): PcdHeaderInfo {
  const { dataMode, declaredPoints, pointStride } = parseHeader(buffer);
  return { dataMode, declaredPoints, pointStride };
}

function readBinaryValue(view: DataView, offset: number, field: PcdField) {
  const littleEndian = true;
  if (field.type === "F" && field.size === 4) return view.getFloat32(offset, littleEndian);
  if (field.type === "F" && field.size === 8) return view.getFloat64(offset, littleEndian);
  if (field.type === "I" && field.size === 1) return view.getInt8(offset);
  if (field.type === "I" && field.size === 2) return view.getInt16(offset, littleEndian);
  if (field.type === "I" && field.size === 4) return view.getInt32(offset, littleEndian);
  if (field.type === "I" && field.size === 8) return Number(view.getBigInt64(offset, littleEndian));
  if (field.type === "U" && field.size === 1) return view.getUint8(offset);
  if (field.type === "U" && field.size === 2) return view.getUint16(offset, littleEndian);
  if (field.type === "U" && field.size === 4) return view.getUint32(offset, littleEndian);
  if (field.type === "U" && field.size === 8) return Number(view.getBigUint64(offset, littleEndian));
  throw new Error(`Unsupported PCD scalar type ${field.type}${field.size * 8}.`);
}

function createPoint(readValue: (field: PcdField) => number, fields: PcdField[], sourceIndex: number): Point3D | null {
  const fieldByName = new Map(fields.map((field) => [field.name, field]));
  const value = (name: string, fallback = 0) => {
    const field = fieldByName.get(name);
    return field ? readValue(field) : fallback;
  };
  const x = value("x", Number.NaN);
  const y = value("y", Number.NaN);
  const z = value("z", Number.NaN);
  const normalX = value("normal_x", Number.NaN);
  const normalY = value("normal_y", Number.NaN);
  const normalZ = value("normal_z", Number.NaN);
  if (![x, y, z].every(Number.isFinite)) return null;

  let color: [number, number, number] = [128, 188, 118];
  const packedField = fieldByName.get("rgb") ?? fieldByName.get("rgba");
  if (packedField) color = parsePackedRgb(readValue(packedField));
  if (fieldByName.has("r") && fieldByName.has("g") && fieldByName.has("b")) {
    color = [value("r", 128), value("g", 188), value("b", 118)];
  }
  return {
    x,
    y,
    z,
    r: Math.max(0, Math.min(255, color[0])),
    g: Math.max(0, Math.min(255, color[1])),
    b: Math.max(0, Math.min(255, color[2])),
    intensity: value("intensity", 1),
    sourceIndex,
    ...(Number.isFinite(normalX) && Number.isFinite(normalY) && Number.isFinite(normalZ)
      ? { nx: normalX, ny: normalY, nz: normalZ }
      : {}),
  };
}

export function parsePcd(buffer: ArrayBuffer): Point3D[] {
  const header = parseHeader(buffer);
  if (header.dataMode === "binary_compressed") {
    throw new Error("Binary-compressed PCD is not supported yet. Use ASCII or standard binary PCD.");
  }

  const points: Point3D[] = [];
  if (header.dataMode === "ascii") {
    const content = new TextDecoder().decode(new Uint8Array(buffer, header.dataOffset));
    const rows = content.replace(/\r/g, "").split("\n").filter((line) => line.trim() && !line.trim().startsWith("#"));
    const stride = Math.max(1, Math.ceil(rows.length / MAX_PREVIEW_POINTS));
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += stride) {
      const row = rows[rowIndex].trim().split(/\s+/).map(Number);
      const point = createPoint((field) => row[field.valueOffset], header.fields, rowIndex);
      if (point) points.push(point);
    }
  } else {
    if (!header.pointStride) throw new Error("The PCD point stride is zero.");
    const availablePoints = Math.floor((buffer.byteLength - header.dataOffset) / header.pointStride);
    const totalPoints = header.declaredPoints ? Math.min(header.declaredPoints, availablePoints) : availablePoints;
    const stride = Math.max(1, Math.ceil(totalPoints / MAX_PREVIEW_POINTS));
    const view = new DataView(buffer);
    for (let pointIndex = 0; pointIndex < totalPoints; pointIndex += stride) {
      const baseOffset = header.dataOffset + pointIndex * header.pointStride;
      const point = createPoint(
        (field) => readBinaryValue(view, baseOffset + field.byteOffset, field),
        header.fields,
        pointIndex,
      );
      if (point) points.push(point);
    }
  }

  if (!points.length) throw new Error("No valid points were found in the PCD file.");
  return points;
}
