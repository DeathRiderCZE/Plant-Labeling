export type AnnotationClass = {
  id: string;
  name: string;
  color: string;
};

export type CanopyPlantPart = {
  id: string;
  name: string;
  labelId: string;
  pointIndices: number[];
  hidden: boolean;
};

export type CanopyPlant = {
  id: string;
  name: string;
  pointIndices: number[];
  hidden: boolean;
  highlightBoundary: boolean;
  parts: CanopyPlantPart[];
};

type SegmentsAnnotation = {
  id: number;
  track_id?: number;
  category_id: number;
  attributes?: Record<string, unknown>;
};

type SegmentsCategory = { id: number; name: string; color?: number[] | string };
type ParsedSegmentsLabel = {
  format_version?: string;
  annotations?: SegmentsAnnotation[];
  point_annotations?: number[];
  canopy?: CanopyPointCloudAnnotation["canopy"];
};

export type ParsedPointCloudAnnotation = {
  assignments: Map<number, string>;
  plants: CanopyPlant[];
  classes: AnnotationClass[];
  sampleName?: string;
};

export type CanopyPointCloudAnnotation = {
  format_version: "0.1";
  annotations: SegmentsAnnotation[];
  point_annotations: number[];
  canopy: {
    format_version: "1.0";
    source: "Canopy";
    point_cloud: { file_name: string; point_count: number };
    categories: Array<{ id: number; key: string; name: string; color: string }>;
    plants: Array<{
      id: string;
      name: string;
      point_indices: number[];
      hidden: boolean;
      highlight_boundary: boolean;
      parts: Array<{ id: string; name: string; class_key: string; annotation_id: number; hidden: boolean }>;
    }>;
  };
};

export function buildPointCloudAnnotation(
  fileName: string,
  pointCount: number,
  classes: AnnotationClass[],
  assignments: Map<number, string>,
  plants: CanopyPlant[],
): CanopyPointCloudAnnotation {
  const labeledClasses = classes.filter((item) => item.id !== "none");
  const categoryByKey = new Map(labeledClasses.map((item, index) => [item.id, index + 1]));
  const pointAnnotations = new Array<number>(Math.max(0, pointCount)).fill(0);
  const annotations: SegmentsAnnotation[] = [];
  const claimed = new Set<number>();
  let nextAnnotationId = 1;

  const exportedPlants = plants.map((plant) => ({
    id: plant.id,
    name: plant.name,
    point_indices: plant.pointIndices,
    hidden: plant.hidden,
    highlight_boundary: plant.highlightBoundary,
    parts: plant.parts.flatMap((part) => {
      const categoryId = categoryByKey.get(part.labelId);
      if (!categoryId) return [];
      const annotationId = nextAnnotationId++;
      annotations.push({ id: annotationId, track_id: annotationId, category_id: categoryId });
      part.pointIndices.forEach((index) => {
        if (index >= 0 && index < pointAnnotations.length && assignments.get(index) === part.labelId) {
          pointAnnotations[index] = annotationId;
          claimed.add(index);
        }
      });
      return [{ id: part.id, name: part.name, class_key: part.labelId, annotation_id: annotationId, hidden: part.hidden }];
    }),
  }));

  labeledClasses.forEach((item) => {
    const remaining = [...assignments.entries()].filter(([index, labelId]) => labelId === item.id && !claimed.has(index));
    if (!remaining.length) return;
    const annotationId = nextAnnotationId++;
    annotations.push({ id: annotationId, track_id: annotationId, category_id: categoryByKey.get(item.id)! });
    remaining.forEach(([index]) => {
      if (index >= 0 && index < pointAnnotations.length) pointAnnotations[index] = annotationId;
    });
  });

  return {
    format_version: "0.1",
    annotations,
    point_annotations: pointAnnotations,
    canopy: {
      format_version: "1.0",
      source: "Canopy",
      point_cloud: { file_name: fileName, point_count: pointAnnotations.length },
      categories: labeledClasses.map((item, index) => ({ id: index + 1, key: item.id, name: item.name, color: item.color })),
      plants: exportedPlants,
    },
  };
}

export function parsePointCloudAnnotation(
  value: unknown,
  pointCount: number,
  classes: AnnotationClass[],
  fileName?: string,
): ParsedPointCloudAnnotation {
  if (!value || typeof value !== "object") throw new Error("Annotation JSON must contain an object.");
  const root = value as Record<string, unknown>;
  let record = root as ParsedSegmentsLabel;
  let categories: SegmentsCategory[] = [];
  let sampleName: string | undefined;

  const dataset = root.dataset && typeof root.dataset === "object" ? root.dataset as Record<string, unknown> : null;
  if (dataset) {
    const attributes = dataset.task_attributes && typeof dataset.task_attributes === "object"
      ? dataset.task_attributes as Record<string, unknown> : null;
    categories = Array.isArray(attributes?.categories) ? attributes.categories.filter(validCategory) : [];
    const samples = Array.isArray(dataset.samples) ? dataset.samples.filter((sample): sample is Record<string, unknown> => Boolean(sample) && typeof sample === "object") : [];
    const wanted = fileName?.toLocaleLowerCase();
    const sample = samples.find((candidate) => String(candidate.name ?? "").toLocaleLowerCase() === wanted)
      ?? (samples.length === 1 ? samples[0] : undefined);
    if (!sample) {
      throw new Error(fileName
        ? `The Segments.ai export does not contain a sample named ${fileName}.`
        : "This Segments.ai export contains multiple samples; choose the matching PCD file.");
    }
    sampleName = String(sample.name ?? "") || undefined;
    const labels = sample.labels && typeof sample.labels === "object" ? sample.labels as Record<string, unknown> : null;
    const preferred = labels?.["ground-truth"] ?? (labels ? Object.values(labels)[0] : null);
    const labelWrapper = preferred && typeof preferred === "object" ? preferred as Record<string, unknown> : null;
    record = (labelWrapper?.attributes && typeof labelWrapper.attributes === "object" ? labelWrapper.attributes : labelWrapper) as ParsedSegmentsLabel;
  } else if (root.label && typeof root.label === "object") {
    record = root.label as ParsedSegmentsLabel;
  }
  if (record.format_version !== "0.1" || !Array.isArray(record.annotations) || !Array.isArray(record.point_annotations)) {
    throw new Error("Unsupported annotation JSON. Expected Segments.ai point-cloud segmentation format 0.1.");
  }
  if (record.point_annotations.length !== pointCount) {
    throw new Error(`Annotation point count (${record.point_annotations.length}) does not match the PCD (${pointCount}).`);
  }
  const importedClasses = [...classes];
  const classByCategory = new Map<number, string>();
  record.canopy?.categories?.forEach((category) => classByCategory.set(category.id, category.key));
  if (!classByCategory.size && categories.length) {
    categories.forEach((category) => {
      const existing = importedClasses.find((item) => normalizeClassName(item.name) === normalizeClassName(category.name));
      const key = existing?.id ?? uniqueClassKey(category.name, category.id, importedClasses);
      if (!existing) importedClasses.push({ id: key, name: category.name.trim(), color: categoryColor(category.color, category.id) });
      classByCategory.set(category.id, key);
    });
  }
  if (!classByCategory.size) importedClasses.filter((item) => item.id !== "none").forEach((item, index) => classByCategory.set(index + 1, item.id));
  const classByAnnotation = new Map(record.annotations.map((annotation) => [annotation.id, classByCategory.get(annotation.category_id)]));
  const assignments = new Map<number, string>();
  record.point_annotations.forEach((annotationId, index) => {
    if (!Number.isInteger(annotationId) || annotationId < 0) throw new Error("point_annotations contains an invalid object id.");
    const labelId = classByAnnotation.get(annotationId);
    if (annotationId !== 0 && !labelId) throw new Error(`Annotation object ${annotationId} does not map to a known class.`);
    if (annotationId !== 0 && labelId) assignments.set(index, labelId);
  });
  const pointsByAnnotation = new Map<number, number[]>();
  record.point_annotations.forEach((annotationId, index) => {
    if (!annotationId) return;
    const indices = pointsByAnnotation.get(annotationId) ?? [];
    indices.push(index);
    pointsByAnnotation.set(annotationId, indices);
  });
  const usedPartAnnotations = new Set<number>();
  const plants: CanopyPlant[] = (record.canopy?.plants ?? []).map((plant) => ({
    id: plant.id,
    name: plant.name,
    pointIndices: Array.isArray(plant.point_indices)
      ? plant.point_indices.filter((index) => Number.isInteger(index) && index >= 0 && index < pointCount)
      : [...new Set(plant.parts.flatMap((part) => pointsByAnnotation.get(part.annotation_id) ?? []))],
    hidden: Boolean(plant.hidden),
    highlightBoundary: Boolean(plant.highlight_boundary),
    parts: plant.parts.map((part) => {
      if (usedPartAnnotations.has(part.annotation_id)) throw new Error(`Annotation object ${part.annotation_id} is assigned to more than one plant part.`);
      if (classByAnnotation.get(part.annotation_id) !== part.class_key) throw new Error(`Plant part ${part.name} does not match its annotation class.`);
      usedPartAnnotations.add(part.annotation_id);
      return {
        id: part.id,
        name: part.name,
        labelId: part.class_key,
        pointIndices: pointsByAnnotation.get(part.annotation_id) ?? [],
        hidden: Boolean(part.hidden),
      };
    }),
  }));
  return { assignments, plants, classes: importedClasses, sampleName };
}

export function isSegmentsDatasetExport(value: unknown): value is { dataset: { samples: unknown[] } } {
  if (!value || typeof value !== "object") return false;
  const dataset = (value as Record<string, unknown>).dataset;
  return Boolean(dataset && typeof dataset === "object" && Array.isArray((dataset as Record<string, unknown>).samples));
}

export function buildSegmentsDatasetExport(
  datasetName: string,
  classes: AnnotationClass[],
  samples: Array<{ name: string; annotation: CanopyPointCloudAnnotation }>,
) {
  return {
    name: `${datasetName} Canopy export`,
    description: "Segments.ai 0.1 point-cloud segmentation export with Canopy plant and segment metadata.",
    created_at: new Date().toISOString(),
    dataset: {
      name: datasetName,
      task_type: "pointcloud-segmentation",
      task_attributes: {
        format_version: "0.1",
        categories: classes.filter((item) => item.id !== "none").map((item, index) => ({ id: index + 1, name: item.name, color: hexToRgb(item.color) })),
      },
      samples: samples.map(({ name, annotation }) => ({
        name,
        labels: { "ground-truth": { label_status: annotation.point_annotations.some(Boolean) ? "LABELED" : "UNLABELED", attributes: annotation } },
      })),
    },
  };
}

function validCategory(value: unknown): value is SegmentsCategory {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return Number.isInteger(item.id) && typeof item.name === "string" && Boolean(item.name.trim());
}

function normalizeClassName(value: string) {
  return value.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, "");
}

function uniqueClassKey(name: string, categoryId: number, classes: AnnotationClass[]) {
  const base = name.toLocaleLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `category-${categoryId}`;
  const identifiers = new Set(classes.map((item) => item.id));
  let key = base;
  let suffix = 2;
  while (identifiers.has(key)) key = `${base}-${suffix++}`;
  return key;
}

function categoryColor(value: number[] | string | undefined, seed: number) {
  if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) return value;
  if (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every((item) => Number.isFinite(item))) {
    return `#${value.slice(0, 3).map((item) => Math.max(0, Math.min(255, Math.round(item))).toString(16).padStart(2, "0")).join("")}`;
  }
  const palette = ["#5aa7d8", "#d86f45", "#d4af4f", "#986cc2", "#6eae69", "#d5759a"];
  return palette[Math.abs(seed) % palette.length];
}

function hexToRgb(value: string) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  return match ? match.slice(1).map((part) => Number.parseInt(part, 16)) : [128, 128, 128];
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16(target: number[], value: number) {
  target.push(value & 255, value >>> 8 & 255);
}

function writeU32(target: number[], value: number) {
  target.push(value & 255, value >>> 8 & 255, value >>> 16 & 255, value >>> 24 & 255);
}

export function createZip(files: Array<{ name: string; content: Uint8Array }>) {
  const encoder = new TextEncoder();
  const output: number[] = [];
  const central: number[] = [];
  files.forEach((file) => {
    const name = encoder.encode(file.name.replaceAll("\\", "/"));
    const checksum = crc32(file.content);
    const offset = output.length;
    writeU32(output, 0x04034b50); writeU16(output, 20); writeU16(output, 0x0800); writeU16(output, 0);
    writeU16(output, 0); writeU16(output, 0); writeU32(output, checksum); writeU32(output, file.content.length); writeU32(output, file.content.length);
    writeU16(output, name.length); writeU16(output, 0); output.push(...name, ...file.content);
    writeU32(central, 0x02014b50); writeU16(central, 20); writeU16(central, 20); writeU16(central, 0x0800); writeU16(central, 0);
    writeU16(central, 0); writeU16(central, 0); writeU32(central, checksum); writeU32(central, file.content.length); writeU32(central, file.content.length);
    writeU16(central, name.length); writeU16(central, 0); writeU16(central, 0); writeU16(central, 0); writeU16(central, 0); writeU32(central, 0); writeU32(central, offset);
    central.push(...name);
  });
  const centralOffset = output.length;
  output.push(...central);
  writeU32(output, 0x06054b50); writeU16(output, 0); writeU16(output, 0); writeU16(output, files.length); writeU16(output, files.length);
  writeU32(output, central.length); writeU32(output, centralOffset); writeU16(output, 0);
  return new Blob([new Uint8Array(output)], { type: "application/zip" });
}
