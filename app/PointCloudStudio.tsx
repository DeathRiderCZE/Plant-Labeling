"use client";

import {
  ChangeEvent,
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  WheelEvent as ReactWheelEvent,
} from "react";
import { inspectPcdHeader, parsePcd, type Point3D } from "./pcd";
import { createNormalIndex, createRegionGrowthIndex, regionGrow, type NormalIndex, type RegionGrowthIndex } from "./region-growth";
import { buildPointCloudAnnotation, buildSegmentsDatasetExport, createZip, isSegmentsDatasetExport, parsePointCloudAnnotation, type CanopyPlant } from "./annotation-format";
import { clusterPointCloudPlants } from "./plant-clustering";
import {
  applyChangesToSelectedPlant,
  createWholeScanPlant,
  findSegmentInteriorGaps,
  mergePlants,
  splitPlantBySelection,
} from "./plant-segments";
import { cameraDepthSizeScale, pickFrontmostProjectedPoint } from "./point-picking";

type Label = {
  id: string;
  name: string;
  color: string;
  shortcut: string;
};

type Tool = "inspect" | "brush" | "eraser" | "box" | "lasso" | "region-grow" | "controlled-region-grow";
type BoxShape = "rectangle" | "ellipse";
type ViewName = "top" | "bottom" | "left" | "right" | "front" | "back";
type AnnotationMode = "paint" | "select";
type SelectionOperation = "rewrite" | "add" | "subtract" | "intersect";
type FileWorkflowState = "unlabeled" | "in_progress" | "in_review" | "finished" | "needs_revisit";
type FileSort = "name" | "updated" | "points" | "size" | "status";
type ModifiedFilter = "any" | "day" | "week" | "month";
type PointCountFilter = "any" | "under-10k" | "10k-50k" | "over-50k";

type ToolPreset = {
  id: string;
  name: string;
  base: Tool;
  radius: number;
  depthTolerance: number;
  spacing: number;
  visibleOnly: boolean;
  normalAware: boolean;
  normalAngle: number;
  smoothGrowth: boolean;
  boxShape: BoxShape;
  rightClickPivot: boolean;
  hidden: boolean;
  isDefault: boolean;
};

type FileEntry = {
  kind: "file";
  id: string;
  name: string;
  seed?: number;
  variant?: number;
  source: "demo" | "upload";
  cloudBacked?: boolean;
  workflowStatus: FileWorkflowState;
  labeledPercent: number;
  pointCount?: number;
  sizeBytes?: number;
  version?: number;
  sortOrder?: number;
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: string;
};

type FolderEntry = {
  kind: "folder";
  id: string;
  name: string;
  color: string;
  children: TreeNode[];
  sortOrder?: number;
};

type TreeNode = FileEntry | FolderEntry;
type TrashEntry = { node: TreeNode; parentId: string | null };
type SelectionStep = { id: string; source: string; operation: SelectionOperation; count: number; selection: number[] };
type SelectionSnapshot = { selected: Set<number>; steps: SelectionStep[]; cursor: number };
type SharedHistoryEvent = { id: string; actor: string; summary: string; timestamp: string; labelId: string; pointCount: number; version: number };
type SharedHistorySession = { id: string; contributors: string[]; events: SharedHistoryEvent[]; closed: boolean };
type FileOperationSnapshot = { tree: TreeNode[]; trash: TrashEntry[] };

type WorkspaceSnapshot = {
  assignments: Map<number, string>;
  historyBase: Map<number, string>;
  history: HistoryEntry[];
  historyCursor: number;
  cloudVersions: CloudVersion[];
  fileVersion: number;
  saveState: "saved" | "saving" | "local";
};

type NavigationAction = "pan" | "rotate" | "none";

type ControlSettings = {
  pointSize: number;
  orbitSensitivity: number;
  panSensitivity: number;
  zoomSensitivity: number;
  lensDistance: number;
  rightMouseAction: NavigationAction;
  middleMouseAction: NavigationAction;
  backgroundColor: string;
  floorColor: string;
  floorUndersideColor: string;
  shiftRightPan: boolean;
  showFloor: boolean;
  showAxes: boolean;
  showPointDistances: boolean;
  showCameraDepth: boolean;
};

type HistoryChange = {
  index: number;
  previous?: string;
  next?: string;
};

type HistoryEntry = {
  id: string;
  labelId: string;
  summary: string;
  timestamp: string;
  changes: HistoryChange[];
  actor: string;
  syncStatus: "pending" | "saved" | "error";
  kind?: "edit" | "selection-session";
  selectionSteps?: SelectionStep[];
  disabled?: boolean;
};

type CloudVersion = {
  version: number;
  actor: string;
  timestamp: string;
  summary: string;
  assignments: Map<number, string>;
};

type ProjectedPoint = {
  index: number;
  sourceIndex: number;
  x: number;
  y: number;
  depth: number;
  radius: number;
};

type ScreenPoint = { x: number; y: number };
type ControlledGrowthSeed = { id: string; pointIndex: number; sensitivity: number; indices: number[]; labelId: string; showMarker: boolean };

class SaveConflictError extends Error {
  constructor(readonly currentVersion: number) {
    super("The point cloud changed in another session");
  }
}

const DEFAULT_LABELS: Label[] = [
  { id: "none", name: "None", color: "#7d8a84", shortcut: "q" },
  { id: "leaf", name: "Leaf", color: "#8bd450", shortcut: "w" },
  { id: "stem", name: "Stem", color: "#e6bb55", shortcut: "e" },
  { id: "root", name: "Root", color: "#d98252", shortcut: "r" },
  { id: "petiole", name: "Petiole", color: "#b99ae8", shortcut: "t" },
];

function wholeScanPlantId(fileId: string) {
  let hash = 2166136261;
  for (let index = 0; index < fileId.length; index += 1) {
    hash ^= fileId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `whole-scan-${(hash >>> 0).toString(36)}-${fileId.length}`;
}

const DEFAULT_TOOLS: ToolPreset[] = [
  { id: "inspect", name: "Inspect", base: "inspect", radius: 12, depthTolerance: 100, spacing: 1, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: true },
  { id: "soft-brush", name: "Brush", base: "brush", radius: 26, depthTolerance: 8, spacing: 7, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: true },
  { id: "eraser", name: "Eraser", base: "eraser", radius: 24, depthTolerance: 8, spacing: 6, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: true },
  { id: "box", name: "Box", base: "box", radius: 20, depthTolerance: 100, spacing: 1, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: true },
  { id: "lasso", name: "Lasso", base: "lasso", radius: 20, depthTolerance: 100, spacing: 1, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: true },
  { id: "region-growth", name: "Region growth", base: "region-grow", radius: 18, depthTolerance: 35, spacing: 1, visibleOnly: true, normalAware: true, normalAngle: 28, smoothGrowth: true, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: true },
  { id: "controlled-region-growth", name: "Controlled region growth", base: "controlled-region-grow", radius: 18, depthTolerance: 35, spacing: 1, visibleOnly: true, normalAware: true, normalAngle: 28, smoothGrowth: true, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: true },
];

function normalizeToolPresets(value: unknown): ToolPreset[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) return null;
  const validTools = new Set<Tool>(["inspect", "brush", "eraser", "box", "lasso", "region-grow", "controlled-region-grow"]);
  const result: ToolPreset[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const preset = raw as Partial<ToolPreset>;
    if (typeof preset.id !== "string" || !preset.id || typeof preset.name !== "string" || !preset.name.trim()
      || typeof preset.base !== "string" || !validTools.has(preset.base as Tool)) return null;
    const numberInRange = (number: unknown, minimum: number, maximum: number) => typeof number === "number" && Number.isFinite(number) && number >= minimum && number <= maximum;
    if (!numberInRange(preset.radius, 1, 200) || !numberInRange(preset.depthTolerance, 1, 100)
      || !numberInRange(preset.spacing, 1, 100) || !numberInRange(preset.normalAngle, 1, 180)) return null;
    result.push({
      id: preset.id.slice(0, 120), name: preset.name.trim().slice(0, 80), base: preset.base as Tool,
      radius: preset.radius!,
      depthTolerance: preset.base === "brush" || preset.base === "eraser"
        ? ((preset.id === "soft-brush" || preset.id === "eraser") && preset.depthTolerance === 55 ? 8 : Math.min(25, preset.depthTolerance!))
        : preset.depthTolerance!,
      spacing: preset.spacing!,
      visibleOnly: Boolean(preset.visibleOnly), normalAware: Boolean(preset.normalAware), normalAngle: preset.normalAngle!,
      smoothGrowth: Boolean(preset.smoothGrowth), boxShape: preset.boxShape === "ellipse" ? "ellipse" : "rectangle",
      rightClickPivot: preset.rightClickPivot !== false, hidden: Boolean(preset.hidden), isDefault: Boolean(preset.isDefault),
    });
  }
  return new Set(result.map((preset) => preset.id)).size === result.length ? result : null;
}

const INITIAL_FOLDERS: TreeNode[] = [
  {
    kind: "folder",
    id: "plot-a",
    name: "plot_a",
    color: "#789180",
    children: [
      { kind: "file", id: "plant_014.pcd", name: "plant_014.pcd", seed: 7319, variant: 0, source: "demo", workflowStatus: "in_progress", labeledPercent: 43 },
      { kind: "file", id: "plant_015.pcd", name: "plant_015.pcd", seed: 4421, variant: 1, source: "demo", workflowStatus: "unlabeled", labeledPercent: 0 },
      { kind: "file", id: "plant_016.pcd", name: "plant_016.pcd", seed: 9813, variant: 2, source: "demo", workflowStatus: "needs_revisit", labeledPercent: 68 },
    ],
  },
  {
    kind: "folder",
    id: "plot-b",
    name: "plot_b",
    color: "#7b8797",
    children: [
      { kind: "file", id: "plant_021.pcd", name: "plant_021.pcd", seed: 1207, variant: 3, source: "demo", workflowStatus: "in_review", labeledPercent: 92 },
      { kind: "file", id: "plant_022.pcd", name: "plant_022.pcd", seed: 6503, variant: 4, source: "demo", workflowStatus: "finished", labeledPercent: 100 },
    ],
  },
];

const FOLDER_COLORS = ["#789180", "#7b8797", "#8b8173", "#7e788f", "#718d8c", "#8c7880"];

function walkFiles(nodes: TreeNode[]): FileEntry[] {
  return nodes.flatMap((node) => node.kind === "file" ? [node] : walkFiles(node.children));
}

function walkFolders(nodes: TreeNode[]): FolderEntry[] {
  return nodes.flatMap((node) => node.kind === "folder" ? [node, ...walkFolders(node.children)] : []);
}

function flattenTreeKeys(nodes: TreeNode[]): string[] {
  return nodes.flatMap((node) => [
    `${node.kind}:${node.id}`,
    ...(node.kind === "folder" ? flattenTreeKeys(node.children) : []),
  ]);
}

function findTreeNode(nodes: TreeNode[], id: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.kind === "folder") {
      const child = findTreeNode(node.children, id);
      if (child) return child;
    }
  }
  return undefined;
}

function findParentId(nodes: TreeNode[], id: string, parentId: string | null = null): string | null | undefined {
  for (const node of nodes) {
    if (node.id === id) return parentId;
    if (node.kind === "folder") {
      const found = findParentId(node.children, id, node.id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function updateTreeNode(nodes: TreeNode[], id: string, update: (node: TreeNode) => TreeNode): TreeNode[] {
  return nodes.map((node) => {
    if (node.id === id) return update(node);
    return node.kind === "folder" ? { ...node, children: updateTreeNode(node.children, id, update) } : node;
  });
}

function removeTreeNode(nodes: TreeNode[], id: string): { nodes: TreeNode[]; removed?: TreeNode } {
  const direct = nodes.find((node) => node.id === id);
  if (direct) return { nodes: nodes.filter((node) => node.id !== id), removed: direct };
  let removed: TreeNode | undefined;
  const next = nodes.map((node) => {
    if (removed || node.kind === "file") return node;
    const result = removeTreeNode(node.children, id);
    if (result.removed) removed = result.removed;
    return result.removed ? { ...node, children: result.nodes } : node;
  });
  return { nodes: next, removed };
}

function insertTreeNode(nodes: TreeNode[], parentId: string | null, node: TreeNode, beforeId?: string): TreeNode[] {
  if (parentId === null) {
    const next = [...nodes];
    const targetIndex = beforeId ? next.findIndex((candidate) => candidate.id === beforeId) : -1;
    next.splice(targetIndex < 0 ? next.length : targetIndex, 0, node);
    return next;
  }
  return nodes.map((candidate) => {
    if (candidate.kind === "folder" && candidate.id === parentId) {
      const children = [...candidate.children];
      const targetIndex = beforeId ? children.findIndex((child) => child.id === beforeId) : -1;
      children.splice(targetIndex < 0 ? children.length : targetIndex, 0, node);
      return { ...candidate, children };
    }
    return candidate.kind === "folder" ? { ...candidate, children: insertTreeNode(candidate.children, parentId, node, beforeId) } : candidate;
  });
}

function containsNode(node: TreeNode, id: string): boolean {
  return node.id === id || (node.kind === "folder" && node.children.some((child) => containsNode(child, id)));
}

function orderedNodes(nodes: TreeNode[]) {
  return [...nodes].sort((first, second) =>
    Number(first.kind === "file") - Number(second.kind === "file")
    || (first.sortOrder ?? 0) - (second.sortOrder ?? 0)
    || first.name.localeCompare(second.name),
  );
}

function cloneTree(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((node) => node.kind === "folder"
    ? { ...node, children: cloneTree(node.children) }
    : { ...node });
}

function serializeProjectTree(tree: TreeNode[], trash: TrashEntry[]) {
  const folderRows: Array<{ id: string; parentId: string | null; name: string; color: string; sortOrder: number; deleted: boolean }> = [];
  const fileRows: Array<{ id: string; folderId: string | null; name: string; sortOrder: number; deleted: boolean }> = [];
  const visit = (nodes: TreeNode[], parentId: string | null, deleted: boolean) => nodes.forEach((node, index) => {
    const sortOrder = (index + 1) * 10;
    if (node.kind === "folder") {
      folderRows.push({ id: node.id, parentId, name: node.name, color: node.color, sortOrder, deleted });
      visit(node.children, node.id, deleted);
    } else {
      fileRows.push({ id: node.id, folderId: parentId, name: node.name, sortOrder, deleted });
    }
  });
  visit(tree, null, false);
  trash.forEach((item) => visit([item.node], item.parentId, true));
  return { folders: folderRows, files: fileRows };
}

const WORKFLOW_META: Record<FileWorkflowState, { label: string; api: string }> = {
  unlabeled: { label: "Unlabeled", api: "to_annotate" },
  in_progress: { label: "In progress", api: "in_annotation" },
  in_review: { label: "In review", api: "ready_for_review" },
  finished: { label: "Finished", api: "reviewed" },
  needs_revisit: { label: "Needs revisiting", api: "needs_revisiting" },
};

function applySelectionOperation(current: Set<number>, incoming: Iterable<number>, operation: SelectionOperation) {
  const selected = new Set(incoming);
  if (operation === "rewrite") return selected;
  if (operation === "add") return new Set([...current, ...selected]);
  if (operation === "subtract") return new Set([...current].filter((index) => !selected.has(index)));
  return new Set([...current].filter((index) => selected.has(index)));
}

const DEFAULT_CONTROLS: ControlSettings = {
  pointSize: 2.1,
  orbitSensitivity: 0.8,
  panSensitivity: 1,
  zoomSensitivity: 1,
  lensDistance: 0,
  rightMouseAction: "pan",
  middleMouseAction: "rotate",
  backgroundColor: "#0f1513",
  floorColor: "#2a3a33",
  floorUndersideColor: "#18211e",
  shiftRightPan: true,
  showFloor: true,
  showAxes: true,
  showPointDistances: true,
  showCameraDepth: false,
};

function lensDistanceFactor(value: number) {
  return 4.2 + Math.max(0, Math.min(100, value)) * 0.153;
}

type Collaborator = { initials: string; name: string; color: string; status: string };
type DatasetSummary = { id: string; initials: string; name: string; detail: string; fileCount: number; reviewedCount: number };

const DATASETS: DatasetSummary[] = [
  { id: "tomato-june", initials: "TP", name: "Tomato phenotyping / June", detail: "5 files", fileCount: 5, reviewedCount: 0 },
];

type PersistedFolder = { id: string; parentId: string | null; name: string; color: string; sortOrder: number; deletedAt: string | null };
type PersistedFile = {
  id: string;
  folderId: string | null;
  name: string;
  pointCount: number;
  sizeBytes: number;
  workflowStatus: string;
  version: number;
  sortOrder: number;
  deletedAt: string | null;
  hasStoredBytes: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
};

type ManagedUser = {
  userId: string;
  email: string;
  displayName: string;
  role: "admin" | "reviewer" | "annotator";
  active: boolean;
  isPreview: boolean;
  previewPath: string | null;
  lastSeenAt: string;
};

function workflowFromApi(status: string): FileWorkflowState {
  if (status === "in_annotation") return "in_progress";
  if (status === "ready_for_review") return "in_review";
  if (status === "reviewed") return "finished";
  if (status === "needs_revisiting") return "needs_revisit";
  return "unlabeled";
}

function buildPersistedProject(folderRows: PersistedFolder[], fileRows: PersistedFile[]) {
  const activeFolders = new Map(folderRows.filter((folder) => !folder.deletedAt).map((folder) => [folder.id, {
    kind: "folder" as const,
    id: folder.id,
    name: folder.name,
    color: folder.color,
    sortOrder: folder.sortOrder,
    children: [] as TreeNode[],
  }]));
  const roots: TreeNode[] = [];
  folderRows.filter((folder) => !folder.deletedAt).forEach((folder) => {
    const node = activeFolders.get(folder.id)!;
    const parent = folder.parentId ? activeFolders.get(folder.parentId) : undefined;
    if (parent) parent.children.push(node); else roots.push(node);
  });
  fileRows.filter((file) => !file.deletedAt).forEach((file) => {
    const demo = walkFiles(INITIAL_FOLDERS).find((candidate) => candidate.id === file.id);
    const node: FileEntry = {
      kind: "file", id: file.id, name: file.name, source: file.hasStoredBytes ? "upload" : "demo", cloudBacked: true,
      workflowStatus: workflowFromApi(file.workflowStatus), labeledPercent: 0, pointCount: file.pointCount,
      sizeBytes: file.sizeBytes, version: file.version, sortOrder: file.sortOrder, seed: demo?.seed, variant: demo?.variant,
      createdAt: file.createdAt, updatedAt: file.updatedAt,
      updatedBy: file.updatedBy,
    };
    const parent = file.folderId ? activeFolders.get(file.folderId) : undefined;
    if (parent) parent.children.push(node); else roots.push(node);
  });

  const deletedFolderIds = new Set(folderRows.filter((folder) => folder.deletedAt).map((folder) => folder.id));
  const deletedFoldersByParent = new Map<string | null, PersistedFolder[]>();
  folderRows.filter((folder) => folder.deletedAt).forEach((folder) => {
    const siblings = deletedFoldersByParent.get(folder.parentId) ?? [];
    siblings.push(folder);
    deletedFoldersByParent.set(folder.parentId, siblings);
  });
  const deletedFilesByFolder = new Map<string | null, PersistedFile[]>();
  fileRows.filter((file) => file.deletedAt).forEach((file) => {
    const siblings = deletedFilesByFolder.get(file.folderId) ?? [];
    siblings.push(file);
    deletedFilesByFolder.set(file.folderId, siblings);
  });
  const deletedFileNode = (file: PersistedFile): FileEntry => {
    const demo = walkFiles(INITIAL_FOLDERS).find((candidate) => candidate.id === file.id);
    return { kind: "file", id: file.id, name: file.name, source: file.hasStoredBytes ? "upload" : "demo", cloudBacked: true, workflowStatus: workflowFromApi(file.workflowStatus), labeledPercent: 0, pointCount: file.pointCount, sizeBytes: file.sizeBytes, version: file.version, sortOrder: file.sortOrder, seed: demo?.seed, variant: demo?.variant, updatedBy: file.updatedBy };
  };
  const deletedFolderNode = (folder: PersistedFolder): FolderEntry => ({
    kind: "folder",
    id: folder.id,
    name: folder.name,
    color: folder.color,
    sortOrder: folder.sortOrder,
    children: [
      ...(deletedFoldersByParent.get(folder.id) ?? []).map(deletedFolderNode),
      ...(deletedFilesByFolder.get(folder.id) ?? []).map(deletedFileNode),
    ],
  });
  const trash: TrashEntry[] = [];
  folderRows.filter((folder) => folder.deletedAt && (!folder.parentId || !deletedFolderIds.has(folder.parentId))).forEach((folder) => {
    trash.push({ node: deletedFolderNode(folder), parentId: folder.parentId });
  });
  fileRows.filter((file) => file.deletedAt && (!file.folderId || !deletedFolderIds.has(file.folderId))).forEach((file) => {
    trash.push({ node: deletedFileNode(file), parentId: file.folderId });
  });
  return { tree: orderedNodes(roots), trash };
}

function seededRandom(seed: number) {
  let value = seed % 2147483647;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

function createDemoPlant(seed = 7319, variant = 0): Point3D[] {
  const random = seededRandom(seed);
  const points: Point3D[] = [];
  const heightScale = 0.88 + variant * 0.055;

  for (let index = 0; index < 620; index += 1) {
    const angle = random() * Math.PI * 2;
    const radius = (0.32 + variant * 0.012) * Math.sqrt(random());
    points.push({
      x: Math.cos(angle) * radius,
      y: -1.02 + (random() - 0.5) * 0.035,
      z: Math.sin(angle) * radius,
      r: 112 + Math.round(random() * 35),
      g: 88 + Math.round(random() * 22),
      b: 58 + Math.round(random() * 18),
      intensity: 0.35 + random() * 0.25,
    });
  }

  for (let index = 0; index < 420; index += 1) {
    const vertical = -0.98 + random() * 1.95 * heightScale;
    const angle = random() * Math.PI * 2;
    const radius = 0.042 + random() * 0.035;
    points.push({
      x: Math.cos(angle) * radius + Math.sin(vertical * 2.3 + variant) * 0.075,
      y: vertical,
      z: Math.sin(angle) * radius,
      r: 125 + Math.round(random() * 24),
      g: 143 + Math.round(random() * 26),
      b: 64 + Math.round(random() * 18),
      intensity: 0.55 + random() * 0.35,
    });
  }

  const angleOffset = variant * 0.41;
  const leaves = [
    { y: -0.55, angle: 0.2 + angleOffset, length: 0.72 },
    { y: -0.23, angle: 2.7 - angleOffset * 0.3, length: 0.78 - variant * 0.02 },
    { y: 0.1, angle: 1.15 + angleOffset * 0.5, length: 0.68 + variant * 0.01 },
    { y: 0.39, angle: 3.75 - angleOffset * 0.25, length: 0.63 },
    { y: 0.65, angle: 2.0 + angleOffset * 0.7, length: 0.52 + variant * 0.015 },
  ];

  leaves.forEach((leaf, leafIndex) => {
    for (let index = 0; index < 360; index += 1) {
      const t = random();
      const width = Math.sin(t * Math.PI) * (0.2 + variant * 0.008) * (0.75 + random() * 0.25);
      const side = (random() - 0.5) * 2;
      const localX = t * leaf.length;
      const localZ = side * width;
      const curl = Math.sin(t * Math.PI) * 0.085 + (random() - 0.5) * 0.025;
      points.push({
        x: Math.cos(leaf.angle) * localX - Math.sin(leaf.angle) * localZ,
        y: leaf.y * heightScale + curl + (t - 0.2) * 0.08,
        z: Math.sin(leaf.angle) * localX + Math.cos(leaf.angle) * localZ,
        r: 65 + Math.round(random() * 30) + leafIndex * 2,
        g: 132 + Math.round(random() * 65),
        b: 64 + Math.round(random() * 35),
        intensity: 0.45 + random() * 0.5,
      });
    }
  });

  // Convert the generator's legacy Y-up coordinates into the editor's Z-up system.
  return points.map((point, sourceIndex) => ({ ...point, y: point.z, z: point.y + 1.04, sourceIndex }));
}


function hexToRgb(hex: string) {
  const clean = hex.replace("#", "");
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 }).format(value);
}

function conciseHistorySummary(summary: string) {
  return summary.replace(/:\s+[\d,]+\s+points\s+→\s+/, " → ");
}

function buildSharedHistorySessions(
  annotations: Array<{ id: string; labelId: string; selectionJson: string; authorEmail: string; fileVersion: number; createdAt: string }>,
  eventByAnnotation: Map<string, string>,
) {
  const events: SharedHistoryEvent[] = annotations
    .map((annotation) => {
      let pointCount = 0;
      try { pointCount = (JSON.parse(annotation.selectionJson) as unknown[]).length; } catch { /* Preserve malformed historical rows without a count. */ }
      return {
        id: annotation.id,
        actor: annotation.authorEmail,
        summary: eventByAnnotation.get(annotation.id) ?? `Updated ${annotation.labelId === "__snapshot__" ? "file version" : annotation.labelId}`,
        timestamp: annotation.createdAt,
        labelId: annotation.labelId,
        pointCount,
        version: annotation.fileVersion,
      };
    })
    .sort((first, second) => new Date(first.timestamp).getTime() - new Date(second.timestamp).getTime());
  const sessions: SharedHistorySession[] = [];
  events.forEach((event) => {
    const previous = sessions.at(-1);
    const previousEvent = previous?.events.at(-1);
    const gap = previousEvent ? new Date(event.timestamp).getTime() - new Date(previousEvent.timestamp).getTime() : Infinity;
    if (!previous || gap > 15 * 60_000) {
      sessions.push({ id: `shared-${event.id}`, contributors: [event.actor], events: [event], closed: true });
    } else {
      previous.events.push(event);
      if (!previous.contributors.includes(event.actor)) previous.contributors.push(event.actor);
    }
  });
  const latest = sessions.at(-1);
  if (latest?.events.at(-1) && Date.now() - new Date(latest.events.at(-1)!.timestamp).getTime() < 2 * 60_000) latest.closed = false;
  return sessions;
}

function pointInPolygon(point: ScreenPoint, polygon: ScreenPoint[]) {
  let inside = false;
  for (let current = 0, previous = polygon.length - 1; current < polygon.length; previous = current++) {
    const currentPoint = polygon[current];
    const previousPoint = polygon[previous];
    const intersects = currentPoint.y > point.y !== previousPoint.y > point.y
      && point.x < ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) / (previousPoint.y - currentPoint.y || 0.00001) + currentPoint.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distanceToSegment(point: ScreenPoint, from: ScreenPoint, to: ScreenPoint) {
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  if (!lengthSquared) return Math.hypot(point.x - from.x, point.y - from.y);
  const ratio = Math.max(0, Math.min(1, ((point.x - from.x) * deltaX + (point.y - from.y) * deltaY) / lengthSquared));
  return Math.hypot(point.x - (from.x + ratio * deltaX), point.y - (from.y + ratio * deltaY));
}

function loadControlSettings(): ControlSettings {
  if (typeof window === "undefined") return DEFAULT_CONTROLS;
  try {
    return { ...DEFAULT_CONTROLS, ...JSON.parse(window.localStorage.getItem("canopy-controls") ?? "{}") };
  } catch {
    return DEFAULT_CONTROLS;
  }
}

function serializePcd(points: Point3D[]) {
  const header = [
    "# .PCD v0.7 - Point Cloud Data file format",
    "VERSION 0.7",
    "FIELDS x y z r g b intensity",
    "SIZE 4 4 4 1 1 1 4",
    "TYPE F F F U U U F",
    "COUNT 1 1 1 1 1 1 1",
    `WIDTH ${points.length}`,
    "HEIGHT 1",
    `POINTS ${points.length}`,
    "DATA ascii",
  ];
  const rows = points.map((point) => `${point.x} ${point.y} ${point.z} ${Math.round(point.r)} ${Math.round(point.g)} ${Math.round(point.b)} ${point.intensity}`);
  return `${[...header, ...rows].join("\n")}\n`;
}

function triggerDownload(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function PointCloudStudio({
  currentUser,
}: {
  currentUser: { userId: string; name: string; email: string; role: "annotator" | "reviewer" | "admin"; isPreview: boolean };
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const annotationImportInputRef = useRef<HTMLInputElement>(null);
  const controlSettingsImportRef = useRef<HTMLInputElement>(null);
  const toolImportInputRef = useRef<HTMLInputElement>(null);
  const pointPopoverRef = useRef<HTMLDivElement>(null);
  const historyListRef = useRef<HTMLDivElement>(null);
  const projectedRef = useRef<ProjectedPoint[]>([]);
  const fileVersionRef = useRef(1);
  const currentFileRef = useRef("plant_014.pcd");
  const historyBaseRef = useRef<Map<number, string>>(new Map());
  const beforeHistoryPreviewRef = useRef<Map<number, string> | null>(null);
  const workspaceCacheRef = useRef<Map<string, WorkspaceSnapshot>>(new Map());
  const saveQueueRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const uploadedFilesRef = useRef<Map<string, File>>(new Map());
  const uploadedPointsRef = useRef<Map<string, Point3D[]>>(new Map());
  const normalIndexRef = useRef<NormalIndex | null>(null);
  const growthIndexRef = useRef<RegionGrowthIndex | null>(null);
  const projectionCacheRef = useRef<{ points: Point3D[]; key: string; projected: ProjectedPoint[] } | null>(null);
  const lastRegionPreviewRef = useRef(0);
  const lastLassoPreviewRef = useRef(0);
  const skipNextCloudLoadRef = useRef(false);
  const draggedToolIdRef = useRef<string | null>(null);
  const draggedFileRef = useRef<{ fileId: string; folderId: string | null } | null>(null);
  const draggedFolderIdRef = useRef<string | null>(null);
  const draggedTrashIndexRef = useRef<number | null>(null);
  const fileTreeRef = useRef<TreeNode[]>(INITIAL_FOLDERS);
  const trashRef = useRef<TrashEntry[]>([]);
  const fileOperationHistoryRef = useRef<FileOperationSnapshot[]>([]);
  const filePaneActiveRef = useRef(false);
  const shiftTapRef = useRef({ down: false, used: false });
  const selectionAnchorRef = useRef<string>("file:plant_014.pcd");
  const selectionUndoRef = useRef<SelectionSnapshot[]>([]);
  const selectionRedoRef = useRef<SelectionSnapshot[]>([]);
  const cameraTransformRef = useRef({ scale: 1, cosYaw: 1, sinYaw: 0, cosPitch: 1, sinPitch: 0, defaultPivot: { x: 0, y: 0, z: 0 } });
  const zAxisRef = useRef<{ from: ScreenPoint; to: ScreenPoint } | null>(null);
  const interactionRef = useRef<{
    mode: "pan" | "rotate" | "brush" | "box" | "lasso" | "region-grow" | null;
    x: number;
    y: number;
    startX: number;
    startY: number;
    touched: Map<number, string | undefined>;
    path: ScreenPoint[];
    seedIndex: number | null;
    seedDepth: number | null;
    button: number | null;
  }>({ mode: null, x: 0, y: 0, startX: 0, startY: 0, touched: new Map(), path: [], seedIndex: null, seedDepth: null, button: null });

  const [points, setPoints] = useState<Point3D[]>(() => createDemoPlant());
  const [fileName, setFileName] = useState("plant_014.pcd");
  const [toolPresets, setToolPresets] = useState<ToolPreset[]>(DEFAULT_TOOLS);
  const [activeToolId, setActiveToolId] = useState("soft-brush");
  const [labels, setLabels] = useState<Label[]>(DEFAULT_LABELS);
  const [selectedLabel, setSelectedLabel] = useState<Label>(DEFAULT_LABELS[1]);
  const [assignments, setAssignments] = useState<Map<number, string>>(() => new Map());
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null);
  const [rotation, setRotation] = useState({ yaw: -0.58, pitch: 0.34 });
  const [orbitPivot, setOrbitPivot] = useState<{ x: number; y: number; z: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 8 });
  const [controls, setControls] = useState<ControlSettings>(loadControlSettings);
  const [controlsSaved, setControlsSaved] = useState(true);
  const [brushRadius, setBrushRadius] = useState(26);
  const [depthTolerance, setDepthTolerance] = useState(8);
  const [brushSpacing, setBrushSpacing] = useState(7);
  const [visibleOnly, setVisibleOnly] = useState(true);
  const [normalAware, setNormalAware] = useState(false);
  const [normalAngle, setNormalAngle] = useState(35);
  const [smoothGrowth, setSmoothGrowth] = useState(true);
  const [boxShape, setBoxShape] = useState<BoxShape>("rectangle");
  const [rightClickPivot, setRightClickPivot] = useState(true);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyCursor, setHistoryCursor] = useState(0);
  const [cloudVersions, setCloudVersions] = useState<CloudVersion[]>([
    { version: 1, actor: "System", timestamp: "Initial import", summary: "Original point cloud", assignments: new Map() },
  ]);
  const [historyPreview, setHistoryPreview] = useState<CloudVersion | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "local">("saved");
  const [toolSaveState, setToolSaveState] = useState<"loading" | "saved" | "saving" | "local">("loading");
  const [status, setStatus] = useState("In progress");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fileTree, setFileTree] = useState<TreeNode[]>(INITIAL_FOLDERS);
  const [openFolders, setOpenFolders] = useState(() => new Set(["plot-a"]));
  const [selectedNodes, setSelectedNodes] = useState(() => new Set(["file:plant_014.pcd"]));
  const [renamingNode, setRenamingNode] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [showProjectManager, setShowProjectManager] = useState(false);
  const [datasetEditor, setDatasetEditor] = useState<{ mode: "create" | "rename"; datasetId?: string; value: string } | null>(null);
  const [datasetActionError, setDatasetActionError] = useState<string | null>(null);
  const [datasets, setDatasets] = useState<DatasetSummary[]>(DATASETS);
  const [activeDatasetId, setActiveDatasetId] = useState("tomato-june");
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const [activeUsers, setActiveUsers] = useState<Collaborator[]>([]);
  const [projectSyncState, setProjectSyncState] = useState<"loading" | "ready" | "local">("loading");
  const [saveConflict, setSaveConflict] = useState<{ currentVersion: number; message: string } | null>(null);
  const [cloudReloadToken, setCloudReloadToken] = useState(0);
  const [selectionPreview, setSelectionPreview] = useState<{ type: "box" | "ellipse" | "lasso" | "region-grow"; points: ScreenPoint[] } | null>(null);
  const [annotationMode, setAnnotationMode] = useState<AnnotationMode>("paint");
  const [selectionOperation, setSelectionOperation] = useState<SelectionOperation>("rewrite");
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(() => new Set());
  const [pendingIndices, setPendingIndices] = useState<Set<number>>(() => new Set());
  const [selectionSteps, setSelectionSteps] = useState<SelectionStep[]>([]);
  const [selectionStepCursor, setSelectionStepCursor] = useState(0);
  const [selectionUndoDepth, setSelectionUndoDepth] = useState(0);
  const [selectionRedoDepth, setSelectionRedoDepth] = useState(0);
  const [expandedHistoryGroups, setExpandedHistoryGroups] = useState<Set<string>>(() => new Set());
  const [showControls, setShowControls] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showUserManager, setShowUserManager] = useState(false);
  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
  const [userManagerState, setUserManagerState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [userManagerMessage, setUserManagerMessage] = useState("");
  const [showPresenceMenu, setShowPresenceMenu] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [showTrash, setShowTrash] = useState(false);
  const [emptyingTrash, setEmptyingTrash] = useState(false);
  const [externalFileDrag, setExternalFileDrag] = useState(false);
  const [fileContextMenu, setFileContextMenu] = useState<{ x: number; y: number; nodeId: string; kind: "file" | "folder"; showFolders: boolean } | null>(null);
  const [sharedHistorySessions, setSharedHistorySessions] = useState<SharedHistorySession[]>([]);
  const [showEarlierHistory, setShowEarlierHistory] = useState(true);
  const [showHistoryPanel, setShowHistoryPanel] = useState(false);
  const [expandedSharedSessions, setExpandedSharedSessions] = useState<Set<string>>(() => new Set());
  const [rightRailWidth, setRightRailWidth] = useState(300);
  const [showToolPanel, setShowToolPanel] = useState(false);
  const [fileSearch, setFileSearch] = useState("");
  const [fileSort, setFileSort] = useState<FileSort>("name");
  const [fileSortDescending, setFileSortDescending] = useState(false);
  const [fileStageFilter, setFileStageFilter] = useState<FileWorkflowState | "all">("all");
  const [modifiedFilter, setModifiedFilter] = useState<ModifiedFilter>("any");
  const [pointCountFilter, setPointCountFilter] = useState<PointCountFilter>("any");
  const [showFileFilters, setShowFileFilters] = useState(false);
  const [filterReferenceTime] = useState(() => Date.now());
  const [showToolBuilder, setShowToolBuilder] = useState(false);
  const [editingToolId, setEditingToolId] = useState<string | null>(null);
  const [showLabelManager, setShowLabelManager] = useState(false);
  const [brushCursor, setBrushCursor] = useState({ x: 0, y: 0, visible: false });
  const [highlightUnlabeled, setHighlightUnlabeled] = useState(false);
  const [unlabeledOnly, setUnlabeledOnly] = useState(false);
  const [showViewportHelp, setShowViewportHelp] = useState(false);
  const [plants, setPlants] = useState<CanopyPlant[]>([]);
  const [controlledGrowthSeeds, setControlledGrowthSeeds] = useState<ControlledGrowthSeed[]>([]);
  const [showControlledGrowthMarkers, setShowControlledGrowthMarkers] = useState(true);
  const [selectedPlantId, setSelectedPlantId] = useState<string | null>(null);
  const [selectedPlantIds, setSelectedPlantIds] = useState<Set<string>>(() => new Set());
  const [selectedPlantPartId, setSelectedPlantPartId] = useState<string | null>(null);
  const [expandedPlants, setExpandedPlants] = useState<Set<string>>(() => new Set());
  const [toolDraft, setToolDraft] = useState<ToolPreset>({
    id: "", name: "Detail brush", base: "brush", radius: 14, depthTolerance: 35, spacing: 4, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: false,
  });

  const visibleToolPresets = toolPresets.filter((preset) => !preset.hidden && (preset.base !== "eraser" || annotationMode === "select"));
  const activeTool = toolPresets.find((tool) => tool.id === activeToolId) ?? visibleToolPresets[0] ?? toolPresets[0];
  const tool = activeTool.base;
  const labelById = useMemo(() => new Map(labels.map((label) => [label.id, label])), [labels]);
  const defaultOrbitPivot = useMemo(() => {
    if (!points.length) return { x: 0, y: 0, z: 0 };
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
    points.forEach((point) => {
      minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y);
      minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
    });
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
  }, [points]);
  const currentFile = walkFiles(fileTree).find((file) => file.id === fileName);
  const currentFileDisplayName = currentFile?.name ?? fileName;
  const isAdmin = currentUser.role === "admin";
  const canManageFiles = currentUser.role === "admin";
  const annotatorCanTakeBack = currentUser.role === "annotator" && currentFile?.workflowStatus === "in_review" && currentFile.updatedBy === currentUser.userId;
  const canAnnotateCurrentFile = !currentFile || currentFile.workflowStatus !== "finished" && (currentUser.role !== "annotator" || currentFile.workflowStatus === "unlabeled" || currentFile.workflowStatus === "in_progress" || currentFile.workflowStatus === "needs_revisit");
  const treeNodeKeys = useMemo(() => flattenTreeKeys(fileTree), [fileTree]);
  const displayFileTree = useMemo(() => {
    const query = fileSearch.trim().toLocaleLowerCase();
    const modifiedCutoff = modifiedFilter === "day" ? filterReferenceTime - 86_400_000 : modifiedFilter === "week" ? filterReferenceTime - 604_800_000 : modifiedFilter === "month" ? filterReferenceTime - 2_592_000_000 : 0;
    const matchesMetadata = (file: FileEntry) => {
      const points = file.pointCount ?? 0;
      const date = file.updatedAt ? Date.parse(file.updatedAt) : 0;
      return (fileStageFilter === "all" || file.workflowStatus === fileStageFilter)
        && (!modifiedCutoff || date >= modifiedCutoff)
        && (pointCountFilter === "any" || pointCountFilter === "under-10k" && points < 10_000 || pointCountFilter === "10k-50k" && points >= 10_000 && points <= 50_000 || pointCountFilter === "over-50k" && points > 50_000);
    };
    const latestDate = (node: TreeNode): number => node.kind === "file" ? Date.parse(node.updatedAt ?? "") || 0 : Math.max(0, ...node.children.map(latestDate));
    const pointTotal = (node: TreeNode): number => node.kind === "file" ? node.pointCount ?? 0 : node.children.reduce((total, child) => total + pointTotal(child), 0);
    const statusRank = (node: TreeNode) => node.kind === "file" ? ["needs_revisit", "unlabeled", "in_progress", "in_review", "finished"].indexOf(node.workflowStatus) : -1;
    const compare = (first: TreeNode, second: TreeNode) => {
      const kindDifference = Number(first.kind === "file") - Number(second.kind === "file");
      if (kindDifference) return kindDifference;
      let result = 0;
      if (fileSort === "updated") result = latestDate(first) - latestDate(second);
      else if (fileSort === "points" || fileSort === "size") result = (fileSort === "points" ? pointTotal(first) - pointTotal(second) : (first.kind === "file" ? first.sizeBytes ?? 0 : pointTotal(first)) - (second.kind === "file" ? second.sizeBytes ?? 0 : pointTotal(second)));
      else if (fileSort === "status") result = statusRank(first) - statusRank(second);
      else result = first.name.localeCompare(second.name, undefined, { numeric: true, sensitivity: "base" });
      return fileSortDescending ? -result : result;
    };
    const filterNodes = (nodes: TreeNode[], inheritedNameMatch = false): TreeNode[] => {
      const result: TreeNode[] = [];
      nodes.forEach((node) => {
        const nameMatches = inheritedNameMatch || !query || node.name.toLocaleLowerCase().includes(query);
        if (node.kind === "file") {
          if (nameMatches && matchesMetadata(node)) result.push({ ...node });
          return;
        }
        const children = filterNodes(node.children, nameMatches && Boolean(query));
        if (children.length || nameMatches && !query) result.push({ ...node, children: children.sort(compare) });
      });
      return result.sort(compare);
    };
    return filterNodes(fileTree);
  }, [fileSearch, fileSort, fileSortDescending, fileStageFilter, modifiedFilter, pointCountFilter, fileTree, filterReferenceTime]);
  const initials = currentUser.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  const hiddenPointIndices = useMemo(() => {
    const hidden = new Set<number>();
    plants.forEach((plant) => {
      if (plant.hidden) plant.pointIndices.forEach((index) => hidden.add(index));
      plant.parts.forEach((part) => { if (part.hidden) part.pointIndices.forEach((index) => hidden.add(index)); });
    });
    return hidden;
  }, [plants]);
  const plantBoundaryVolumes = useMemo(() => {
    const pointBySource = new Map(points.map((point, index) => [point.sourceIndex ?? index, point]));
    const makeVolume = (id: string, indices: number[], selected: boolean, kind: "plant" | "part") => {
      const cloud = indices.flatMap((index) => {
        const point = pointBySource.get(index);
        return point ? [point] : [];
      });
      if (!cloud.length) return null;
      return {
        id,
        selected,
        kind,
        minimum: {
          x: Math.min(...cloud.map((point) => point.x)),
          y: Math.min(...cloud.map((point) => point.y)),
          z: Math.min(...cloud.map((point) => point.z)),
        },
        maximum: {
          x: Math.max(...cloud.map((point) => point.x)),
          y: Math.max(...cloud.map((point) => point.y)),
          z: Math.max(...cloud.map((point) => point.z)),
        },
      };
    };
    return plants.filter((plant) => plant.highlightBoundary && !plant.hidden).flatMap((plant) => {
      const volumes = [makeVolume(plant.id, plant.pointIndices.filter((index) => !hiddenPointIndices.has(index)), selectedPlantIds.has(plant.id) && !selectedPlantPartId, "plant")];
      plant.parts.filter((part) => !part.hidden).forEach((part) => volumes.push(makeVolume(part.id, part.pointIndices, selectedPlantPartId === part.id, "part")));
      return volumes.filter((volume): volume is NonNullable<typeof volume> => Boolean(volume));
    });
  }, [hiddenPointIndices, plants, points, selectedPlantIds, selectedPlantPartId]);
  const allPlantBoundariesHighlighted = plants.some((plant) => !plant.hidden)
    && plants.filter((plant) => !plant.hidden).every((plant) => plant.highlightBoundary);
  const boundaryEditablePointIndices = useMemo(() => {
    if (!allPlantBoundariesHighlighted) return null;
    const selectedPlant = plants.find((plant) => plant.id === selectedPlantId && !plant.hidden);
    return new Set(selectedPlant?.pointIndices ?? []);
  }, [allPlantBoundariesHighlighted, plants, selectedPlantId]);

  useEffect(() => { fileTreeRef.current = fileTree; }, [fileTree]);
  useEffect(() => { trashRef.current = trash; }, [trash]);

  const recordFileOperation = useCallback(() => {
    fileOperationHistoryRef.current.push({ tree: cloneTree(fileTreeRef.current), trash: trashRef.current.map((item) => ({ ...item, node: cloneTree([item.node])[0] })) });
    if (fileOperationHistoryRef.current.length > 40) fileOperationHistoryRef.current.shift();
  }, []);

  const persistProjectMutation = useCallback(async (path: "/api/files" | "/api/folders", method: "POST" | "PATCH", body: unknown) => {
    try {
      const response = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error("Project update failed");
      setProjectSyncState("ready");
      return true;
    } catch {
      setProjectSyncState("local");
      setLoadError("The project change is visible locally but could not be saved. Please retry before leaving this page.");
      return false;
    }
  }, []);

  const persistProjectSnapshot = useCallback(async (tree: TreeNode[], trashItems: TrashEntry[]) => {
    const snapshot = serializeProjectTree(tree, trashItems);
    try {
      const response = await fetch("/api/project-tree", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ datasetId: activeDatasetId, ...snapshot }),
      });
      if (!response.ok) throw new Error("Project-tree save failed");
      setProjectSyncState("ready");
    } catch {
      setProjectSyncState("local");
      setLoadError("The file-tree Undo is visible locally but could not be saved.");
    }
  }, [activeDatasetId]);

  const undoFileOperation = useCallback(() => {
    const snapshot = fileOperationHistoryRef.current.pop();
    if (!snapshot) return false;
    const restoredTree = cloneTree(snapshot.tree);
    const restoredTrash = snapshot.trash.map((item) => ({ ...item, node: cloneTree([item.node])[0] }));
    fileTreeRef.current = restoredTree;
    trashRef.current = restoredTrash;
    setFileTree(restoredTree);
    setTrash(restoredTrash);
    void persistProjectSnapshot(restoredTree, restoredTrash);
    return true;
  }, [persistProjectSnapshot]);

  const selectToolPreset = useCallback((preset: ToolPreset) => {
    setActiveToolId(preset.id);
    setBrushRadius(preset.radius);
    setDepthTolerance(preset.depthTolerance);
    setBrushSpacing(preset.spacing);
    setVisibleOnly(preset.visibleOnly);
    setNormalAware(preset.normalAware);
    setNormalAngle(preset.normalAngle);
    setSmoothGrowth(preset.smoothGrowth);
    setBoxShape(preset.boxShape);
    setRightClickPivot(preset.rightClickPivot);
    if (preset.base === "eraser") setSelectionOperation("subtract");
  }, [setActiveToolId]);

  const persistToolPresets = useCallback(async (presets: ToolPreset[]) => {
    setToolSaveState("saving");
    try {
      const response = await fetch("/api/tool-settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ presets }),
      });
      if (!response.ok) throw new Error("Tool settings save failed");
      setToolSaveState("saved");
      return true;
    } catch {
      setToolSaveState("local");
      setLoadError("Tool settings are kept in this tab but could not be saved to your account.");
      return false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadToolSettings = async () => {
      try {
        const response = await fetch("/api/tool-settings");
        if (!response.ok) throw new Error("Tool settings unavailable");
        const payload = (await response.json()) as { presets?: unknown };
        const presets = normalizeToolPresets(payload.presets);
        if (!cancelled && presets) {
          setToolPresets(presets);
          selectToolPreset(presets.find((preset) => preset.id === "soft-brush" && !preset.hidden) ?? presets.find((preset) => !preset.hidden) ?? presets[0]);
        }
        if (!cancelled) setToolSaveState("saved");
      } catch {
        if (!cancelled) setToolSaveState("local");
      }
    };
    void loadToolSettings();
    return () => { cancelled = true; };
  }, [selectToolPreset]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    zAxisRef.current = null;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    const backgroundRgb = hexToRgb(controls.backgroundColor);
    const background = context.createRadialGradient(width * 0.48, height * 0.46, 0, width * 0.48, height * 0.46, Math.max(width, height) * 0.8);
    background.addColorStop(0, `rgb(${Math.min(255, backgroundRgb.r + 8)}, ${Math.min(255, backgroundRgb.g + 8)}, ${Math.min(255, backgroundRgb.b + 8)})`);
    background.addColorStop(0.58, controls.backgroundColor);
    background.addColorStop(1, `rgb(${Math.max(0, backgroundRgb.r - 7)}, ${Math.max(0, backgroundRgb.g - 7)}, ${Math.max(0, backgroundRgb.b - 7)})`);
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);

    if (!points.length) {
      projectedRef.current = [];
      context.fillStyle = "#a7b7af";
      context.font = "600 13px var(--font-geist-sans), sans-serif";
      context.textAlign = "center";
      context.fillText("Upload or open a PCD file to begin", width / 2, height / 2);
      context.textAlign = "start";
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    points.forEach((point) => {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    });
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const verticalExtent = Math.max(maxZ - minZ, 0.001);
    const pivotX = orbitPivot?.x ?? centerX;
    const pivotY = orbitPivot?.y ?? centerY;
    const pivotZ = orbitPivot?.z ?? minZ + verticalExtent / 2;
    const horizontalExtent = Math.max(maxX - minX, maxY - minY, verticalExtent * 0.8, 0.001);
    const cameraDistanceFactor = lensDistanceFactor(controls.lensDistance);
    const lensMagnification = 4.2 / cameraDistanceFactor;
    const scale = (Math.min(width, height) * 0.67 * zoom * lensMagnification) / Math.max(horizontalExtent, verticalExtent);
    const cosYaw = Math.cos(rotation.yaw);
    const sinYaw = Math.sin(rotation.yaw);
    const cosPitch = Math.cos(rotation.pitch);
    const sinPitch = Math.sin(rotation.pitch);
    const cameraDistance = Math.max(horizontalExtent, verticalExtent) * cameraDistanceFactor;
    cameraTransformRef.current = {
      scale,
      cosYaw,
      sinYaw,
      cosPitch,
      sinPitch,
      defaultPivot: { x: centerX, y: centerY, z: minZ + verticalExtent / 2 },
    };

    const project = (point: { x: number; y: number; z: number }) => {
      const localX = point.x - pivotX;
      const localY = point.y - pivotY;
      const localZ = point.z - pivotZ;
      const rotatedX = localX * cosYaw - localY * sinYaw;
      const rotatedY = localX * sinYaw + localY * cosYaw;
      const screenVertical = localZ * cosPitch - rotatedY * sinPitch;
      const depth = localZ * sinPitch + rotatedY * cosPitch;
      const perspective = cameraDistance / Math.max(cameraDistance * 0.35, cameraDistance - depth);
      return {
        x: width / 2 + pan.x + rotatedX * scale * perspective,
        y: height / 2 + pan.y - screenVertical * scale * perspective,
        depth,
        perspective,
      };
    };

    const floorHalf = horizontalExtent * 0.78;
    const floorCorners = [
      project({ x: centerX - floorHalf, y: centerY - floorHalf, z: minZ }),
      project({ x: centerX + floorHalf, y: centerY - floorHalf, z: minZ }),
      project({ x: centerX + floorHalf, y: centerY + floorHalf, z: minZ }),
      project({ x: centerX - floorHalf, y: centerY + floorHalf, z: minZ }),
    ];
    const floorIsUnderside = sinPitch < -0.02;
    if (controls.showFloor) {
      const floorRgb = hexToRgb(floorIsUnderside ? controls.floorUndersideColor : controls.floorColor);
      context.fillStyle = `rgba(${floorRgb.r}, ${floorRgb.g}, ${floorRgb.b}, 0.62)`;
      context.beginPath();
      context.moveTo(floorCorners[0].x, floorCorners[0].y);
      floorCorners.slice(1).forEach((corner) => context.lineTo(corner.x, corner.y));
      context.closePath();
      context.fill();
    }
    if (controls.showFloor && floorIsUnderside) {
      context.save();
      context.beginPath();
      context.moveTo(floorCorners[0].x, floorCorners[0].y);
      floorCorners.slice(1).forEach((corner) => context.lineTo(corner.x, corner.y));
      context.closePath();
      context.clip();
      context.strokeStyle = "rgba(220, 236, 227, 0.17)";
      context.lineWidth = 1;
      for (let step = -18; step <= 18; step += 1) {
        const offset = floorHalf * step / 8;
        const stripeStart = project({ x: centerX - floorHalf, y: centerY + offset - floorHalf, z: minZ });
        const stripeEnd = project({ x: centerX + floorHalf, y: centerY + offset + floorHalf, z: minZ });
        context.beginPath();
        context.moveTo(stripeStart.x, stripeStart.y);
        context.lineTo(stripeEnd.x, stripeEnd.y);
        context.stroke();
      }
      context.restore();
    }

    context.lineWidth = 1;
    if (controls.showFloor) for (let step = -8; step <= 8; step += 1) {
      const offset = (floorHalf * step) / 8;
      const xStart = project({ x: centerX + offset, y: centerY - floorHalf, z: minZ });
      const xEnd = project({ x: centerX + offset, y: centerY + floorHalf, z: minZ });
      const yStart = project({ x: centerX - floorHalf, y: centerY + offset, z: minZ });
      const yEnd = project({ x: centerX + floorHalf, y: centerY + offset, z: minZ });
      context.strokeStyle = step === 0 ? "rgba(154, 179, 166, 0.24)" : "rgba(126, 151, 139, 0.095)";
      context.beginPath();
      context.moveTo(xStart.x, xStart.y);
      context.lineTo(xEnd.x, xEnd.y);
      context.stroke();
      context.beginPath();
      context.moveTo(yStart.x, yStart.y);
      context.lineTo(yEnd.x, yEnd.y);
      context.stroke();
    }

    const axes = [
      { from: { x: centerX - floorHalf, y: centerY, z: minZ }, to: { x: centerX + floorHalf, y: centerY, z: minZ }, color: "#ef756f", negative: "−X", positive: "X" },
      { from: { x: centerX, y: centerY - floorHalf, z: minZ }, to: { x: centerX, y: centerY + floorHalf, z: minZ }, color: "#70b7ff", negative: "−Y", positive: "Y" },
      { from: { x: centerX, y: centerY, z: minZ }, to: { x: centerX, y: centerY, z: maxZ }, color: "#a4e36c", negative: "0", positive: "Z" },
    ];
    context.font = "600 9px var(--font-geist-mono), monospace";
    zAxisRef.current = null;
    if (controls.showAxes) axes.forEach((axis, axisIndex) => {
      const from = project(axis.from);
      const to = project(axis.to);
      if (axisIndex === 2) zAxisRef.current = { from, to };
      context.strokeStyle = axis.color;
      context.fillStyle = axis.color;
      context.lineWidth = 1.7;
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      context.stroke();
      context.fillText(axis.negative, from.x + 4, from.y - 4);
      context.fillText(axis.positive, to.x + 4, to.y - 4);
    });

    const projectionKey = [width, height, rotation.yaw, rotation.pitch, pivotX, pivotY, pivotZ, scale, cameraDistance, controls.pointSize, pan.x, pan.y].join("|");
    let projected = projectionCacheRef.current?.points === points && projectionCacheRef.current.key === projectionKey
      ? projectionCacheRef.current.projected
      : null;
    if (!projected) {
      projected = points.map((point, index) => {
        const screen = project(point);
        return {
          index,
          sourceIndex: point.sourceIndex ?? index,
          x: screen.x,
          y: screen.y,
          depth: screen.depth,
          radius: Math.max(1.05, controls.pointSize * screen.perspective),
        };
      });
      projected.sort((first, second) => first.depth - second.depth);
      projectionCacheRef.current = { points, key: projectionKey, projected };
    }
    projectedRef.current = projected;

    const visibleProjected = projected.filter((screenPoint) => !hiddenPointIndices.has(screenPoint.sourceIndex) && screenPoint.x >= -5 && screenPoint.y >= -5 && screenPoint.x <= width + 5 && screenPoint.y <= height + 5);
    const visibleDepthMinimum = Math.min(...visibleProjected.map((point) => point.depth), 0);
    const visibleDepthMaximum = Math.max(...visibleProjected.map((point) => point.depth), 0);
    const pointColor = (_screenPoint: ProjectedPoint, assigned: string) => highlightUnlabeled && assigned === "none"
      ? "#52d9ff"
      : (labelById.get(assigned) ?? DEFAULT_LABELS[0]).color;
    const renderedRadius = (screenPoint: ProjectedPoint) => screenPoint.radius * (controls.showCameraDepth
      ? cameraDepthSizeScale(screenPoint.depth, visibleDepthMinimum, visibleDepthMaximum)
      : 1);
    if (projected.length > 12_000) {
      const colorGroups = new Map<string, ProjectedPoint[]>();
      visibleProjected.forEach((screenPoint) => {
        const assigned = assignments.get(screenPoint.sourceIndex) ?? "none";
        const color = pointColor(screenPoint, assigned);
        const key = `${color}:${assigned === "none" ? 0.9 : 0.98}`;
        const group = colorGroups.get(key);
        if (group) group.push(screenPoint); else colorGroups.set(key, [screenPoint]);
      });
      colorGroups.forEach((group, key) => {
        const [hex, alpha] = key.split(":");
        const color = hexToRgb(hex);
        context.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
        context.beginPath();
        group.forEach((screenPoint) => {
          const radius = renderedRadius(screenPoint) + (highlightUnlabeled && !assignments.has(screenPoint.sourceIndex) ? 0.8 : 0);
          context.moveTo(screenPoint.x + radius, screenPoint.y);
          context.arc(screenPoint.x, screenPoint.y, radius, 0, Math.PI * 2);
        });
        context.fill();
      });
      if (pendingIndices.size) {
        context.fillStyle = annotationMode === "select" ? "#f2fff6" : selectedLabel.color;
        context.beginPath();
        visibleProjected.forEach((point) => {
          if (!pendingIndices.has(point.sourceIndex)) return;
          const radius = Math.max(2.4, renderedRadius(point) + 1.1);
          context.moveTo(point.x + radius, point.y);
          context.arc(point.x, point.y, radius, 0, Math.PI * 2);
        });
        context.fill();
      }
      if (selectedIndices.size) {
        context.strokeStyle = "#f2fff6";
        context.lineWidth = 1;
        context.beginPath();
        visibleProjected.forEach((point) => {
          if (!selectedIndices.has(point.sourceIndex) || pendingIndices.has(point.sourceIndex)) return;
          const radius = Math.max(2.8, renderedRadius(point) + 1.4);
          context.moveTo(point.x + radius, point.y);
          context.arc(point.x, point.y, radius, 0, Math.PI * 2);
        });
        context.stroke();
      }
      const inspectedPoint = visibleProjected.find((point) => point.index === selectedPoint);
      if (inspectedPoint) {
        context.fillStyle = "#ffffff";
        context.beginPath();
        context.arc(inspectedPoint.x, inspectedPoint.y, 5.5, 0, Math.PI * 2);
        context.fill();
      }
    } else {
      visibleProjected.forEach((screenPoint) => {
        const assigned = assignments.get(screenPoint.sourceIndex) ?? "none";
        const isHighlightedUnlabeled = highlightUnlabeled && assigned === "none";
        const color = hexToRgb(pointColor(screenPoint, assigned));
        const alpha = selectedPoint === screenPoint.index ? 1 : assigned !== "none" ? 0.98 : 0.9;
        context.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
        context.beginPath();
        context.arc(screenPoint.x, screenPoint.y, selectedPoint === screenPoint.index ? 5.5 : renderedRadius(screenPoint) + (isHighlightedUnlabeled ? 1.05 : 0), 0, Math.PI * 2);
        context.fill();
        if (selectedPoint === screenPoint.index) {
          context.strokeStyle = "#ffffff";
          context.lineWidth = 1.5;
          context.stroke();
        }
        if (selectedIndices.has(screenPoint.sourceIndex) || pendingIndices.has(screenPoint.sourceIndex)) {
          context.strokeStyle = pendingIndices.has(screenPoint.sourceIndex) && annotationMode !== "select" ? selectedLabel.color : "#f2fff6";
          context.lineWidth = 1.15;
          context.beginPath();
          context.arc(screenPoint.x, screenPoint.y, Math.max(3.4, renderedRadius(screenPoint) + 1.8), 0, Math.PI * 2);
          context.stroke();
        }
      });
    }

    if (selectionPreview?.points.length) {
      context.strokeStyle = annotationMode === "select" ? "#f2fff6" : selectedLabel.color;
      context.fillStyle = annotationMode === "select" ? "rgba(242,255,246,.08)" : `${selectedLabel.color}18`;
      context.lineWidth = 1.4;
      context.setLineDash([5, 4]);
      context.beginPath();
      if (selectionPreview.type === "ellipse") {
        const [first, opposite] = selectionPreview.points;
        const centerX = (first.x + opposite.x) / 2;
        const centerY = (first.y + opposite.y) / 2;
        context.beginPath();
        context.ellipse(centerX, centerY, Math.max(1, Math.abs(opposite.x - first.x) / 2), Math.max(1, Math.abs(opposite.y - first.y) / 2), 0, 0, Math.PI * 2);
      } else {
        context.moveTo(selectionPreview.points[0].x, selectionPreview.points[0].y);
        selectionPreview.points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
        if (selectionPreview.type === "box" || selectionPreview.points.length > 2) context.closePath();
      }
      if (selectionPreview.type !== "lasso") context.fill();
      context.stroke();
      context.setLineDash([]);
    }

    const cuboidEdges = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    plantBoundaryVolumes.forEach((volume) => {
      const extent = Math.max(volume.maximum.x - volume.minimum.x, volume.maximum.y - volume.minimum.y, volume.maximum.z - volume.minimum.z, 0.001);
      const padding = extent * 0.025;
      const xs = [volume.minimum.x - padding, volume.maximum.x + padding];
      const ys = [volume.minimum.y - padding, volume.maximum.y + padding];
      const zs = [volume.minimum.z - padding, volume.maximum.z + padding];
      const corners = [
        project({ x: xs[0], y: ys[0], z: zs[0] }), project({ x: xs[1], y: ys[0], z: zs[0] }),
        project({ x: xs[0], y: ys[1], z: zs[0] }), project({ x: xs[1], y: ys[1], z: zs[0] }),
        project({ x: xs[0], y: ys[0], z: zs[1] }), project({ x: xs[1], y: ys[0], z: zs[1] }),
        project({ x: xs[0], y: ys[1], z: zs[1] }), project({ x: xs[1], y: ys[1], z: zs[1] }),
      ];
      context.save();
      context.strokeStyle = volume.selected ? "#9ff26a" : volume.kind === "plant" ? "rgba(231,241,236,.76)" : "rgba(170,191,181,.62)";
      context.lineWidth = volume.selected ? 2.2 : volume.kind === "plant" ? 1.4 : 1;
      context.setLineDash(volume.kind === "part" ? [4, 3] : []);
      context.beginPath();
      cuboidEdges.forEach(([from, to]) => {
        context.moveTo(corners[from].x, corners[from].y);
        context.lineTo(corners[to].x, corners[to].y);
      });
      context.stroke();
      context.restore();
    });

    const axisOrigin = { x: 176, y: height - 38 };
    const axisVector = (x: number, y: number, z: number) => {
      const rotatedX = x * cosYaw - y * sinYaw;
      const rotatedY = x * sinYaw + y * cosYaw;
      const screenVertical = z * cosPitch - rotatedY * sinPitch;
      return { x: rotatedX * 25, y: -screenVertical * 25 };
    };
    const miniAxes = [
      { label: "X", color: "#ef756f", vector: axisVector(1, 0, 0) },
      { label: "Y", color: "#70b7ff", vector: axisVector(0, 1, 0) },
      { label: "Z", color: "#a4e36c", vector: axisVector(0, 0, 1) },
    ];
    context.lineWidth = 1.6;
    context.font = "700 8px var(--font-geist-mono), monospace";
    miniAxes.forEach((axis) => {
      context.strokeStyle = axis.color;
      context.fillStyle = axis.color;
      context.beginPath();
      context.moveTo(axisOrigin.x, axisOrigin.y);
      context.lineTo(axisOrigin.x + axis.vector.x, axisOrigin.y + axis.vector.y);
      context.stroke();
      context.fillText(axis.label, axisOrigin.x + axis.vector.x + 3, axisOrigin.y + axis.vector.y + 3);
    });
    context.fillStyle = "#dce7e1";
    context.beginPath();
    context.arc(axisOrigin.x, axisOrigin.y, 2.2, 0, Math.PI * 2);
    context.fill();

    if (pointPopoverRef.current) {
      const selected = projected.find((point) => point.index === selectedPoint);
      pointPopoverRef.current.style.display = selected ? "block" : "none";
      if (selected) {
        pointPopoverRef.current.style.left = `${Math.min(width - 190, selected.x + 15)}px`;
        pointPopoverRef.current.style.top = `${Math.max(10, selected.y - 44)}px`;
      }
    }
  }, [annotationMode, assignments, controls.backgroundColor, controls.floorColor, controls.floorUndersideColor, controls.lensDistance, controls.pointSize, controls.showAxes, controls.showCameraDepth, controls.showFloor, hiddenPointIndices, highlightUnlabeled, labelById, orbitPivot, pan, pendingIndices, plantBoundaryVolumes, points, rotation, selectedIndices, selectedLabel.color, selectedPoint, selectionPreview, zoom]);

  useEffect(() => {
    draw();
    const observer = new ResizeObserver(draw);
    if (canvasRef.current) observer.observe(canvasRef.current);
    return () => observer.disconnect();
  }, [draw]);

  useEffect(() => {
    folderInputRef.current?.setAttribute("webkitdirectory", "");
    folderInputRef.current?.setAttribute("directory", "");
  }, []);

  useEffect(() => {
    const clearExternalDrag = () => {
      setExternalFileDrag(false);
    };
    window.addEventListener("drop", clearExternalDrag);
    window.addEventListener("dragend", clearExternalDrag);
    window.addEventListener("blur", clearExternalDrag);
    return () => {
      window.removeEventListener("drop", clearExternalDrag);
      window.removeEventListener("dragend", clearExternalDrag);
      window.removeEventListener("blur", clearExternalDrag);
    };
  }, []);

  useEffect(() => {
    const list = historyListRef.current;
    if (!list) return;
    const frame = window.requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
    return () => window.cancelAnimationFrame(frame);
  }, [history.length]);

  const refreshDatasets = useCallback(async () => {
    const response = await fetch("/api/datasets", { cache: "no-store" });
    if (!response.ok) return;
    const data = await response.json() as { datasets?: Array<{ id: string; name: string; fileCount?: number; reviewedCount?: number }> };
    if (!data.datasets?.length) return;
    const summaries = data.datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      initials: dataset.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase(),
      fileCount: dataset.fileCount ?? 0,
      reviewedCount: dataset.reviewedCount ?? 0,
      detail: `${dataset.reviewedCount ?? 0}/${dataset.fileCount ?? 0} finished`,
    }));
    setDatasets(summaries);
    setActiveDatasetId((current) => summaries.some((dataset) => dataset.id === current) ? current : summaries[0].id);
  }, []);

  useEffect(() => {
    const initialRefresh = window.setTimeout(() => void refreshDatasets().catch(() => undefined), 0);
    const timer = window.setInterval(() => void refreshDatasets().catch(() => undefined), 8_000);
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("canopy-datasets");
    if (channel) channel.onmessage = () => void refreshDatasets().catch(() => undefined);
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") void refreshDatasets().catch(() => undefined); };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(initialRefresh);
      channel?.close();
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refreshDatasets]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/labels?datasetId=${encodeURIComponent(activeDatasetId)}`)
      .then((response) => response.ok ? response.json() as Promise<{ labels?: Label[] }> : null)
      .then((data) => {
        if (cancelled || !data?.labels?.length) return;
        setLabels(data.labels);
        setSelectedLabel((current) => data.labels!.find((label) => label.id === current.id) ?? data.labels!.find((label) => label.id === "leaf") ?? data.labels![0]);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [activeDatasetId]);

  useEffect(() => {
    if (!fileName) return;
    let cancelled = false;
    fetch(`/api/plants?fileId=${encodeURIComponent(fileName)}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() as Promise<{ plants?: CanopyPlant[] }> : null)
      .then((data) => {
        if (cancelled) return;
        const stored = data?.plants ?? [];
        const containsOnlyEmptyPlaceholders = stored.length > 0
          && stored.every((plant) => !plant.pointIndices.length && !plant.parts.length);
        const next = points.length && (!stored.length || containsOnlyEmptyPlaceholders)
          ? [createWholeScanPlant(points, stored[0]?.id ?? wholeScanPlantId(fileName), stored[0]?.name)]
          : stored;
        setPlants(next);
        setExpandedPlants(new Set(next.map((plant) => plant.id)));
        setSelectedPlantId(next[0]?.id ?? null);
        setSelectedPlantIds(new Set(next[0] ? [next[0].id] : []));
        setSelectedPlantPartId(null);
      })
      .catch(() => {
        if (cancelled) return;
        const next = points.length ? [createWholeScanPlant(points, wholeScanPlantId(fileName))] : [];
        setPlants(next);
        setExpandedPlants(new Set(next.map((plant) => plant.id)));
        setSelectedPlantId(next[0]?.id ?? null);
        setSelectedPlantIds(new Set(next[0] ? [next[0].id] : []));
        setSelectedPlantPartId(null);
      });
    return () => { cancelled = true; };
  }, [fileName, points]);

  const isSourceIndexEditable = useCallback((index: number) => (
    !hiddenPointIndices.has(index)
      && (!unlabeledOnly || !assignments.has(index))
      && (boundaryEditablePointIndices === null || boundaryEditablePointIndices.has(index))
  ), [assignments, boundaryEditablePointIndices, hiddenPointIndices, unlabeledOnly]);

  const nearestPoint = (x: number, y: number, maximumDistance = 14, editableOnly = false) => pickFrontmostProjectedPoint(
    projectedRef.current.filter((point) => !hiddenPointIndices.has(point.sourceIndex) && (!editableOnly || isSourceIndexEditable(point.sourceIndex))),
    x,
    y,
    maximumDistance,
  );

  const applyBrush = (x: number, y: number) => {
    const touched = interactionRef.current.touched;
    const maximumDepth = Math.max(...projectedRef.current.map((point) => point.depth), 0);
    const minimumDepth = Math.min(...projectedRef.current.map((point) => point.depth), 0);
    const depthRange = Math.max(maximumDepth - minimumDepth, 0.001);
    const depthLimit = depthRange * Math.max(0.005, Math.min(0.25, depthTolerance / 100));
    const seedDepth = interactionRef.current.seedDepth;
    const effectiveRadius = brushRadius;
    const affected = projectedRef.current.filter((point) => {
      const deltaX = point.x - x;
      const deltaY = point.y - y;
      const inside = deltaX * deltaX + deltaY * deltaY <= effectiveRadius * effectiveRadius;
      const isEditable = isSourceIndexEditable(point.sourceIndex);
      return inside && isEditable && (!visibleOnly || seedDepth === null || Math.abs(point.depth - seedDepth) <= depthLimit);
    });
    if (!affected.length) return;
    if (annotationMode === "select") {
      affected.forEach((point) => {
        if (!touched.has(point.sourceIndex)) touched.set(point.sourceIndex, assignments.get(point.sourceIndex));
      });
      setPendingIndices(new Set(touched.keys()));
      return;
    }
    setAssignments((current) => {
      const next = new Map(current);
      affected.forEach((point) => {
        if (!touched.has(point.sourceIndex)) touched.set(point.sourceIndex, current.get(point.sourceIndex));
        if (tool === "eraser" || selectedLabel.id === "none") next.delete(point.sourceIndex);
        else next.set(point.sourceIndex, selectedLabel.id);
      });
      return next;
    });
  };

  const saveHistoryEntry = useCallback((entry: HistoryEntry, snapshot: Map<number, string>, plantSnapshot?: CanopyPlant[]) => {
    const targetFile = fileName;
    setHistory((current) => [...current.slice(0, historyCursor), entry]);
    setHistoryCursor((current) => current + 1);
    setSaveState("saving");
    const persist = async () => {
      const expectedVersion = currentFileRef.current === targetFile
        ? fileVersionRef.current
        : workspaceCacheRef.current.get(targetFile)?.fileVersion ?? 1;
      const request = (version: number) => fetch("/api/annotations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fileId: targetFile,
          labelId: entry.labelId,
          pointIndices: entry.changes.map((change) => change.index),
          summary: entry.summary,
          expectedVersion: version,
        }),
      });
      const response = await request(expectedVersion);
      if (response.status === 409) {
        const conflict = (await response.json()) as { currentVersion?: number };
        throw new SaveConflictError(conflict.currentVersion ?? expectedVersion);
      }
      if (!response.ok) throw new Error("Save failed");
      const annotationResult = await response.json() as { version?: number };
      let version = annotationResult.version ?? expectedVersion + 1;
      if (currentFileRef.current === targetFile) fileVersionRef.current = version;
      else {
        const cached = workspaceCacheRef.current.get(targetFile);
        if (cached) workspaceCacheRef.current.set(targetFile, { ...cached, fileVersion: version });
      }
      if (plantSnapshot) {
        const plantResponse = await fetch("/api/plants", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fileId: targetFile, expectedVersion: version, plants: plantSnapshot }),
        });
        if (plantResponse.status === 409) {
          const conflict = await plantResponse.json() as { currentVersion?: number };
          throw new SaveConflictError(conflict.currentVersion ?? version);
        }
        if (!plantResponse.ok) {
          const failure = await plantResponse.json().catch(() => null) as { error?: string } | null;
          throw new Error(failure?.error ? `Plant hierarchy could not be saved: ${failure.error}` : "Plant hierarchy could not be saved.");
        }
        version = (await plantResponse.json() as { version: number }).version;
        if (currentFileRef.current === targetFile) fileVersionRef.current = version;
        else {
          const cached = workspaceCacheRef.current.get(targetFile);
          if (cached) workspaceCacheRef.current.set(targetFile, { ...cached, fileVersion: version });
        }
      }
      return { version };
    };
    const previousSave = saveQueueRef.current.get(targetFile) ?? Promise.resolve();
    const queuedSave = previousSave.catch(() => undefined).then(persist);
    saveQueueRef.current.set(targetFile, queuedSave);
    queuedSave
      .then((result) => {
        const version = result.version ?? fileVersionRef.current + 1;
        if (currentFileRef.current === targetFile) {
          fileVersionRef.current = version;
          setSaveState("saved");
          setSaveConflict(null);
          setHistory((current) => current.map((item) => item.id === entry.id ? { ...item, syncStatus: "saved" } : item));
          setCloudVersions((current) => [
            ...current.filter((item) => item.version !== version),
            { version, actor: currentUser.name, timestamp: entry.timestamp, summary: entry.summary, assignments: new Map(snapshot) },
          ].sort((first, second) => first.version - second.version));
        } else {
          const cached = workspaceCacheRef.current.get(targetFile);
          if (cached) workspaceCacheRef.current.set(targetFile, {
            ...cached,
            fileVersion: version,
            saveState: "saved",
            history: cached.history.map((item) => item.id === entry.id ? { ...item, syncStatus: "saved" } : item),
            cloudVersions: [
              ...cached.cloudVersions.filter((item) => item.version !== version),
              { version, actor: currentUser.name, timestamp: entry.timestamp, summary: entry.summary, assignments: new Map(snapshot) },
            ].sort((first, second) => first.version - second.version),
          });
        }
      })
      .catch((error: unknown) => {
        if (currentFileRef.current === targetFile) {
          setSaveState("local");
          if (error instanceof SaveConflictError) setSaveConflict({ currentVersion: error.currentVersion, message: "Another collaborator saved this file first. Your edit is still local." });
          else setLoadError(error instanceof Error ? error.message : "The edit is local because it could not be saved.");
          setHistory((current) => current.map((item) => item.id === entry.id ? { ...item, syncStatus: "error" } : item));
        } else {
          const cached = workspaceCacheRef.current.get(targetFile);
          if (cached) workspaceCacheRef.current.set(targetFile, {
            ...cached,
            saveState: "local",
            history: cached.history.map((item) => item.id === entry.id ? { ...item, syncStatus: "error" } : item),
          });
        }
      });
  }, [currentUser.name, fileName, historyCursor]);

  const makeHistoryEntry = useCallback((changes: HistoryChange[], summary: string, labelId = selectedLabel.id, plantId = selectedPlantId, partId = selectedPlantPartId) => {
    if (!changes.length) return;
    const nextAssignments = new Map(assignments);
    changes.forEach((change) => {
      if (change.next) nextAssignments.set(change.index, change.next);
      else nextAssignments.delete(change.index);
    });
    setAssignments(nextAssignments);
    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      labelId,
      summary,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      changes,
      actor: currentUser.name,
      syncStatus: "pending",
    };
    const nextPlants = applyChangesToSelectedPlant(plants, plantId, changes, labels, partId);
    if (nextPlants !== plants) setPlants(nextPlants);
    saveHistoryEntry(entry, nextAssignments, nextPlants === plants ? undefined : nextPlants);
  }, [assignments, currentUser.name, labels, plants, saveHistoryEntry, selectedLabel.id, selectedPlantId, selectedPlantPartId]);

  const commitIndices = (indices: number[], source: string, labelOverrideId?: string) => {
    const unique = [...new Set(indices)].filter(isSourceIndexEditable);
    if (annotationMode === "select") {
      selectionUndoRef.current.push({ selected: new Set(selectedIndices), steps: selectionSteps.map((step) => ({ ...step, selection: [...step.selection] })), cursor: selectionStepCursor });
      selectionRedoRef.current = [];
      setSelectionUndoDepth(selectionUndoRef.current.length);
      setSelectionRedoDepth(0);
      const effectiveOperation = tool === "eraser" ? "subtract" : selectionOperation;
      const nextSelection = applySelectionOperation(selectedIndices, unique, effectiveOperation);
      const nextSteps = [...selectionSteps.slice(0, selectionStepCursor), {
        id: crypto.randomUUID(),
        source,
        operation: effectiveOperation,
        count: unique.length,
        selection: [...nextSelection],
      }];
      setSelectedIndices(nextSelection);
      setSelectionSteps(nextSteps);
      setSelectionStepCursor(nextSteps.length);
      setPendingIndices(new Set());
      return;
    }
    const targetLabel = labelOverrideId ? labelById.get(labelOverrideId) ?? selectedLabel : selectedLabel;
    const nextLabel = tool === "eraser" || targetLabel.id === "none" ? undefined : targetLabel.id;
    const changes = unique.map((index) => ({
      index,
      previous: assignments.get(index),
      next: nextLabel,
    })).filter((change) => change.previous !== change.next);
    makeHistoryEntry(changes, `${source}: ${changes.length.toLocaleString()} points → ${tool === "eraser" ? "None" : targetLabel.name}`, tool === "eraser" ? "none" : targetLabel.id);
  };

  const finishBrushStroke = () => {
    const touched = interactionRef.current.touched;
    if (!touched.size) return;
    if (annotationMode === "select") {
      commitIndices([...touched.keys()], "Brush");
      touched.clear();
      return;
    }
    const nextLabel = tool === "eraser" || selectedLabel.id === "none" ? undefined : selectedLabel.id;
    const changes = [...touched.entries()].map(([index, previous]) => ({ index, previous, next: nextLabel }))
      .filter((change) => change.previous !== change.next);
    const snapshot = new Map(assignments);
    changes.forEach((change) => {
      if (change.next) snapshot.set(change.index, change.next);
      else snapshot.delete(change.index);
    });
    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      labelId: tool === "eraser" ? "none" : selectedLabel.id,
      summary: `${tool === "eraser" ? "Eraser" : "Brush"}: ${changes.length.toLocaleString()} points → ${tool === "eraser" ? "None" : selectedLabel.name}`,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      changes,
      actor: currentUser.name,
      syncStatus: "pending",
    };
    if (changes.length) {
      const nextPlants = applyChangesToSelectedPlant(plants, selectedPlantId, changes, labels, selectedPlantPartId);
      if (nextPlants !== plants) setPlants(nextPlants);
      saveHistoryEntry(entry, snapshot, nextPlants === plants ? undefined : nextPlants);
    }
    touched.clear();
  };

  const cancelSelection = useCallback(() => {
    const interaction = interactionRef.current;
    if (interaction.mode === "brush" && interaction.touched.size) {
      setAssignments((current) => {
        const restored = new Map(current);
        interaction.touched.forEach((previous, index) => {
          if (previous) restored.set(index, previous);
          else restored.delete(index);
        });
        return restored;
      });
    }
    interaction.mode = null;
    interaction.touched.clear();
    interaction.path = [];
    interaction.seedIndex = null;
    interaction.seedDepth = null;
    interaction.button = null;
    setSelectionPreview(null);
    setPendingIndices(new Set());
  }, []);

  const canvasCoordinates = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const editableSourceIndices = useCallback((indices: number[]) => indices.filter(isSourceIndexEditable), [isSourceIndexEditable]);

  const regionGrowthSourceIndices = useCallback((seedIndex: number, sensitivity: number) => {
    if (!growthIndexRef.current || growthIndexRef.current.points !== points) growthIndexRef.current = createRegionGrowthIndex(points);
    if (normalAware && (!normalIndexRef.current || normalIndexRef.current.points !== points)) normalIndexRef.current = createNormalIndex(points);
    return editableSourceIndices(regionGrow(points, seedIndex, sensitivity, {
      growthIndex: growthIndexRef.current,
      normalIndex: normalAware ? normalIndexRef.current ?? undefined : undefined,
      normalAngle,
      smooth: smoothGrowth,
    }).map((index) => points[index]?.sourceIndex ?? index));
  }, [editableSourceIndices, normalAngle, normalAware, points, smoothGrowth]);

  const setControlledSeedsAndPreview = useCallback((next: ControlledGrowthSeed[]) => {
    setControlledGrowthSeeds(next);
    setPendingIndices(new Set(next.flatMap((seed) => seed.indices)));
  }, []);

  const addControlledGrowthSeed = useCallback((pointIndex: number) => {
    const seed: ControlledGrowthSeed = {
      id: crypto.randomUUID(),
      pointIndex,
      sensitivity: brushRadius,
      indices: regionGrowthSourceIndices(pointIndex, brushRadius),
      labelId: selectedLabel.id,
      showMarker: true,
    };
    setControlledGrowthSeeds((current) => {
      const next = [...current, seed];
      setPendingIndices(new Set(next.flatMap((item) => item.indices)));
      return next;
    });
  }, [brushRadius, regionGrowthSourceIndices, selectedLabel.id]);

  const updateControlledGrowthSeed = useCallback((id: string, sensitivity: number) => {
    setControlledGrowthSeeds((current) => {
      const next = current.map((seed) => seed.id === id ? { ...seed, sensitivity, indices: regionGrowthSourceIndices(seed.pointIndex, sensitivity) } : seed);
      setPendingIndices(new Set(next.flatMap((seed) => seed.indices)));
      return next;
    });
  }, [regionGrowthSourceIndices]);

  const confirmControlledGrowthSeed = useCallback((id: string) => {
    const seed = controlledGrowthSeeds.find((candidate) => candidate.id === id);
    if (!seed) return;
    commitIndices(seed.indices, "Controlled region growth", seed.labelId);
    setControlledSeedsAndPreview(controlledGrowthSeeds.filter((candidate) => candidate.id !== id));
  }, [controlledGrowthSeeds, setControlledSeedsAndPreview]);

  const confirmAllControlledGrowthSeeds = useCallback(() => {
    if (!controlledGrowthSeeds.length) return;
    if (annotationMode === "select") {
      commitIndices([...new Set(controlledGrowthSeeds.flatMap((seed) => seed.indices))], "Controlled region growth");
    } else {
      const targetByPoint = new Map<number, string>();
      controlledGrowthSeeds.forEach((seed) => seed.indices.forEach((index) => targetByPoint.set(index, seed.labelId)));
      const changes = [...targetByPoint].map(([index, labelId]) => ({
        index,
        previous: assignments.get(index),
        next: labelId === "none" ? undefined : labelId,
      })).filter((change) => change.previous !== change.next);
      const labelIds = new Set(controlledGrowthSeeds.map((seed) => seed.labelId));
      const labelName = labelIds.size === 1 ? labelById.get([...labelIds][0])?.name ?? "None" : "mixed classes";
      makeHistoryEntry(changes, `Controlled region growth: ${changes.length.toLocaleString()} points → ${labelName}`, labelIds.size === 1 ? [...labelIds][0] : "none");
    }
    setControlledSeedsAndPreview([]);
  }, [annotationMode, assignments, controlledGrowthSeeds, labelById, makeHistoryEntry, setControlledSeedsAndPreview]);

  const cancelControlledGrowthSeed = useCallback((id: string) => {
    setControlledSeedsAndPreview(controlledGrowthSeeds.filter((seed) => seed.id !== id));
  }, [controlledGrowthSeeds, setControlledSeedsAndPreview]);

  const toggleControlledGrowthMarker = useCallback((id: string) => {
    setControlledGrowthSeeds((current) => current.map((seed) => seed.id === id ? { ...seed, showMarker: !seed.showMarker } : seed));
  }, []);

  const lassoCandidateIndices = useCallback((polygon: ScreenPoint[]) => {
    if (polygon.length < 3) return [];
    let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
    polygon.forEach((point) => {
      left = Math.min(left, point.x); right = Math.max(right, point.x);
      top = Math.min(top, point.y); bottom = Math.max(bottom, point.y);
    });
    let minimumDepth = Infinity; let maximumDepth = -Infinity;
    projectedRef.current.forEach((point) => {
      minimumDepth = Math.min(minimumDepth, point.depth);
      maximumDepth = Math.max(maximumDepth, point.depth);
    });
    const depthLimit = Math.max(0.001, maximumDepth - minimumDepth) * Math.max(0.005, Math.min(0.25, depthTolerance / 100));
    const seedDepth = interactionRef.current.seedDepth;
    return projectedRef.current
      .filter((point) => point.x >= left && point.x <= right && point.y >= top && point.y <= bottom)
      .filter((point) => pointInPolygon(point, polygon))
      .filter((point) => !visibleOnly || seedDepth === null || Math.abs(point.depth - seedDepth) <= depthLimit)
      .map((point) => point.sourceIndex)
      .filter(isSourceIndexEditable);
  }, [depthTolerance, isSourceIndexEditable, visibleOnly]);

  const lassoChangedIndices = (polygon: ScreenPoint[]) => {
    const candidates = lassoCandidateIndices(polygon);
    if (annotationMode === "paint") {
      const targetLabel = tool === "eraser" || selectedLabel.id === "none" ? undefined : selectedLabel.id;
      return candidates.filter((index) => assignments.get(index) !== targetLabel);
    }
    const nextSelection = applySelectionOperation(selectedIndices, candidates, selectionOperation);
    return [...new Set([...selectedIndices, ...nextSelection])]
      .filter((index) => selectedIndices.has(index) !== nextSelection.has(index));
  };

  const centerOnPoint = useCallback((pointIndex: number, showDetails = true) => {
    const point = points[pointIndex];
    if (!point) return;
    setSelectedPoint(showDetails ? pointIndex : null);
    setOrbitPivot({ x: point.x, y: point.y, z: point.z });
    setPan({ x: 0, y: 0 });
  }, [points]);

  const translateOrbitPivotByScreen = useCallback((screenX: number, screenY: number) => {
    const transform = cameraTransformRef.current;
    const scale = Math.max(0.000001, transform.scale);
    const rotatedX = -screenX / scale;
    const rotatedY = -(screenY / scale) * transform.sinPitch;
    const deltaZ = (screenY / scale) * transform.cosPitch;
    const deltaX = rotatedX * transform.cosYaw + rotatedY * transform.sinYaw;
    const deltaY = -rotatedX * transform.sinYaw + rotatedY * transform.cosYaw;
    setOrbitPivot((current) => {
      const pivot = current ?? transform.defaultPivot;
      return { x: pivot.x + deltaX, y: pivot.y + deltaY, z: pivot.z + deltaZ };
    });
  }, []);

  const onCanvasDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const zAxis = zAxisRef.current;
    if (zAxis && distanceToSegment({ x, y }, zAxis.from, zAxis.to) <= 9) {
      setOrbitPivot(null);
      setPan({ x: 0, y: 0 });
      return;
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const { x, y } = canvasCoordinates(event);
    if (historyPreview && event.button === 0) return;
    if (event.button === 0 && tool !== "inspect" && !canAnnotateCurrentFile) {
      setLoadError("This file is finished and locked. Reopen it before editing annotations.");
      return;
    }
    if (event.button === 2 && ["brush", "box", "lasso", "region-grow"].includes(interactionRef.current.mode ?? "")) {
      event.preventDefault();
      cancelSelection();
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const ctrlRotate = event.button === 2 && event.ctrlKey;
    const shiftedPan = event.button === 2 && event.shiftKey && controls.shiftRightPan && !ctrlRotate;
    if (shiftedPan) shiftTapRef.current.used = true;
    const rightClickPoint = event.button === 2 && rightClickPivot && !shiftedPan ? nearestPoint(x, y, Math.max(18, brushRadius)) : null;
    interactionRef.current = { ...interactionRef.current, x, y, startX: x, startY: y, touched: new Map(), path: [{ x, y }], seedIndex: rightClickPoint?.index ?? null, seedDepth: null, button: event.button };
    if (event.button === 2) {
      const action = ctrlRotate ? "rotate" : shiftedPan ? "pan" : controls.rightMouseAction;
      interactionRef.current.mode = action === "none" ? null : action;
      if (action === "pan" && rightClickPivot && (pan.x || pan.y)) {
        translateOrbitPivotByScreen(pan.x, pan.y);
        setPan({ x: 0, y: 0 });
      }
    }
    else if (event.button === 1) interactionRef.current.mode = controls.middleMouseAction === "none" ? null : controls.middleMouseAction;
    else if (event.button === 0 && (tool === "brush" || tool === "eraser")) {
      const nearest = nearestPoint(x, y, Math.max(brushRadius, 16), true);
      interactionRef.current.mode = "brush";
      interactionRef.current.seedDepth = nearest?.depth ?? null;
      applyBrush(x, y);
    } else if (event.button === 0 && tool === "box") {
      interactionRef.current.seedDepth = nearestPoint(x, y, Math.max(18, brushRadius), true)?.depth ?? null;
      interactionRef.current.mode = "box";
      setSelectionPreview(boxShape === "ellipse"
        ? { type: "ellipse", points: [{ x, y }, { x, y }] }
        : { type: "box", points: [{ x, y }, { x, y }, { x, y }, { x, y }] });
    } else if (event.button === 0 && tool === "lasso") {
      interactionRef.current.seedDepth = nearestPoint(x, y, Math.max(18, brushRadius), true)?.depth ?? null;
      interactionRef.current.mode = "lasso";
      setSelectionPreview({ type: "lasso", points: [{ x, y }] });
    } else if (event.button === 0 && tool === "region-grow") {
      const nearest = nearestPoint(x, y, Math.max(16, brushRadius), true);
      interactionRef.current.mode = nearest ? "region-grow" : null;
      interactionRef.current.seedIndex = nearest?.index ?? null;
      if (nearest) {
        lastRegionPreviewRef.current = performance.now();
        setPendingIndices(new Set(regionGrowthSourceIndices(nearest.index, brushRadius)));
      }
    } else if (event.button === 0 && tool === "controlled-region-grow") {
      const nearest = nearestPoint(x, y, Math.max(16, brushRadius), true);
      interactionRef.current.mode = null;
      if (nearest) addControlledGrowthSeed(nearest.index);
    } else if (event.button === 0) {
      const nearest = nearestPoint(x, y);
      setSelectedPoint(nearest?.index ?? null);
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const { x, y } = canvasCoordinates(event);
    setBrushCursor({ x, y, visible: true });
    const deltaX = x - interactionRef.current.x;
    const deltaY = y - interactionRef.current.y;
    if (interactionRef.current.mode === "pan") {
      const panX = deltaX * controls.panSensitivity;
      const panY = deltaY * controls.panSensitivity;
      if (interactionRef.current.button === 2 && rightClickPivot) translateOrbitPivotByScreen(panX, panY);
      else setPan((current) => ({ x: current.x + panX, y: current.y + panY }));
    }
    if (interactionRef.current.mode === "rotate") {
      const sensitivity = controls.orbitSensitivity * 0.01;
      setRotation((current) => ({
        yaw: current.yaw - deltaX * sensitivity,
        pitch: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, current.pitch + deltaY * sensitivity)),
      }));
    }
    if (interactionRef.current.mode === "brush") applyBrush(x, y);
    if (interactionRef.current.mode === "box") {
      const { startX, startY } = interactionRef.current;
      setSelectionPreview(boxShape === "ellipse"
        ? { type: "ellipse", points: [{ x: startX, y: startY }, { x, y }] }
        : { type: "box", points: [{ x: startX, y: startY }, { x, y: startY }, { x, y }, { x: startX, y }] });
    }
    if (interactionRef.current.mode === "lasso") {
      const previous = interactionRef.current.path.at(-1);
      if (!previous || Math.hypot(previous.x - x, previous.y - y) >= Math.max(2, brushSpacing)) {
        interactionRef.current.path.push({ x, y });
        const polygon = [...interactionRef.current.path];
        setSelectionPreview({ type: "lasso", points: polygon });
        const now = performance.now();
        if (now - lastLassoPreviewRef.current >= 45) {
          lastLassoPreviewRef.current = now;
          setPendingIndices(new Set(lassoChangedIndices(polygon)));
        }
      }
    }
    if (interactionRef.current.mode === "region-grow" && interactionRef.current.seedIndex !== null) {
      const sensitivity = Math.max(4, Math.min(120, brushRadius + (x - interactionRef.current.startX) * 0.35));
      const now = performance.now();
      if (now - lastRegionPreviewRef.current >= 55) {
        lastRegionPreviewRef.current = now;
        setPendingIndices(new Set(regionGrowthSourceIndices(interactionRef.current.seedIndex, sensitivity)));
      }
    }
    interactionRef.current.x = x;
    interactionRef.current.y = y;
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const mode = interactionRef.current.mode;
    const { x, y } = canvasCoordinates(event);
    const depths = projectedRef.current.map((point) => point.depth);
    const depthLimit = (Math.max(...depths, 0) - Math.min(...depths, 0)) * Math.max(0.005, Math.min(0.25, depthTolerance / 100));
    const seedDepth = interactionRef.current.seedDepth;
    const withinDepth = (point: ProjectedPoint) => !visibleOnly || seedDepth === null || Math.abs(point.depth - seedDepth) <= depthLimit;
    if (mode === "brush") finishBrushStroke();
    if (mode === "box") {
      const left = Math.min(interactionRef.current.startX, x);
      const right = Math.max(interactionRef.current.startX, x);
      const top = Math.min(interactionRef.current.startY, y);
      const bottom = Math.max(interactionRef.current.startY, y);
      const centerX = (left + right) / 2;
      const centerY = (top + bottom) / 2;
      const radiusX = Math.max(1, (right - left) / 2);
      const radiusY = Math.max(1, (bottom - top) / 2);
      const insideShape = (point: ProjectedPoint) => boxShape === "ellipse"
        ? ((point.x - centerX) / radiusX) ** 2 + ((point.y - centerY) / radiusY) ** 2 <= 1
        : point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
      commitIndices(projectedRef.current.filter((point) => insideShape(point) && withinDepth(point)).map((point) => point.sourceIndex), boxShape === "ellipse" ? "Round box" : "Box");
    }
    if (mode === "lasso" && interactionRef.current.path.length >= 3) {
      const polygon = interactionRef.current.path;
      commitIndices(lassoCandidateIndices(polygon), "Lasso");
    }
    if (mode === "region-grow" && interactionRef.current.seedIndex !== null) {
      const sensitivity = Math.max(4, Math.min(120, brushRadius + (x - interactionRef.current.startX) * 0.35));
      commitIndices(regionGrowthSourceIndices(interactionRef.current.seedIndex, sensitivity), "Region growth");
    }
    const movedDistance = Math.hypot(x - interactionRef.current.startX, y - interactionRef.current.startY);
    if (event.type !== "pointercancel" && interactionRef.current.button === 2 && rightClickPivot && movedDistance <= 5 && interactionRef.current.seedIndex !== null) {
      centerOnPoint(interactionRef.current.seedIndex, false);
    }
    interactionRef.current.mode = null;
    interactionRef.current.seedIndex = null;
    interactionRef.current.seedDepth = null;
    interactionRef.current.button = null;
    setSelectionPreview(null);
    if (tool !== "controlled-region-grow") setPendingIndices(new Set());
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    setZoom((current) => Math.min(12, Math.max(0.15, current * Math.exp(-event.deltaY * 0.001 * controls.zoomSensitivity))));
  };

  const setView = (view: ViewName) => {
    const views: Record<ViewName, { yaw: number; pitch: number }> = {
      front: { yaw: 0, pitch: 0 },
      back: { yaw: Math.PI, pitch: 0 },
      left: { yaw: Math.PI / 2, pitch: 0 },
      right: { yaw: -Math.PI / 2, pitch: 0 },
      top: { yaw: 0, pitch: Math.PI / 2 },
      bottom: { yaw: 0, pitch: -Math.PI / 2 },
    };
    setRotation(views[view]);
    setPan({ x: 0, y: 0 });
  };

  const resetYAxisOrbit = () => {
    setOrbitPivot(null);
    setRotation({ yaw: 0, pitch: 0 });
    setPan({ x: 0, y: 0 });
  };

  const assignmentsAtHistoryCursor = useCallback((cursor: number) => {
    const boundedCursor = Math.max(0, Math.min(history.length, cursor));
    const rebuilt = new Map(historyBaseRef.current);
    history.slice(0, boundedCursor).filter((entry) => !entry.disabled).forEach((entry) => entry.changes.forEach((change) => {
      if (change.next) rebuilt.set(change.index, change.next);
      else rebuilt.delete(change.index);
    }));
    return { boundedCursor, rebuilt };
  }, [history]);

  const jumpToHistory = useCallback((cursor: number) => {
    const { boundedCursor, rebuilt } = assignmentsAtHistoryCursor(cursor);
    setAssignments(rebuilt);
    setHistoryCursor(boundedCursor);
    setSelectedPoint(null);
    setHistoryPreview(null);
    beforeHistoryPreviewRef.current = null;
  }, [assignmentsAtHistoryCursor, setAssignments, setHistoryCursor, setSelectedPoint]);

  const persistAssignmentSnapshot = useCallback((snapshot: Map<number, string>, summary: string) => {
    const targetFile = fileName;
    setSaveState("saving");
    const persist = async () => {
      const expectedVersion = currentFileRef.current === targetFile
        ? fileVersionRef.current
        : workspaceCacheRef.current.get(targetFile)?.fileVersion ?? 1;
      const response = await fetch("/api/annotations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileId: targetFile, snapshot: [...snapshot.entries()], summary, expectedVersion }),
      });
      if (response.status === 409) {
        const conflict = (await response.json()) as { currentVersion?: number };
        throw new SaveConflictError(conflict.currentVersion ?? expectedVersion);
      }
      if (!response.ok) throw new Error("Snapshot save failed");
      return response.json() as Promise<{ version: number }>;
    };
    const previousSave = saveQueueRef.current.get(targetFile) ?? Promise.resolve();
    const queuedSave = previousSave.catch(() => undefined).then(persist);
    saveQueueRef.current.set(targetFile, queuedSave);
    queuedSave.then((result) => {
      if (currentFileRef.current !== targetFile) return;
      fileVersionRef.current = result.version;
      setSaveState("saved");
      setSaveConflict(null);
      setCloudVersions((current) => [...current.filter((version) => version.version !== result.version), {
        version: result.version,
        actor: currentUser.name,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        summary,
        assignments: new Map(snapshot),
      }].sort((first, second) => first.version - second.version));
    }).catch((error: unknown) => {
      if (currentFileRef.current !== targetFile) return;
      setSaveState("local");
      if (error instanceof SaveConflictError) setSaveConflict({ currentVersion: error.currentVersion, message: "Another collaborator saved this file first. Your Undo/Redo state remains local." });
    });
  }, [currentUser.name, fileName]);

  const toggleHistoryEntry = useCallback((entryIndex: number) => {
    const target = history[entryIndex];
    if (!target) return;
    const nextHistory = history.map((entry, index) => index === entryIndex ? { ...entry, disabled: !entry.disabled } : entry);
    const rebuilt = new Map(historyBaseRef.current);
    nextHistory.filter((entry) => !entry.disabled).forEach((entry) => entry.changes.forEach((change) => {
      if (change.next) rebuilt.set(change.index, change.next);
      else rebuilt.delete(change.index);
    }));
    setHistory(nextHistory);
    setHistoryCursor(nextHistory.length);
    setAssignments(rebuilt);
    setSelectedPoint(null);
    persistAssignmentSnapshot(rebuilt, `${target.disabled ? "Restored" : "Disabled"} history item: ${target.summary}`);
  }, [history, persistAssignmentSnapshot]);

  const persistPlants = useCallback(async (nextPlants: CanopyPlant[], summary: string) => {
    const targetFile = fileName;
    setPlants(nextPlants);
    setSaveState("saving");
    const persist = async () => {
      const expectedVersion = currentFileRef.current === targetFile
        ? fileVersionRef.current
        : workspaceCacheRef.current.get(targetFile)?.fileVersion ?? 1;
      const response = await fetch("/api/plants", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileId: targetFile, expectedVersion, plants: nextPlants }),
      });
      if (response.status === 409) {
        const conflict = await response.json() as { currentVersion?: number };
        throw new SaveConflictError(conflict.currentVersion ?? expectedVersion);
      }
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(failure?.error ?? "Plant hierarchy save failed");
      }
      return response.json() as Promise<{ version: number }>;
    };
    const previousSave = saveQueueRef.current.get(targetFile) ?? Promise.resolve();
    const queuedSave = previousSave.catch(() => undefined).then(persist);
    saveQueueRef.current.set(targetFile, queuedSave);
    try {
      const result = await queuedSave;
      if (currentFileRef.current === targetFile) fileVersionRef.current = result.version;
      else {
        const cached = workspaceCacheRef.current.get(targetFile);
        if (cached) workspaceCacheRef.current.set(targetFile, { ...cached, fileVersion: result.version, saveState: "saved" });
      }
      if (currentFileRef.current !== targetFile) return;
      setSaveState("saved");
      setSaveConflict(null);
      setLoadError((current) => current?.startsWith("Plant hierarchy") ? null : current);
    } catch (error) {
      if (currentFileRef.current !== targetFile) return;
      setSaveState("local");
      if (error instanceof SaveConflictError) setSaveConflict({ currentVersion: error.currentVersion, message: `${summary} is local because another collaborator changed the file.` });
      else setLoadError(`Plant hierarchy could not be saved: ${error instanceof Error ? error.message : "Unknown server error"}`);
    }
  }, [fileName]);

  const addEmptyPlant = useCallback(() => {
    const plant: CanopyPlant = {
      id: crypto.randomUUID(),
      name: `Plant ${plants.length + 1}`,
      pointIndices: [],
      hidden: false,
      highlightBoundary: false,
      parts: [],
    };
    setSelectedPlantId(plant.id);
    setSelectedPlantIds(new Set([plant.id]));
    setSelectedPlantPartId(null);
    setExpandedPlants((current) => new Set([...current, plant.id]));
    void persistPlants([...plants, plant], `Created ${plant.name}`);
  }, [persistPlants, plants]);

  const automaticallySegmentPlants = useCallback(() => {
    if (!points.length) {
      setLoadError("Automatic plant segmentation needs a loaded point cloud.");
      return;
    }
    const clusters = clusterPointCloudPlants(points, 5);
    const next = clusters.map((cluster, plantIndex): CanopyPlant => ({
      id: crypto.randomUUID(),
      name: `Plant ${plantIndex + 1}`,
      pointIndices: cluster.pointIndices,
      hidden: false,
      highlightBoundary: true,
      parts: labels.filter((label) => label.id !== "none").flatMap((label) => {
        const membership = new Set(cluster.pointIndices);
        const pointIndices = [...assignments.entries()].filter(([pointIndex, labelId]) => labelId === label.id && membership.has(pointIndex)).map(([pointIndex]) => pointIndex);
        return pointIndices.length ? [{ id: crypto.randomUUID(), name: `${label.name} segment`, labelId: label.id, pointIndices, hidden: false }] : [];
      }),
    })).filter((plant) => plant.pointIndices.length);
    if (!next.length) {
      setLoadError("No spatially connected plants could be found in this point cloud.");
      return;
    }
    setLoadError(null);
    setExpandedPlants(new Set(next.map((plant) => plant.id)));
    setSelectedPlantId(next[0].id);
    setSelectedPlantIds(new Set([next[0].id]));
    setSelectedPlantPartId(null);
    void persistPlants(next, `Automatically segmented the point cloud into ${next.length} plants`);
  }, [assignments, labels, persistPlants, points]);

  const updatePlantHierarchy = useCallback((updater: (current: CanopyPlant[]) => CanopyPlant[], summary: string) => {
    const next = updater(plants);
    void persistPlants(next, summary);
  }, [persistPlants, plants]);

  const selectPlant = useCallback((plantId: string, event: ReactMouseEvent<HTMLButtonElement>) => {
    setSelectedPlantPartId(null);
    if (event.ctrlKey || event.metaKey) {
      setSelectedPlantIds((current) => {
        const next = new Set(current);
        if (next.has(plantId)) {
          if (next.size > 1) next.delete(plantId);
        } else next.add(plantId);
        setSelectedPlantId(next.has(plantId) ? plantId : [...next][0] ?? null);
        return next;
      });
      return;
    }
    setSelectedPlantId(plantId);
    setSelectedPlantIds(new Set([plantId]));
  }, []);

  const togglePlantVisibility = useCallback((plantId: string, partId?: string) => {
    updatePlantHierarchy((current) => current.map((plant) => plant.id !== plantId ? plant : partId
      ? { ...plant, parts: plant.parts.map((part) => part.id === partId ? { ...part, hidden: !part.hidden } : part) }
      : { ...plant, hidden: !plant.hidden }), "Changed plant visibility");
  }, [updatePlantHierarchy]);

  const toggleAllPlantBoundaries = useCallback(() => {
    const enable = !allPlantBoundariesHighlighted;
    updatePlantHierarchy((current) => current.map((plant) => ({ ...plant, highlightBoundary: !plant.hidden && enable })), `${enable ? "Enabled" : "Disabled"} all plant boundaries`);
  }, [allPlantBoundariesHighlighted, updatePlantHierarchy]);

  const fillPlantPartInterior = useCallback((plantId: string, partId: string) => {
    const plant = plants.find((candidate) => candidate.id === plantId);
    const part = plant?.parts.find((candidate) => candidate.id === partId);
    if (!plant || !part) return;
    const gaps = findSegmentInteriorGaps(points, part.pointIndices, plant.pointIndices, assignments);
    if (!gaps.length) {
      setLoadError(`No enclosed unlabeled gaps were found inside ${part.name}.`);
      return;
    }
    setSelectedPlantId(plantId);
    setSelectedPlantIds(new Set([plantId]));
    setSelectedPlantPartId(partId);
    setExpandedPlants((current) => new Set([...current, plantId]));
    const changes = gaps.map((index) => ({ index, previous: assignments.get(index), next: part.labelId }));
    makeHistoryEntry(changes, `Filled ${gaps.length.toLocaleString()} interior gaps in ${part.name}`, part.labelId, plantId, partId);
    setLoadError(null);
  }, [assignments, makeHistoryEntry, plants, points]);

  const splitSelectedPlantPart = useCallback(() => {
    if (!selectedPlantPartId) return;
    updatePlantHierarchy((current) => current.map((plant) => {
      const index = plant.parts.findIndex((part) => part.id === selectedPlantPartId);
      if (index < 0 || plant.parts[index].pointIndices.length < 2) return plant;
      const source = plant.parts[index];
      const selectedForSplit = source.pointIndices.filter((pointIndex) => selectedIndices.has(pointIndex));
      const useSelection = selectedForSplit.length > 0 && selectedForSplit.length < source.pointIndices.length;
      const midpoint = Math.ceil(source.pointIndices.length / 2);
      const secondIndices = useSelection ? selectedForSplit : source.pointIndices.slice(midpoint);
      const secondSet = new Set(secondIndices);
      const first = { ...source, pointIndices: source.pointIndices.filter((pointIndex) => !secondSet.has(pointIndex)) };
      const second = { ...source, id: crypto.randomUUID(), name: `${source.name} split`, pointIndices: secondIndices };
      const parts = [...plant.parts];
      parts.splice(index, 1, first, second);
      setSelectedPlantPartId(second.id);
      return { ...plant, parts };
    }), "Split plant part");
    setSelectedIndices(new Set());
  }, [selectedIndices, selectedPlantPartId, updatePlantHierarchy]);

  const mergeSelectedPlantPart = useCallback(() => {
    if (!selectedPlantPartId) return;
    updatePlantHierarchy((current) => current.map((plant) => {
      const index = plant.parts.findIndex((part) => part.id === selectedPlantPartId);
      if (index <= 0) return plant;
      const target = plant.parts[index - 1];
      const source = plant.parts[index];
      if (target.labelId !== source.labelId) return plant;
      const merged = { ...target, pointIndices: [...new Set([...target.pointIndices, ...source.pointIndices])] };
      const parts = plant.parts.filter((_, partIndex) => partIndex !== index).map((part, partIndex) => partIndex === index - 1 ? merged : part);
      setSelectedPlantPartId(merged.id);
      return { ...plant, parts };
    }), "Merged plant parts");
  }, [selectedPlantPartId, updatePlantHierarchy]);

  const splitSelectedPlant = useCallback(() => {
    if (!selectedPlantId) return;
    const source = plants.find((plant) => plant.id === selectedPlantId);
    if (!source) return;
    const sourceMembership = new Set(source.pointIndices);
    const splitSelection = new Set([...selectedIndices].filter((index) => sourceMembership.has(index)));
    if (!splitSelection.size || splitSelection.size === source.pointIndices.length) {
      setLoadError("Select some, but not all, points of the active plant before splitting it.");
      return;
    }
    const newPlantId = crypto.randomUUID();
    const next = splitPlantBySelection(plants, selectedPlantId, splitSelection, {
      id: newPlantId,
      name: `Plant ${plants.length + 1}`,
    });
    setSelectedPlantId(newPlantId);
    setSelectedPlantIds(new Set([newPlantId]));
    setSelectedPlantPartId(null);
    setExpandedPlants((current) => new Set([...current, selectedPlantId, newPlantId]));
    setSelectedIndices(new Set());
    setLoadError(null);
    void persistPlants(next, `Split ${source.name}`);
  }, [persistPlants, plants, selectedIndices, selectedPlantId]);

  const mergeSelectedWholePlants = useCallback(() => {
    const target = plants.find((plant) => selectedPlantIds.has(plant.id));
    const next = mergePlants(plants, selectedPlantIds);
    if (!target || next === plants) {
      setLoadError("Ctrl-click at least two plants, then choose Merge plants.");
      return;
    }
    setSelectedPlantId(target.id);
    setSelectedPlantIds(new Set([target.id]));
    setSelectedPlantPartId(null);
    setExpandedPlants((current) => new Set([...current, target.id]));
    setLoadError(null);
    void persistPlants(next, `Merged ${selectedPlantIds.size} plants into ${target.name}`);
  }, [persistPlants, plants, selectedPlantIds]);

  const moveSelectedPlantPart = useCallback(() => {
    if (!selectedPlantPartId) return;
    let movedPart: CanopyPlant["parts"][number] | null = null;
    let sourcePlantId = "";
    const without = plants.map((plant) => {
      const part = plant.parts.find((candidate) => candidate.id === selectedPlantPartId);
      if (!part) return plant;
      movedPart = part;
      sourcePlantId = plant.id;
      return { ...plant, parts: plant.parts.filter((candidate) => candidate.id !== selectedPlantPartId) };
    });
    if (!movedPart) return;
    const partToMove = movedPart as CanopyPlant["parts"][number];
    let target = without.find((plant) => plant.id !== sourcePlantId);
    let next = without;
    if (!target) {
      target = { id: crypto.randomUUID(), name: `Plant ${plants.length + 1}`, pointIndices: [], hidden: false, highlightBoundary: false, parts: [] };
      next = [...without, target];
    }
    const movedIndices = new Set(partToMove.pointIndices);
    next = next.map((plant) => plant.id === target!.id
      ? { ...plant, pointIndices: [...new Set([...plant.pointIndices, ...partToMove.pointIndices])], parts: [...plant.parts, partToMove] }
      : plant.id === sourcePlantId ? { ...plant, pointIndices: plant.pointIndices.filter((index) => !movedIndices.has(index)) } : plant);
    setSelectedPlantId(target.id);
    setSelectedPlantIds(new Set([target.id]));
    setExpandedPlants((current) => new Set([...current, target!.id]));
    void persistPlants(next, "Moved plant part");
  }, [persistPlants, plants, selectedPlantPartId]);

  const uploadConflictingChanges = useCallback(async () => {
    if (!saveConflict) return;
    const targetFile = fileName;
    const snapshot = new Map(assignments);
    const expectedVersion = saveConflict.currentVersion;
    setSaveState("saving");
    try {
      const response = await fetch("/api/annotations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fileId: targetFile,
          snapshot: [...snapshot.entries()],
          summary: "Conflict resolution: uploaded local assignments",
          expectedVersion,
        }),
      });
      if (response.status === 409) {
        const conflict = (await response.json()) as { currentVersion?: number };
        setSaveConflict({
          currentVersion: conflict.currentVersion ?? expectedVersion,
          message: "The server changed again while uploading. Your local assignments are still intact.",
        });
        setSaveState("local");
        return;
      }
      if (!response.ok) throw new Error("Conflict upload failed");
      const result = (await response.json()) as { version: number };
      if (currentFileRef.current !== targetFile) return;
      fileVersionRef.current = result.version;
      setHistory((current) => current.map((entry, index) => index < historyCursor ? { ...entry, syncStatus: "saved" } : entry));
      setCloudVersions((current) => [...current.filter((version) => version.version !== result.version), {
        version: result.version,
        actor: currentUser.name,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        summary: "Uploaded local assignments after a collaboration conflict",
        assignments: snapshot,
      }].sort((first, second) => first.version - second.version));
      setSaveConflict(null);
      setSaveState("saved");
    } catch {
      setSaveState("local");
      setSaveConflict((current) => current ? { ...current, message: "The local assignments could not be uploaded. They remain available in this tab." } : current);
    }
  }, [assignments, currentUser.name, fileName, historyCursor, saveConflict]);

  const undo = useCallback(() => {
    if (historyCursor <= 0) return;
    const target = assignmentsAtHistoryCursor(historyCursor - 1);
    jumpToHistory(target.boundedCursor);
    persistAssignmentSnapshot(target.rebuilt, `Undo: ${history[historyCursor - 1]?.summary ?? "previous edit"}`);
  }, [assignmentsAtHistoryCursor, history, historyCursor, jumpToHistory, persistAssignmentSnapshot]);
  const redo = useCallback(() => {
    if (historyCursor >= history.length) return;
    const target = assignmentsAtHistoryCursor(historyCursor + 1);
    jumpToHistory(target.boundedCursor);
    persistAssignmentSnapshot(target.rebuilt, `Redo: ${history[historyCursor]?.summary ?? "next edit"}`);
  }, [assignmentsAtHistoryCursor, history, historyCursor, jumpToHistory, persistAssignmentSnapshot]);

  const undoSelectionEdit = useCallback(() => {
    const previous = selectionUndoRef.current.pop();
    if (!previous) return false;
    selectionRedoRef.current.push({ selected: new Set(selectedIndices), steps: selectionSteps.map((step) => ({ ...step, selection: [...step.selection] })), cursor: selectionStepCursor });
    setSelectedIndices(new Set(previous.selected));
    setSelectionSteps(previous.steps.map((step) => ({ ...step, selection: [...step.selection] })));
    setSelectionStepCursor(previous.cursor);
    setPendingIndices(new Set());
    setSelectionUndoDepth(selectionUndoRef.current.length);
    setSelectionRedoDepth(selectionRedoRef.current.length);
    return true;
  }, [selectedIndices, selectionStepCursor, selectionSteps]);

  const redoSelectionEdit = useCallback(() => {
    const next = selectionRedoRef.current.pop();
    if (!next) return false;
    selectionUndoRef.current.push({ selected: new Set(selectedIndices), steps: selectionSteps.map((step) => ({ ...step, selection: [...step.selection] })), cursor: selectionStepCursor });
    setSelectedIndices(new Set(next.selected));
    setSelectionSteps(next.steps.map((step) => ({ ...step, selection: [...step.selection] })));
    setSelectionStepCursor(next.cursor);
    setPendingIndices(new Set());
    setSelectionUndoDepth(selectionUndoRef.current.length);
    setSelectionRedoDepth(selectionRedoRef.current.length);
    return true;
  }, [selectedIndices, selectionStepCursor, selectionSteps]);

  const restoreActiveSelectionStep = useCallback((stepIndex: number) => {
    const step = selectionSteps[stepIndex];
    if (!step) return;
    selectionUndoRef.current.push({ selected: new Set(selectedIndices), steps: selectionSteps.map((item) => ({ ...item, selection: [...item.selection] })), cursor: selectionStepCursor });
    selectionRedoRef.current = [];
    setSelectedIndices(new Set(step.selection));
    setSelectionStepCursor(stepIndex + 1);
    setPendingIndices(new Set());
    setSelectionUndoDepth(selectionUndoRef.current.length);
    setSelectionRedoDepth(0);
  }, [selectedIndices, selectionStepCursor, selectionSteps]);

  const restoreHistoricalSelectionStep = useCallback((entry: HistoryEntry, historyIndex: number, stepIndex: number) => {
    const steps = entry.selectionSteps ?? [];
    const step = steps[stepIndex];
    if (!step) return;
    jumpToHistory(historyIndex);
    setAnnotationMode("select");
    setSelectionSteps(steps.map((item) => ({ ...item, selection: [...item.selection] })));
    setSelectionStepCursor(stepIndex + 1);
    setSelectedIndices(new Set(step.selection));
    setPendingIndices(new Set());
    selectionUndoRef.current = [];
    selectionRedoRef.current = [];
    setSelectionUndoDepth(0);
    setSelectionRedoDepth(0);
  }, [jumpToHistory, setAnnotationMode]);

  const performUndo = useCallback(() => {
    if (annotationMode === "select" && undoSelectionEdit()) return;
    undo();
  }, [annotationMode, undo, undoSelectionEdit]);

  const performRedo = useCallback(() => {
    if (annotationMode === "select" && redoSelectionEdit()) return;
    redo();
  }, [annotationMode, redo, redoSelectionEdit]);

  const chooseLabel = useCallback((label: Label) => {
    setSelectedLabel(label);
    if (annotationMode !== "select" || !selectedIndices.size) return;
    if (!canAnnotateCurrentFile) {
      setLoadError("This file is read-only for annotators while it is in review or finished.");
      return;
    }
    const nextLabel = label.id === "none" ? undefined : label.id;
    const targetIndices = [...selectedIndices].filter((index) => !unlabeledOnly || !assignments.has(index));
    const changes = targetIndices.map((index) => ({
      index,
      previous: assignments.get(index),
      next: nextLabel,
    })).filter((change) => change.previous !== change.next);
    const nextAssignments = new Map(assignments);
    changes.forEach((change) => {
      if (change.next) nextAssignments.set(change.index, change.next);
      else nextAssignments.delete(change.index);
    });
    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      labelId: label.id,
      summary: `Selection: ${targetIndices.length.toLocaleString()} points → ${label.name}`,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      changes,
      actor: currentUser.name,
      syncStatus: "pending",
      kind: "selection-session",
      selectionSteps: selectionSteps.slice(0, selectionStepCursor).map((step) => ({ ...step, selection: [...step.selection] })),
    };
    setAssignments(nextAssignments);
    if (changes.length) {
      const nextPlants = applyChangesToSelectedPlant(plants, selectedPlantId, changes, labels, selectedPlantPartId);
      if (nextPlants !== plants) setPlants(nextPlants);
      saveHistoryEntry(entry, nextAssignments, nextPlants === plants ? undefined : nextPlants);
    }
    else {
      setHistory((current) => [...current.slice(0, historyCursor), { ...entry, syncStatus: "saved" }]);
      setHistoryCursor((current) => current + 1);
    }
    setSelectedIndices(new Set());
    setSelectionSteps([]);
    setSelectionStepCursor(0);
    selectionUndoRef.current = [];
    selectionRedoRef.current = [];
    setSelectionUndoDepth(0);
    setSelectionRedoDepth(0);
  }, [annotationMode, assignments, canAnnotateCurrentFile, currentUser.name, historyCursor, labels, plants, saveHistoryEntry, selectedIndices, selectedPlantId, selectedPlantPartId, selectionStepCursor, selectionSteps, setAssignments, setHistory, setHistoryCursor, setSelectedIndices, setSelectedLabel, setSelectionSteps, unlabeledOnly]);

  const discardSelection = useCallback(() => {
    if (!selectedIndices.size && !selectionSteps.length) return;
    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      labelId: "none",
      summary: `Selection discarded: ${selectedIndices.size.toLocaleString()} points`,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      changes: [],
      actor: currentUser.name,
      syncStatus: "saved",
      kind: "selection-session",
      selectionSteps: selectionSteps.slice(0, selectionStepCursor).map((step) => ({ ...step, selection: [...step.selection] })),
    };
    setHistory((current) => [...current.slice(0, historyCursor), entry]);
    setHistoryCursor((current) => current + 1);
    setSelectedIndices(new Set());
    setSelectionSteps([]);
    setSelectionStepCursor(0);
    selectionUndoRef.current = [];
    selectionRedoRef.current = [];
    setSelectionUndoDepth(0);
    setSelectionRedoDepth(0);
  }, [currentUser.name, historyCursor, selectedIndices.size, selectionStepCursor, selectionSteps]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select, [contenteditable='true']")) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (event.key === "Shift") {
        if (!event.repeat) shiftTapRef.current = { down: true, used: false };
        return;
      }
      if (event.shiftKey) shiftTapRef.current.used = true;
      if (event.key === "CapsLock" && !modifier && !event.altKey) {
        event.preventDefault();
        setUnlabeledOnly((current) => !current);
        return;
      }
      if (!modifier && !event.altKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        const amount = 9 * controls.panSensitivity;
        setPan((current) => ({
          x: current.x + (event.key === "ArrowLeft" ? -amount : event.key === "ArrowRight" ? amount : 0),
          y: current.y + (event.key === "ArrowUp" ? -amount : event.key === "ArrowDown" ? amount : 0),
        }));
        return;
      }
      if (modifier && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (!event.shiftKey && filePaneActiveRef.current && undoFileOperation()) return;
        if (event.shiftKey) performRedo();
        else performUndo();
      }
      if (modifier && event.key.toLowerCase() === "y") {
        event.preventDefault();
        performRedo();
      }
      const toolKey = /^(?:Digit|Numpad)([0-9])$/.exec(event.code)?.[1];
      if (toolKey && !modifier && !event.altKey) {
        const shortcutIndex = toolKey === "0" ? 9 : Number(toolKey) - 1;
        const preset = toolPresets.filter((candidate) => !candidate.hidden)[shortcutIndex];
        if (preset && (preset.base === "inspect" || canAnnotateCurrentFile)) {
          event.preventDefault();
          selectToolPreset(preset);
          return;
        }
      }
      const label = labels.find((candidate) => candidate.shortcut.toLowerCase() === event.key.toLowerCase());
      if (label && !modifier) chooseLabel(label);
      if (event.key === "Escape") {
        if (showControls) { setShowControls(false); return; }
        if (showProjectManager) { setShowProjectManager(false); return; }
        if (interactionRef.current.mode) cancelSelection();
        else discardSelection();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Shift" || !shiftTapRef.current.down) return;
      if (!shiftTapRef.current.used) setHighlightUnlabeled((current) => !current);
      shiftTapRef.current = { down: false, used: false };
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [cancelSelection, canAnnotateCurrentFile, chooseLabel, controls.panSensitivity, discardSelection, labels, performRedo, performUndo, selectToolPreset, showControls, showProjectManager, toolPresets, undoFileOperation]);

  useEffect(() => {
    if (!fileName) return;
    if (skipNextCloudLoadRef.current) {
      skipNextCloudLoadRef.current = false;
      return;
    }
    let cancelled = false;
    const loadCloudState = async () => {
      try {
        const response = await fetch(`/api/annotations?fileId=${encodeURIComponent(fileName)}`);
        if (!response.ok) return;
        const data = (await response.json()) as {
          currentVersion?: number;
          annotations?: Array<{ id: string; labelId: string; selectionJson: string; authorEmail: string; fileVersion: number; createdAt: string }>;
          events?: Array<{ summary: string; metadataJson: string }>;
        };
        if (cancelled) return;
        const eventByAnnotation = new Map<string, string>();
        data.events?.forEach((event) => {
          try {
            const metadata = JSON.parse(event.metadataJson) as { annotationId?: string };
            if (metadata.annotationId) eventByAnnotation.set(metadata.annotationId, event.summary);
          } catch { /* Ignore malformed historical metadata. */ }
        });
        setSharedHistorySessions(buildSharedHistorySessions(data.annotations ?? [], eventByAnnotation));
        let restored = new Map<number, string>();
        const versions: CloudVersion[] = [
          { version: 1, actor: "System", timestamp: "Initial import", summary: "Original point cloud", assignments: new Map() },
        ];
        [...(data.annotations ?? [])].sort((first, second) => first.fileVersion - second.fileVersion).forEach((annotation) => {
          if (annotation.labelId === "__snapshot__") {
            restored = new Map(JSON.parse(annotation.selectionJson) as Array<[number, string]>);
          } else {
            const indices = JSON.parse(annotation.selectionJson) as number[];
            indices.forEach((index) => {
              if (annotation.labelId === "none") restored.delete(index);
              else restored.set(index, annotation.labelId);
            });
          }
          versions.push({
            version: annotation.fileVersion,
            actor: annotation.authorEmail,
            timestamp: new Date(annotation.createdAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" }),
            summary: eventByAnnotation.get(annotation.id) ?? `Updated ${annotation.labelId === "__snapshot__" ? "file version" : annotation.labelId}`,
            assignments: new Map(restored),
          });
        });
        fileVersionRef.current = data.currentVersion ?? versions.at(-1)?.version ?? 1;
        historyBaseRef.current = new Map(restored);
        setAssignments(restored);
        setCloudVersions(versions);
        setHistory([]);
        setHistoryCursor(0);
        setSaveState("saved");
        workspaceCacheRef.current.set(fileName, {
          assignments: new Map(restored),
          historyBase: new Map(restored),
          history: [],
          historyCursor: 0,
          cloudVersions: versions.map((version) => ({ ...version, assignments: new Map(version.assignments) })),
          fileVersion: fileVersionRef.current,
          saveState: "saved",
        });
      } catch {
        historyBaseRef.current = new Map();
      }
    };
    loadCloudState();
    return () => { cancelled = true; };
  }, [cloudReloadToken, fileName]);

  useEffect(() => {
    let cancelled = false;
    const presenceFileId = fileName || "__workspace__";
    const toCollaborators = (people: Array<{ displayName: string; color: string; activity: string }>) => people.slice(0, 8).map((person) => ({
      initials: person.displayName.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase(),
      name: person.displayName,
      color: person.color,
      status: person.activity,
    }));
    const syncPresence = async () => {
      try {
        await fetch("/api/presence", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fileId: presenceFileId, activity: fileName ? tool === "brush" ? `Labeling ${selectedLabel.name}` : tool === "eraser" ? "Erasing labels" : `Using ${activeTool.name}` : "Browsing project" }),
        });
        const [response, pageResponse] = await Promise.all([
          fetch(`/api/presence?fileId=${encodeURIComponent(presenceFileId)}`),
          fetch("/api/presence?scope=page"),
        ]);
        if (!response.ok || !pageResponse.ok) return;
        const [data, pageData] = await Promise.all([
          response.json() as Promise<{ collaborators?: Array<{ displayName: string; color: string; activity: string }> }>,
          pageResponse.json() as Promise<{ collaborators?: Array<{ displayName: string; color: string; activity: string }> }>,
        ]);
        if (!cancelled) {
          setCollaborators(toCollaborators(data.collaborators ?? []));
          setActiveUsers(toCollaborators(pageData.collaborators ?? []));
        }
        if (!fileName) return;
        const historyResponse = await fetch(`/api/annotations?fileId=${encodeURIComponent(fileName)}`);
        if (historyResponse.ok && !cancelled) {
          const historyData = (await historyResponse.json()) as {
            annotations?: Array<{ id: string; labelId: string; selectionJson: string; authorEmail: string; fileVersion: number; createdAt: string }>;
            events?: Array<{ summary: string; metadataJson: string }>;
          };
          const summaries = new Map<string, string>();
          historyData.events?.forEach((event) => {
            try {
              const metadata = JSON.parse(event.metadataJson) as { annotationId?: string };
              if (metadata.annotationId) summaries.set(metadata.annotationId, event.summary);
            } catch { /* Ignore malformed audit metadata. */ }
          });
          setSharedHistorySessions(buildSharedHistorySessions(historyData.annotations ?? [], summaries));
        }
      } catch { /* Presence is optional during local preview. */ }
    };
    syncPresence();
    const timer = window.setInterval(syncPresence, 15_000);
    const leavePage = () => { void fetch(`/api/presence?fileId=${encodeURIComponent(presenceFileId)}`, { method: "DELETE", keepalive: true }).catch(() => undefined); };
    window.addEventListener("pagehide", leavePage);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("pagehide", leavePage);
    };
  }, [activeTool.name, fileName, selectedLabel.name, tool]);

  const cacheCurrentWorkspace = useCallback((assignmentOverride?: Map<number, string>) => {
    workspaceCacheRef.current.set(fileName, {
      assignments: new Map(assignmentOverride ?? assignments),
      historyBase: new Map(historyBaseRef.current),
      history: history.map((entry) => ({ ...entry, changes: entry.changes.map((change) => ({ ...change })) })),
      historyCursor,
      cloudVersions: cloudVersions.map((version) => ({ ...version, assignments: new Map(version.assignments) })),
      fileVersion: fileVersionRef.current,
      saveState,
    });
  }, [assignments, cloudVersions, fileName, history, historyCursor, saveState]);

  const openFile = (file: FileEntry, parsedPoints?: Point3D[]) => {
    if (file.id === fileName && !parsedPoints) return;
    const outgoingAssignments = beforeHistoryPreviewRef.current ?? assignments;
    const outgoingPointCount = currentFile?.pointCount ?? points.length;
    const outgoingPercent = Math.round(([...outgoingAssignments.values()].filter((labelId) => labelId !== "none").length / Math.max(1, outgoingPointCount)) * 100);
    setFileTree((current) => updateTreeNode(current, fileName, (node) => node.kind === "file" ? {
      ...node,
      labeledPercent: outgoingPercent,
      workflowStatus: outgoingPercent > 0 && node.workflowStatus === "unlabeled" ? "in_progress" : node.workflowStatus,
    } : node));
    cacheCurrentWorkspace(outgoingAssignments);
    const cached = workspaceCacheRef.current.get(file.id);
    const nextPoints = parsedPoints
      ?? uploadedPointsRef.current.get(file.id)
      ?? createDemoPlant(file.seed, file.variant);
    currentFileRef.current = file.id;
    setFileName(file.id);
    setStatus(WORKFLOW_META[file.workflowStatus].label);
    setSelectedNodes(new Set([`file:${file.id}`]));
    selectionAnchorRef.current = `file:${file.id}`;
    setPoints(nextPoints);
    normalIndexRef.current = null;
    setSelectedPoint(null);
    setHistoryPreview(null);
    beforeHistoryPreviewRef.current = null;
    setZoom(lensDistanceFactor(controls.lensDistance) / 4.2);
    setPan({ x: 0, y: 8 });
    setOrbitPivot(null);
    setSelectionPreview(null);
    setSelectedIndices(new Set());
    setPendingIndices(new Set());
    setSelectionSteps([]);
    setSelectionStepCursor(0);
    selectionUndoRef.current = [];
    selectionRedoRef.current = [];
    setSelectionUndoDepth(0);
    setSelectionRedoDepth(0);
    if (cached) {
      skipNextCloudLoadRef.current = true;
      setAssignments(new Map(cached.assignments));
      historyBaseRef.current = new Map(cached.historyBase);
      setHistory(cached.history);
      setHistoryCursor(cached.historyCursor);
      setCloudVersions(cached.cloudVersions.map((version) => ({ ...version, assignments: new Map(version.assignments) })));
      fileVersionRef.current = cached.fileVersion;
      setSaveState(cached.saveState);
      return;
    }
    if (file.source === "upload" && !file.cloudBacked) skipNextCloudLoadRef.current = true;
    setAssignments(new Map());
    historyBaseRef.current = new Map();
    setHistory([]);
    setHistoryCursor(0);
    setCloudVersions([{ version: 1, actor: file.source === "upload" ? currentUser.name : "System", timestamp: file.source === "upload" ? "Just now" : "Initial import", summary: file.source === "upload" ? "Uploaded point cloud" : "Original point cloud", assignments: new Map() }]);
    fileVersionRef.current = 1;
    setSaveState(file.source === "upload" && !file.cloudBacked ? "local" : "saved");
  };

  const switchFile = async (nextFileId: string) => {
    const file = walkFiles(fileTree).find((candidate) => candidate.id === nextFileId);
    if (!file) return;
    setShowProjectManager(false);
    if (file.source === "upload" && !uploadedPointsRef.current.has(file.id)) {
      setLoadError(null);
      try {
        const response = await fetch(`/api/files/content?fileId=${encodeURIComponent(file.id)}`);
        if (!response.ok) throw new Error("Stored point-cloud bytes could not be loaded.");
        const storedFile = new File([await response.arrayBuffer()], file.name, { type: "application/octet-stream" });
        const parsed = parsePcd(await storedFile.arrayBuffer());
        uploadedFilesRef.current.set(file.id, storedFile);
        uploadedPointsRef.current.set(file.id, parsed);
        openFile(file, parsed);
        return;
      } catch (error) {
        setLoadError(error instanceof Error ? error.message : "Stored point-cloud bytes could not be loaded.");
        return;
      }
    }
    openFile(file);
  };

  useEffect(() => {
    let cancelled = false;
    const loadProject = async () => {
      setProjectSyncState("loading");
      try {
        const response = await fetch(`/api/files?datasetId=${encodeURIComponent(activeDatasetId)}`);
        if (!response.ok) throw new Error("Project files are unavailable");
        const data = (await response.json()) as { folders?: PersistedFolder[]; files?: PersistedFile[] };
        if (cancelled) return;
        const project = buildPersistedProject(data.folders ?? [], data.files ?? []);
        fileTreeRef.current = project.tree;
        trashRef.current = project.trash;
        setFileTree(project.tree);
        setTrash(project.trash);
        setOpenFolders(new Set((data.folders ?? []).filter((folder) => !folder.deletedAt).map((folder) => folder.id)));
        const target = walkFiles(project.tree).find((file) => file.id === currentFileRef.current) ?? walkFiles(project.tree)[0];
        if (!target) {
          currentFileRef.current = "";
          setFileName("");
          setPoints([]);
          setAssignments(new Map());
          setHistory([]);
          setHistoryCursor(0);
          setSelectedNodes(new Set());
        } else if (target.id !== currentFileRef.current) {
          currentFileRef.current = target.id;
          setFileName(target.id);
          setStatus(WORKFLOW_META[target.workflowStatus].label);
          setSelectedNodes(new Set([`file:${target.id}`]));
          selectionAnchorRef.current = `file:${target.id}`;
          fileVersionRef.current = target.version ?? 1;
          setPoints(target.source === "demo" ? createDemoPlant(target.seed, target.variant) : []);
          setAssignments(new Map());
          historyBaseRef.current = new Map();
          setHistory([]);
          setHistoryCursor(0);
          setCloudVersions([{ version: 1, actor: "System", timestamp: "Initial import", summary: "Original point cloud", assignments: new Map() }]);
          if (target.source === "upload") {
            const contentResponse = await fetch(`/api/files/content?fileId=${encodeURIComponent(target.id)}`);
            if (!contentResponse.ok) throw new Error("Stored point-cloud bytes could not be loaded");
            const storedFile = new File([await contentResponse.arrayBuffer()], target.name, { type: "application/octet-stream" });
            const parsed = parsePcd(await storedFile.arrayBuffer());
            uploadedFilesRef.current.set(target.id, storedFile);
            uploadedPointsRef.current.set(target.id, parsed);
            setPoints(parsed);
          }
        } else {
          fileVersionRef.current = target.version ?? fileVersionRef.current;
          setStatus(WORKFLOW_META[target.workflowStatus].label);
          setSelectedNodes(new Set([`file:${target.id}`]));
        }
        setCloudReloadToken((current) => current + 1);
        setProjectSyncState("ready");
      } catch {
        if (!cancelled) setProjectSyncState("local");
      }
    };
    void loadProject();
    return () => { cancelled = true; };
    // The dataset switch is the only trigger; editor state changes must not reload the project tree.
  }, [activeDatasetId]);

  const selectTreeNode = (nodeKey: string, event: ReactMouseEvent) => {
    if (event.shiftKey) {
      shiftTapRef.current.used = true;
      const anchorIndex = treeNodeKeys.indexOf(selectionAnchorRef.current);
      const targetIndex = treeNodeKeys.indexOf(nodeKey);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const range = treeNodeKeys.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1);
        setSelectedNodes((current) => new Set(event.ctrlKey || event.metaKey ? [...current, ...range] : range));
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      setSelectedNodes((current) => {
        const next = new Set(current);
        if (next.has(nodeKey)) next.delete(nodeKey); else next.add(nodeKey);
        return next;
      });
    } else {
      setSelectedNodes(new Set([nodeKey]));
    }
    selectionAnchorRef.current = nodeKey;
  };

  const loadFile = async (file: File, parentFolderId: string | null = null, openAfterLoad = true, folderPath = "") => {
    setLoadError(null);
    try {
      if (file.name.startsWith("._") || /(?:^|\/)__MACOSX(?:\/|$)/i.test(file.webkitRelativePath || folderPath)) {
        throw new Error("This is macOS metadata, not a PCD. Upload the matching point-cloud file without the ._ prefix");
      }
      const buffer = await file.arrayBuffer();
      const parsed = parsePcd(buffer);
      const pointCount = inspectPcdHeader(buffer).declaredPoints || parsed.length;
      const form = new FormData();
      form.set("file", file);
      form.set("datasetId", activeDatasetId);
      if (parentFolderId) form.set("folderId", parentFolderId);
      form.set("folderPath", folderPath);
      form.set("pointCount", String(pointCount));
      const response = await fetch("/api/uploads", { method: "POST", body: form });
      if (!response.ok) {
        const failure = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(failure.error || "Cloud upload failed");
      }
      const result = (await response.json()) as { fileId?: string };
      if (!result.fileId) throw new Error("Cloud storage did not return a file identifier.");
      const now = new Date().toISOString();
      const entry: FileEntry = { kind: "file", id: result.fileId, name: file.name, source: "upload", cloudBacked: true, workflowStatus: "unlabeled", labeledPercent: 0, pointCount, sizeBytes: file.size, version: 1, createdAt: now, updatedAt: now, updatedBy: currentUser.userId };
      uploadedFilesRef.current.set(entry.id, file);
      uploadedPointsRef.current.set(entry.id, parsed);
      setFileTree((current) => insertTreeNode(current, parentFolderId, entry));
      if (parentFolderId) setOpenFolders((current) => new Set([...current, parentFolderId]));
      if (openAfterLoad) openFile(entry, parsed);
      return { entry, parsed };
    } catch (error) {
      setLoadError(`${error instanceof Error ? error.message : "The file could not be uploaded."} The file was not added; try again after the workspace connection is restored.`);
      return null;
    }
  };

  const onFileInput = async (event: ChangeEvent<HTMLInputElement>) => {
    const candidates = [...(event.target.files ?? [])];
    const file = candidates.find((candidate) => candidate.name.toLowerCase().endsWith(".pcd") && !candidate.name.startsWith("._"));
    if (file) await loadFile(file);
    else setLoadError(candidates.some((candidate) => candidate.name.startsWith("._")) ? "The selected ._ file is macOS metadata. Choose the matching .pcd file without the ._ prefix." : "Choose a .pcd file.");
    event.target.value = "";
  };

  const onFolderInput = async (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = [...(event.target.files ?? [])];
    const metadataFiles = selectedFiles.filter((candidate) => candidate.name.startsWith("._") || /(?:^|\/)__MACOSX(?:\/|$)/i.test(candidate.webkitRelativePath));
    const files = selectedFiles.filter((candidate) => candidate.name.toLowerCase().endsWith(".pcd") && !candidate.name.startsWith("._") && !/(?:^|\/)__MACOSX(?:\/|$)/i.test(candidate.webkitRelativePath));
    const annotationByStem = new Map<string, unknown>();
    let datasetAnnotations: unknown = null;
    for (const annotationFile of selectedFiles.filter((candidate) => candidate.name.toLowerCase().endsWith(".json"))) {
      try {
        const parsed = JSON.parse(await annotationFile.text());
        if (isSegmentsDatasetExport(parsed)) datasetAnnotations = parsed;
        annotationByStem.set(annotationFile.name.toLowerCase().replace(/\.annotations\.json$|\.json$/i, ""), parsed);
      } catch { /* Ignore unrelated or malformed JSON while importing a folder. */ }
    }
    if (!files.length) {
      setLoadError(metadataFiles.length ? "The folder only contains macOS ._ metadata files. Choose the Point clouds folder outside __MACOSX." : "The selected folder does not contain supported .pcd files.");
      event.target.value = "";
      return;
    }
    const relative = files[0].webkitRelativePath || files[0].name;
    const requestedRoot = relative.split("/")[0] || "Imported folder";
    const rootNames = new Set(fileTree.filter((node): node is FolderEntry => node.kind === "folder").map((node) => node.name.toLowerCase()));
    let rootName = requestedRoot;
    let suffix = 1;
    while (rootNames.has(rootName.toLowerCase())) rootName = `${requestedRoot} (${suffix++})`;
    const rootFolder: FolderEntry = { kind: "folder", id: `folder-${crypto.randomUUID()}`, name: rootName, color: FOLDER_COLORS[fileTree.length % FOLDER_COLORS.length], children: [] };
    const folderByPath = new Map<string, FolderEntry>([[requestedRoot, rootFolder]]);
    files.forEach((file) => {
      const parts = (file.webkitRelativePath || `${requestedRoot}/${file.name}`).split("/").slice(0, -1);
      let parent = rootFolder;
      for (let index = 1; index < parts.length; index += 1) {
        const path = parts.slice(0, index + 1).join("/");
        let folder = folderByPath.get(path);
        if (!folder) {
          folder = { kind: "folder", id: `folder-${crypto.randomUUID()}`, name: parts[index], color: rootFolder.color, children: [] };
          parent.children.push(folder);
          folderByPath.set(path, folder);
        }
        parent = folder;
      }
    });
    setFileTree((current) => [...current, rootFolder]);
    setOpenFolders((current) => new Set([...current, ...[...folderByPath.values()].map((folder) => folder.id)]));
    for (const [path, folder] of [...folderByPath.entries()].sort((first, second) => first[0].split("/").length - second[0].split("/").length)) {
      const parentPath = path.split("/").slice(0, -1).join("/");
      const parentFolder = parentPath ? folderByPath.get(parentPath) : undefined;
      await persistProjectMutation("/api/folders", "POST", {
        id: folder.id,
        datasetId: activeDatasetId,
        parentId: parentFolder?.id ?? null,
        name: folder.name,
        color: folder.color,
        sortOrder: folderByPath.size * 10,
      });
    }
    let firstLoaded: Awaited<ReturnType<typeof loadFile>> = null;
    for (const file of files) {
      const parts = (file.webkitRelativePath || `${requestedRoot}/${file.name}`).split("/");
      const directory = parts.slice(0, -1).join("/");
      const parent = folderByPath.get(directory) ?? rootFolder;
      const loaded = await loadFile(file, parent.id, false, directory);
      const annotation = annotationByStem.get(file.name.toLowerCase().replace(/\.pcd$/i, "")) ?? datasetAnnotations;
      if (loaded && annotation) await applyImportedAnnotation(loaded.entry, loaded.parsed, annotation);
      if (!firstLoaded && loaded) firstLoaded = loaded;
    }
    if (firstLoaded) openFile(firstLoaded.entry, firstLoaded.parsed);
    event.target.value = "";
  };

  const addFolder = () => {
    const selectedFolderKey = [...selectedNodes].find((key) => key.startsWith("folder:"));
    const parentId = selectedFolderKey?.slice(7) ?? null;
    const parent = parentId ? findTreeNode(fileTree, parentId) : undefined;
    const siblings = parent?.kind === "folder" ? parent.children : fileTree;
    const existingNames = new Set(siblings.filter((node) => node.kind === "folder").map((folder) => folder.name.toLowerCase()));
    let name = "new folder";
    let suffix = 1;
    while (existingNames.has(name.toLowerCase())) {
      name = `new folder (${suffix})`;
      suffix += 1;
    }
    const folder: FolderEntry = { kind: "folder", id: `folder-${crypto.randomUUID()}`, name, color: parent?.kind === "folder" ? parent.color : FOLDER_COLORS[fileTree.length % FOLDER_COLORS.length], children: [] };
    recordFileOperation();
    setFileTree((current) => insertTreeNode(current, parentId, folder));
    if (parentId) setOpenFolders((current) => new Set([...current, parentId]));
    setOpenFolders((current) => new Set([...current, folder.id]));
    setSelectedNodes(new Set([`folder:${folder.id}`]));
    selectionAnchorRef.current = `folder:${folder.id}`;
    setRenamingNode(`folder:${folder.id}`);
    setRenameValue(name);
    void persistProjectMutation("/api/folders", "POST", { id: folder.id, datasetId: activeDatasetId, parentId, name: folder.name, color: folder.color, sortOrder: folder.sortOrder ?? fileTree.length * 10 });
  };

  const startRenaming = (nodeKey: string, name: string) => {
    setRenamingNode(nodeKey);
    setRenameValue(name);
  };

  const finishRenaming = (cancel = false) => {
    const nodeKey = renamingNode;
    if (!nodeKey) return;
    const nextName = renameValue.trim();
    if (!cancel && nextName) {
      const [kind, id] = nodeKey.split(":", 2);
      recordFileOperation();
      setFileTree((current) => updateTreeNode(current, id, (node) => node.kind === kind ? { ...node, name: nextName } : node));
      void persistProjectMutation(kind === "folder" ? "/api/folders" : "/api/files", "PATCH", kind === "folder" ? { folderIds: [id], name: nextName } : { fileIds: [id], name: nextName });
    }
    setRenamingNode(null);
    setRenameValue("");
  };

  const moveFileToFolder = (targetFolderId: string) => {
    const dragged = draggedFileRef.current;
    if (!dragged || dragged.folderId === targetFolderId) return;
    const selectedFileIds = [...selectedNodes].filter((key) => key.startsWith("file:")).map((key) => key.slice(5));
    const sourceIds = selectedFileIds.includes(dragged.fileId) ? selectedFileIds : [dragged.fileId];
    recordFileOperation();
    setFileTree((current) => {
      let next = current;
      const moved: TreeNode[] = [];
      sourceIds.forEach((sourceId) => {
        const result = removeTreeNode(next, sourceId);
        next = result.nodes;
        if (result.removed) moved.push(result.removed);
      });
      return moved.reduce((tree, node) => insertTreeNode(tree, targetFolderId, node), next);
    });
    void persistProjectMutation("/api/files", "PATCH", { fileIds: sourceIds, folderId: targetFolderId });
  };

  const moveFileBefore = (targetFolderId: string | null, targetFileId: string) => {
    const dragged = draggedFileRef.current;
    if (!dragged || dragged.fileId === targetFileId) return;
    recordFileOperation();
    setFileTree((current) => {
      const result = removeTreeNode(current, dragged.fileId);
      return result.removed ? insertTreeNode(result.nodes, targetFolderId, result.removed, targetFileId) : current;
    });
    const target = findTreeNode(fileTree, targetFileId);
    void persistProjectMutation("/api/files", "PATCH", { fileIds: [dragged.fileId], folderId: targetFolderId, sortOrder: Math.max(0, (target?.sortOrder ?? 10) - 1) });
  };

  const moveFolderToFolder = (targetFolderId: string) => {
    const sourceId = draggedFolderIdRef.current;
    if (!sourceId || sourceId === targetFolderId) return;
    const source = findTreeNode(fileTree, sourceId);
    if (!source || source.kind !== "folder" || containsNode(source, targetFolderId)) return;
    recordFileOperation();
    setFileTree((current) => {
      const result = removeTreeNode(current, sourceId);
      return result.removed ? insertTreeNode(result.nodes, targetFolderId, result.removed) : current;
    });
    void persistProjectMutation("/api/folders", "PATCH", { folderIds: [sourceId], parentId: targetFolderId });
    setOpenFolders((current) => new Set([...current, targetFolderId]));
  };

  const moveDraggedToRoot = () => {
    const sourceId = draggedFileRef.current?.fileId ?? draggedFolderIdRef.current;
    if (!sourceId) return;
    if (findParentId(fileTree, sourceId) === null) return;
    recordFileOperation();
    setFileTree((current) => {
      const result = removeTreeNode(current, sourceId);
      return result.removed ? insertTreeNode(result.nodes, null, result.removed) : current;
    });
    void persistProjectMutation(draggedFileRef.current ? "/api/files" : "/api/folders", "PATCH", draggedFileRef.current ? { fileIds: [sourceId], folderId: null } : { folderIds: [sourceId], parentId: null });
  };

  const moveDraggedToTrash = () => {
    const sourceId = draggedFileRef.current?.fileId ?? draggedFolderIdRef.current;
    if (!sourceId) return;
    const sourceKey = `${draggedFileRef.current ? "file" : "folder"}:${sourceId}`;
    if (!selectedNodes.has(sourceKey)) setSelectedNodes(new Set([sourceKey]));
    window.setTimeout(() => {
      const keys = selectedNodes.has(sourceKey) ? selectedNodes : new Set([sourceKey]);
      recordFileOperation();
      const ids = [...keys].map((key) => key.slice(key.indexOf(":") + 1));
      const fileIds = [...keys].filter((key) => key.startsWith("file:")).map((key) => key.slice(5));
      const folderIds = [...keys].filter((key) => key.startsWith("folder:")).map((key) => key.slice(7));
      setFileTree((current) => {
        let next = current;
        const removed: TrashEntry[] = [];
        ids.forEach((id) => {
          const parentId = findParentId(next, id);
          if (parentId === undefined) return;
          const result = removeTreeNode(next, id);
          if (result.removed) removed.push({ node: result.removed, parentId });
          next = result.nodes;
        });
        if (removed.length) setTrash((items) => [...items, ...removed]);
        return next;
      });
      setSelectedNodes(new Set());
      setShowTrash(true);
      if (fileIds.length) void persistProjectMutation("/api/files", "PATCH", { fileIds, deleted: true });
      if (folderIds.length) void persistProjectMutation("/api/folders", "PATCH", { folderIds, deleted: true });
    }, 0);
  };

  const restoreDraggedTrashItem = (targetFolderId: string | null = null) => {
    const index = draggedTrashIndexRef.current;
    if (index === null) return;
    const item = trash[index];
    if (!item) return;
    recordFileOperation();
    setFileTree((current) => insertTreeNode(current, targetFolderId, item.node));
    setTrash((current) => current.filter((_, itemIndex) => itemIndex !== index));
    draggedTrashIndexRef.current = null;
    void persistProjectMutation(item.node.kind === "file" ? "/api/files" : "/api/folders", "PATCH", item.node.kind === "file" ? { fileIds: [item.node.id], folderId: targetFolderId, deleted: false } : { folderIds: [item.node.id], parentId: targetFolderId, deleted: false });
  };

  async function applyImportedAnnotation(file: FileEntry, parsedPoints: Point3D[], rawAnnotation: unknown) {
    const pointCount = file.pointCount ?? parsedPoints.length;
    const imported = parsePointCloudAnnotation(rawAnnotation, pointCount, labels, file.name);
    const missingClasses = imported.classes.filter((item) => !labels.some((label) => label.id === item.id));
    if (missingClasses.length) {
      const labelsResponse = await fetch("/api/labels", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ datasetId: activeDatasetId, labels: missingClasses.map((item) => ({ ...item, shortcut: "" })) }),
      });
      if (!labelsResponse.ok) {
        const failure = await labelsResponse.json().catch(() => ({})) as { error?: string };
        throw new Error(failure.error || `The import contains ${missingClasses.length} classes that could not be added to this dataset.`);
      }
      const importedLabels = (await labelsResponse.json()) as { labels?: Label[] };
      if (importedLabels.labels?.length) setLabels(importedLabels.labels);
    }
    let expectedVersion = file.version ?? 1;
    const annotationResponse = await fetch("/api/annotations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileId: file.id, snapshot: [...imported.assignments.entries()], summary: "Imported Segments.ai point-cloud annotations", expectedVersion }),
    });
    if (!annotationResponse.ok) {
      const failure = await annotationResponse.json().catch(() => ({})) as { error?: string };
      throw new Error(failure.error || "Annotation import failed");
    }
    expectedVersion = ((await annotationResponse.json()) as { version: number }).version;
    const importedPlants = imported.plants.length ? imported.plants : [createWholeScanPlant(filePoints)];
    if (importedPlants.length) {
      const plantsResponse = await fetch("/api/plants", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileId: file.id, expectedVersion, plants: importedPlants }),
      });
      if (!plantsResponse.ok) throw new Error("Plant hierarchy import failed");
      expectedVersion = ((await plantsResponse.json()) as { version: number }).version;
    }
    setFileTree((current) => updateTreeNode(current, file.id, (node) => node.kind === "file" ? { ...node, version: expectedVersion, labeledPercent: Math.round(imported.assignments.size / Math.max(1, pointCount) * 100) } : node));
    if (file.id === fileName) {
      setAssignments(imported.assignments);
      historyBaseRef.current = new Map(imported.assignments);
      setPlants(importedPlants);
      setSelectedPlantId(importedPlants[0]?.id ?? null);
      setSelectedPlantIds(new Set(importedPlants[0] ? [importedPlants[0].id] : []));
      setSelectedPlantPartId(null);
      fileVersionRef.current = expectedVersion;
      setCloudReloadToken((current) => current + 1);
    }
  }

  const onAnnotationInput = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !currentFile) return;
    try {
      await applyImportedAnnotation(currentFile, points, JSON.parse(await file.text()));
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Annotation import failed");
    }
  };

  const importDroppedFiles = async (files: File[]) => {
    const metadataFiles = files.filter((file) => file.name.startsWith("._") || /(?:^|\/)__MACOSX(?:\/|$)/i.test(file.webkitRelativePath));
    const pcdFiles = files.filter((file) => file.name.toLowerCase().endsWith(".pcd") && !file.name.startsWith("._") && !/(?:^|\/)__MACOSX(?:\/|$)/i.test(file.webkitRelativePath));
    const jsonByStem = new Map<string, unknown>();
    let datasetAnnotations: unknown = null;
    for (const file of files.filter((candidate) => candidate.name.toLowerCase().endsWith(".json"))) {
      try {
        const parsed = JSON.parse(await file.text());
        if (isSegmentsDatasetExport(parsed)) datasetAnnotations = parsed;
        const stem = file.name.toLowerCase().replace(/\.annotations\.json$|\.json$/i, "");
        jsonByStem.set(stem, parsed);
      } catch {
        setLoadError(`Could not read annotation JSON from ${file.name}.`);
      }
    }
    if (!pcdFiles.length) {
      setLoadError(metadataFiles.length ? "Only macOS ._ metadata files were dropped. Drop the real .pcd files from the folder outside __MACOSX." : "Drop one or more .pcd files, optionally with matching annotation JSON files.");
      return;
    }
    let firstLoaded: Awaited<ReturnType<typeof loadFile>> = null;
    for (const file of pcdFiles) {
      const loaded = await loadFile(file, null, false);
      const annotation = jsonByStem.get(file.name.toLowerCase().replace(/\.pcd$/i, "")) ?? datasetAnnotations;
      if (loaded && annotation) await applyImportedAnnotation(loaded.entry, loaded.parsed, annotation);
      if (!firstLoaded && loaded) firstLoaded = loaded;
    }
    if (firstLoaded) openFile(firstLoaded.entry, firstLoaded.parsed);
  };

  const fileBytes = async (file: FileEntry) => {
    const upload = uploadedFilesRef.current.get(file.id);
    if (upload) return new Uint8Array(await upload.arrayBuffer());
    if (file.source === "upload" && file.cloudBacked) {
      const response = await fetch(`/api/files/content?fileId=${encodeURIComponent(file.id)}&download=1`);
      if (!response.ok) throw new Error(`Could not download ${file.name}`);
      return new Uint8Array(await response.arrayBuffer());
    }
    return new TextEncoder().encode(serializePcd(createDemoPlant(file.seed, file.variant)));
  };

  const assignmentsForFile = async (file: FileEntry) => {
    if (file.id === fileName) return new Map(assignments);
    const cached = workspaceCacheRef.current.get(file.id);
    if (cached) return new Map(cached.assignments);
    const response = await fetch(`/api/annotations?fileId=${encodeURIComponent(file.id)}`, { cache: "no-store" });
    if (!response.ok) return new Map<number, string>();
    const data = await response.json() as { annotations?: Array<{ labelId: string; selectionJson: string; fileVersion: number }> };
    let restored = new Map<number, string>();
    [...(data.annotations ?? [])].sort((first, second) => first.fileVersion - second.fileVersion).forEach((annotation) => {
      if (annotation.labelId === "__snapshot__") restored = new Map(JSON.parse(annotation.selectionJson) as Array<[number, string]>);
      else (JSON.parse(annotation.selectionJson) as number[]).forEach((index) => annotation.labelId === "none" ? restored.delete(index) : restored.set(index, annotation.labelId));
    });
    return restored;
  };

  const plantsForFile = async (file: FileEntry) => {
    if (file.id === fileName) return plants;
    const response = await fetch(`/api/plants?fileId=${encodeURIComponent(file.id)}`, { cache: "no-store" });
    if (!response.ok) return [] as CanopyPlant[];
    return ((await response.json()) as { plants?: CanopyPlant[] }).plants ?? [];
  };

  const packageFiles = async (file: FileEntry, prefix = "") => {
    const fileAssignments = await assignmentsForFile(file);
    const filePlants = await plantsForFile(file);
    const count = file.pointCount ?? (file.id === fileName ? points.length : file.source === "demo" ? createDemoPlant(file.seed, file.variant).length : 0);
    const annotation = buildPointCloudAnnotation(file.name, count, labels, fileAssignments, filePlants);
    const base = file.name.replace(/\.pcd$/i, "");
    return [
      { name: `${prefix}${file.name}`, content: await fileBytes(file) },
      { name: `${prefix}${base}.annotations.json`, content: new TextEncoder().encode(JSON.stringify(annotation, null, 2)) },
    ];
  };

  const downloadFile = async (file: FileEntry) => {
    const base = file.name.replace(/\.pcd$/i, "");
    triggerDownload(createZip(await packageFiles(file)), `${base}.zip`);
  };

  const collectPackageFiles = async (nodes: TreeNode[], prefix = ""): Promise<Array<{ name: string; content: Uint8Array }>> => {
    const files: Array<{ name: string; content: Uint8Array }> = [];
    for (const node of nodes) {
      if (node.kind === "file") files.push(...await packageFiles(node, prefix));
      else files.push(...await collectPackageFiles(node.children, `${prefix}${node.name}/`));
    }
    return files;
  };

  const downloadFolder = async (folder: FolderEntry) => {
    triggerDownload(createZip(await collectPackageFiles(folder.children, `${folder.name}/`)), `${folder.name}.zip`);
  };

  const downloadDataset = async () => {
    const safeName = activeDataset.name.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "") || "canopy-dataset";
    const samples = [];
    for (const file of walkFiles(fileTree)) {
      const fileAssignments = await assignmentsForFile(file);
      const filePlants = await plantsForFile(file);
      const count = file.pointCount ?? (file.id === fileName ? points.length : file.source === "demo" ? createDemoPlant(file.seed, file.variant).length : 0);
      samples.push({ name: file.name, annotation: buildPointCloudAnnotation(file.name, count, labels, fileAssignments, filePlants) });
    }
    const packaged = await collectPackageFiles(fileTree);
    packaged.push({ name: "segments-ai.annotations.json", content: new TextEncoder().encode(JSON.stringify(buildSegmentsDatasetExport(activeDataset.name, labels, samples), null, 2)) });
    triggerDownload(createZip(packaged), `${safeName}.zip`);
  };

  const trashSelected = () => {
    if (!selectedNodes.size) return;
    recordFileOperation();
    const keys = [...selectedNodes];
    const ids = keys.map((key) => key.slice(key.indexOf(":") + 1));
    const fileIds = keys.filter((key) => key.startsWith("file:")).map((key) => key.slice(5));
    const folderIds = keys.filter((key) => key.startsWith("folder:")).map((key) => key.slice(7));
    setFileTree((current) => {
      let next = current;
      const removed: TrashEntry[] = [];
      ids.forEach((id) => {
        const parentId = findParentId(next, id);
        if (parentId === undefined) return;
        const result = removeTreeNode(next, id);
        if (result.removed) removed.push({ node: result.removed, parentId });
        next = result.nodes;
      });
      if (removed.length) setTrash((items) => [...items, ...removed]);
      const remainingFiles = walkFiles(next);
      if (!remainingFiles.some((file) => file.id === fileName) && remainingFiles[0]) window.setTimeout(() => { void switchFile(remainingFiles[0].id); }, 0);
      return next;
    });
    setSelectedNodes(new Set());
    if (fileIds.length) void persistProjectMutation("/api/files", "PATCH", { fileIds, deleted: true });
    if (folderIds.length) void persistProjectMutation("/api/folders", "PATCH", { folderIds, deleted: true });
  };

  const restoreTrashItem = (index: number) => {
    const item = trash[index];
    if (!item) return;
    recordFileOperation();
    setFileTree((current) => insertTreeNode(current, item.parentId && findTreeNode(current, item.parentId)?.kind === "folder" ? item.parentId : null, item.node));
    setTrash((current) => current.filter((_, itemIndex) => itemIndex !== index));
    const targetParentId = item.parentId && findTreeNode(fileTree, item.parentId)?.kind === "folder" ? item.parentId : null;
    void persistProjectMutation(item.node.kind === "file" ? "/api/files" : "/api/folders", "PATCH", item.node.kind === "file" ? { fileIds: [item.node.id], folderId: targetParentId, deleted: false } : { folderIds: [item.node.id], parentId: targetParentId, deleted: false });
  };

  const emptyTrash = async () => {
    if (!isAdmin || !trash.length || emptyingTrash) return;
    const fileCount = trash.reduce((total, item) => total + walkFiles([item.node]).length, 0);
    const folderCount = trash.reduce((total, item) => total + walkFolders([item.node]).length, 0);
    if (!window.confirm(`Permanently delete ${fileCount} file${fileCount === 1 ? "" : "s"}${folderCount ? ` and ${folderCount} folder${folderCount === 1 ? "" : "s"}` : ""}? This cannot be undone.`)) return;
    setEmptyingTrash(true);
    try {
      const response = await fetch("/api/trash", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ datasetId: activeDatasetId }),
      });
      if (!response.ok) throw new Error("Trash could not be emptied");
      setTrash([]);
      trashRef.current = [];
      fileOperationHistoryRef.current = [];
      setShowTrash(false);
      setProjectSyncState("ready");
    } catch {
      setProjectSyncState("local");
      setLoadError("Trash could not be emptied. No local items were removed.");
    } finally {
      setEmptyingTrash(false);
    }
  };

  const mergeSelectedFiles = async () => {
    const files = [...selectedNodes]
      .filter((key) => key.startsWith("file:"))
      .map((key) => findTreeNode(fileTree, key.slice(5)))
      .filter((node): node is FileEntry => node?.kind === "file");
    if (files.length !== 2) {
      setLoadError("Select exactly two point-cloud files to merge.");
      return;
    }
    const pointSets = files.map((file) => uploadedPointsRef.current.get(file.id) ?? createDemoPlant(file.seed, file.variant));
    const name = `${files[0].name.replace(/\.pcd$/i, "")}_${files[1].name.replace(/\.pcd$/i, "")}_merged.pcd`;
    const merged = new File([serializePcd([...pointSets[0], ...pointSets[1]])], name, { type: "application/octet-stream" });
    await loadFile(merged);
  };

  const previewSharedVersion = (versionNumber: number) => {
    const version = cloudVersions.find((candidate) => candidate.version === versionNumber);
    if (!version) {
      setLoadError("This historical version is not available in the current preview cache.");
      return;
    }
    if (!beforeHistoryPreviewRef.current) beforeHistoryPreviewRef.current = new Map(assignments);
    setAssignments(new Map(version.assignments));
    setHistoryPreview(version);
    setSelectedPoint(null);
  };

  const closeHistoryPreview = () => {
    if (beforeHistoryPreviewRef.current) setAssignments(new Map(beforeHistoryPreviewRef.current));
    beforeHistoryPreviewRef.current = null;
    setHistoryPreview(null);
  };

  const continueFromHistoryPreview = async () => {
    if (!historyPreview) return;
    const previous = beforeHistoryPreviewRef.current ?? new Map<number, string>();
    const restored = new Map(historyPreview.assignments);
    const indices = new Set([...previous.keys(), ...restored.keys()]);
    const changes: HistoryChange[] = [...indices]
      .map((index) => ({ index, previous: previous.get(index), next: restored.get(index) }))
      .filter((change) => change.previous !== change.next);
    if (!changes.length) {
      closeHistoryPreview();
      return;
    }
    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      labelId: "__snapshot__",
      summary: `Continued from version ${historyPreview.version}`,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      changes,
      actor: currentUser.name,
      syncStatus: "pending",
    };
    setAssignments(restored);
    setHistory((current) => [...current.slice(0, historyCursor), entry]);
    setHistoryCursor((current) => current + 1);
    setSaveState("saving");
    const request = (expectedVersion: number) => fetch("/api/annotations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileId: fileName, snapshot: [...restored.entries()], summary: entry.summary, expectedVersion }),
    });
    try {
      const response = await request(fileVersionRef.current);
      if (response.status === 409) {
        const conflict = (await response.json()) as { currentVersion?: number };
        throw new SaveConflictError(conflict.currentVersion ?? fileVersionRef.current);
      }
      if (!response.ok) throw new Error("Historical version restore failed");
      const result = (await response.json()) as { version: number };
      fileVersionRef.current = result.version;
      setHistory((current) => current.map((item) => item.id === entry.id ? { ...item, syncStatus: "saved" } : item));
      setCloudVersions((current) => [...current, { version: result.version, actor: currentUser.name, timestamp: entry.timestamp, summary: entry.summary, assignments: restored }]);
      setSaveState("saved");
    } catch (error) {
      setHistory((current) => current.map((item) => item.id === entry.id ? { ...item, syncStatus: "error" } : item));
      setSaveState("local");
      if (error instanceof SaveConflictError) setSaveConflict({ currentVersion: error.currentVersion, message: "Another collaborator saved this file first. The historical restore remains local." });
    }
    beforeHistoryPreviewRef.current = null;
    setHistoryPreview(null);
  };

  const addToolPreset = () => {
    const name = toolDraft.name.trim();
    if (!name) return;
    const preset = { ...toolDraft, id: `custom-${crypto.randomUUID()}` };
    const next = [...toolPresets, preset];
    setToolPresets(next);
    void persistToolPresets(next);
    selectToolPreset(preset);
    setShowToolBuilder(false);
    setEditingToolId(null);
    setToolDraft((current) => ({ ...current, id: "", name: "New tool" }));
  };

  const editToolPreset = (preset: ToolPreset) => {
    setEditingToolId(preset.id);
    setToolDraft({ ...preset });
  };

  const saveToolPreset = () => {
    if (!editingToolId || !toolDraft.name.trim()) return;
    const updated = { ...toolDraft, id: editingToolId, name: toolDraft.name.trim() };
    const next = toolPresets.map((preset) => preset.id === editingToolId ? updated : preset);
    setToolPresets(next);
    void persistToolPresets(next);
    if (activeToolId === editingToolId) selectToolPreset(updated);
    setShowToolBuilder(false);
    setEditingToolId(null);
  };

  const openNewToolBuilder = () => {
    setEditingToolId(null);
    setToolDraft({ id: "", name: "New tool", base: "brush", radius: 18, depthTolerance: 45, spacing: 5, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: false });
    setShowToolBuilder(true);
  };

  const reorderToolPreset = (targetId: string) => {
    const sourceId = draggedToolIdRef.current;
    if (!sourceId || sourceId === targetId) return;
    setToolPresets((current) => {
      const sourceIndex = current.findIndex((preset) => preset.id === sourceId);
      const targetIndex = current.findIndex((preset) => preset.id === targetId);
      if (sourceIndex < 0 || targetIndex < 0) return current;
      const next = [...current];
      const [moved] = next.splice(sourceIndex, 1);
      next.splice(targetIndex, 0, moved);
      void persistToolPresets(next);
      return next;
    });
  };

  const toggleToolVisibility = (presetId: string) => {
    const target = toolPresets.find((preset) => preset.id === presetId);
    if (!target) return;
    const willHide = !target.hidden;
    const next = toolPresets.map((preset) => preset.id === presetId ? { ...preset, hidden: willHide } : preset);
    setToolPresets(next);
    void persistToolPresets(next);
    if (editingToolId === presetId) setToolDraft((current) => ({ ...current, hidden: willHide }));
    if (presetId === activeToolId && willHide) {
      const replacement = toolPresets.find((preset) => preset.id !== presetId && !preset.hidden);
      if (replacement) selectToolPreset(replacement);
    }
  };

  const deleteToolPreset = (presetId: string) => {
    const preset = toolPresets.find((candidate) => candidate.id === presetId);
    if (!preset || preset.isDefault) return;
    const next = toolPresets.filter((candidate) => candidate.id !== presetId);
    setToolPresets(next);
    void persistToolPresets(next);
    if (editingToolId === presetId) {
      setEditingToolId(null);
      setToolDraft({ id: "", name: "New tool", base: "brush", radius: 18, depthTolerance: 45, spacing: 5, visibleOnly: true, normalAware: false, normalAngle: 35, smoothGrowth: false, boxShape: "rectangle", rightClickPivot: true, hidden: false, isDefault: false });
    }
    if (presetId === activeToolId) {
      const replacement = next.find((candidate) => !candidate.hidden) ?? next[0];
      if (replacement) selectToolPreset(replacement);
    }
  };

  const addLabel = () => {
    const nextIndex = labels.length;
    const label: Label = { id: `label-${crypto.randomUUID()}`, name: `Label ${nextIndex}`, color: "#70b7ff", shortcut: String(nextIndex) };
    setLabels((current) => [...current, label]);
  };

  const updateLabel = (labelId: string, updates: Partial<Pick<Label, "name" | "color">>) => {
    setLabels((current) => current.map((label) => label.id === labelId ? { ...label, ...updates } : label));
    setSelectedLabel((current) => current.id === labelId ? { ...current, ...updates } : current);
  };

  const persistLabels = async () => {
    setSaveState("saving");
    try {
      const response = await fetch("/api/labels", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ datasetId: activeDatasetId, labels }),
      });
      if (!response.ok) throw new Error("Label save failed");
      setSaveState("saved");
      setShowLabelManager(false);
    } catch {
      setSaveState("local");
    }
  };

  const saveDatasetEditor = async () => {
    if (!datasetEditor) return;
    const requestedName = datasetEditor.value.trim();
    if (!requestedName) {
      setDatasetActionError("Enter a dataset name.");
      return;
    }
    setDatasetActionError(null);
    try {
      const response = await fetch("/api/datasets", {
        method: datasetEditor.mode === "create" ? "POST" : "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(datasetEditor.mode === "create" ? { name: requestedName } : { id: datasetEditor.datasetId, name: requestedName }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(error.error || "Dataset update failed");
      }
      const created = (await response.json()) as { id: string; name: string };
      const initials = created.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
      if (datasetEditor.mode === "create") {
        const summary: DatasetSummary = { id: created.id, name: created.name, initials, detail: "0/0 finished", fileCount: 0, reviewedCount: 0 };
        setDatasets((current) => [summary, ...current]);
        setActiveDatasetId(created.id);
      } else {
        setDatasets((current) => current.map((dataset) => dataset.id === created.id ? { ...dataset, name: created.name, initials } : dataset));
      }
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel("canopy-datasets");
        channel.postMessage({ datasetId: created.id, action: datasetEditor.mode });
        channel.close();
      }
      void refreshDatasets().catch(() => undefined);
      setDatasetEditor(null);
    } catch (error) {
      setDatasetActionError(error instanceof Error ? error.message : "The dataset could not be updated.");
    }
  };

  const saveControls = () => {
    window.localStorage.setItem("canopy-controls", JSON.stringify(controls));
    setControlsSaved(true);
  };

  const exportControls = () => {
    triggerDownload(new Blob([JSON.stringify({ format: "canopy-controls", version: 1, settings: controls }, null, 2)], { type: "application/json" }), "canopy-controls.json");
  };

  const importControls = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as { format?: string; settings?: Partial<ControlSettings> };
      if (parsed.format !== "canopy-controls" || !parsed.settings || typeof parsed.settings !== "object") throw new Error("This is not a Canopy controls file.");
      const next = { ...DEFAULT_CONTROLS, ...parsed.settings };
      if (![next.pointSize, next.orbitSensitivity, next.panSensitivity, next.zoomSensitivity, next.lensDistance].every(Number.isFinite)
        || ![next.backgroundColor, next.floorColor, next.floorUndersideColor].every((color) => /^#[0-9a-f]{6}$/i.test(color))) throw new Error("The controls file contains invalid values.");
      setControls(next);
      setControlsSaved(false);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Control settings could not be imported.");
    }
  };

  const resetControls = () => {
    setControls(DEFAULT_CONTROLS);
    setZoom(1);
    window.localStorage.removeItem("canopy-controls");
    setControlsSaved(true);
  };

  const updateLensDistance = (lensDistance: number) => {
    const previousFactor = lensDistanceFactor(controls.lensDistance);
    const nextFactor = lensDistanceFactor(lensDistance);
    setZoom((current) => Math.min(12, Math.max(0.15, current * nextFactor / previousFactor)));
    setControls((current) => ({ ...current, lensDistance }));
    setControlsSaved(false);
  };

  const updateActiveToolSettings = (updates: Partial<Pick<ToolPreset, "radius" | "depthTolerance" | "spacing" | "visibleOnly" | "normalAware" | "normalAngle" | "smoothGrowth" | "boxShape" | "rightClickPivot">>) => {
    if (updates.radius !== undefined) setBrushRadius(updates.radius);
    if (updates.depthTolerance !== undefined) setDepthTolerance(updates.depthTolerance);
    if (updates.spacing !== undefined) setBrushSpacing(updates.spacing);
    if (updates.visibleOnly !== undefined) setVisibleOnly(updates.visibleOnly);
    if (updates.normalAware !== undefined) setNormalAware(updates.normalAware);
    if (updates.normalAngle !== undefined) setNormalAngle(updates.normalAngle);
    if (updates.smoothGrowth !== undefined) setSmoothGrowth(updates.smoothGrowth);
    if (updates.boxShape !== undefined) setBoxShape(updates.boxShape);
    if (updates.rightClickPivot !== undefined) setRightClickPivot(updates.rightClickPivot);
    setToolPresets((current) => current.map((preset) => preset.id === activeToolId ? { ...preset, ...updates } : preset));
    setToolSaveState("local");
  };

  const exportToolSettings = () => {
    triggerDownload(new Blob([JSON.stringify({ version: 1, tools: toolPresets }, null, 2)], { type: "application/json" }), "canopy-tool-settings.json");
  };

  const importToolSettings = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as { tools?: unknown } | unknown[];
      const presets = normalizeToolPresets(Array.isArray(parsed) ? parsed : parsed.tools);
      if (!presets) throw new Error("The JSON does not contain valid Canopy tool settings.");
      setToolPresets(presets);
      selectToolPreset(presets.find((preset) => !preset.hidden) ?? presets[0]);
      setEditingToolId(null);
      await persistToolPresets(presets);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Tool settings could not be imported.");
    }
  };

  const resetAllToolSettings = () => {
    if (!window.confirm("Reset every tool to the Canopy defaults? Custom tools and all personal adjustments will be removed.")) return;
    const defaults = DEFAULT_TOOLS.map((preset) => ({ ...preset }));
    setToolPresets(defaults);
    selectToolPreset(defaults[1]);
    setEditingToolId(null);
    void persistToolPresets(defaults);
  };

  const startRightRailResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = rightRailWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const width = Math.max(230, Math.min(460, startWidth + startX - moveEvent.clientX));
      setRightRailWidth(width);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = "";
    };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const currentPointCount = currentFile?.pointCount ?? points.length;
  const assignedCount = [...assignments.values()].filter((labelId) => labelId !== "none").length;
  const unlabeledCount = Math.max(0, currentPointCount - assignedCount);
  const progress = Math.round((assignedCount / Math.max(1, currentPointCount)) * 100);
  const selectedPointData = selectedPoint === null ? null : points[selectedPoint];
  const selectedPointDistance = selectedPointData && controls.showPointDistances
    ? Math.hypot(selectedPointData.x - (orbitPivot?.x ?? defaultOrbitPivot.x), selectedPointData.y - (orbitPivot?.y ?? defaultOrbitPivot.y), selectedPointData.z - (orbitPivot?.z ?? defaultOrbitPivot.z))
    : null;
  const selectedPointLabel = selectedPoint === null ? null : labelById.get(assignments.get(points[selectedPoint]?.sourceIndex ?? selectedPoint) ?? "none");
  const activeDataset = datasets.find((dataset) => dataset.id === activeDatasetId) ?? datasets[0] ?? DATASETS[0];
  const leftMouseHelp = activeTool.base === "inspect" ? "Pick point" : annotationMode === "select" ? `Select with ${activeTool.name}` : `Paint with ${activeTool.name}`;
  const navigationHelp = (action: NavigationAction) => action === "rotate" ? "Orbit" : action === "pan" ? "Pan" : "Disabled";
  const toggleUnlabeledOnly = () => {
    const next = !unlabeledOnly;
    setUnlabeledOnly(next);
    if (next) {
      setSelectedIndices((current) => new Set([...current].filter((index) => !assignments.has(index))));
      setPendingIndices((current) => new Set([...current].filter((index) => !assignments.has(index))));
    }
  };
  const activeDatasetFiles = walkFiles(fileTree);
  const activeDatasetFileCount = activeDatasetFiles.length;
  const activeDatasetFinishedCount = activeDatasetFiles.filter((file) => file.workflowStatus === "finished").length;
  const datasetProgressPercent = Math.round((activeDatasetFinishedCount / Math.max(1, activeDatasetFileCount)) * 100);
  const selectedFileCount = [...selectedNodes].filter((key) => key.startsWith("file:")).length;
  const selectedFiles = [...selectedNodes]
    .filter((key) => key.startsWith("file:"))
    .map((key) => findTreeNode(fileTree, key.slice(5)))
    .filter((node): node is FileEntry => node?.kind === "file");
  const selectedFolders = [...selectedNodes]
    .filter((key) => key.startsWith("folder:"))
    .map((key) => findTreeNode(fileTree, key.slice(7)))
    .filter((node): node is FolderEntry => node?.kind === "folder");
  const selectedNodeCount = selectedFiles.length + selectedFolders.length;
  const canManageSelectedNodes = isAdmin || (canManageFiles && selectedFolders.length === 0);
  const canTransitionSelectedFilesTo = (workflowStatus: FileWorkflowState) => {
    if (!selectedFiles.length) return false;
    if (currentUser.role === "admin" || currentUser.role === "reviewer") return true;
    if (workflowStatus === "in_review") {
      return selectedFiles.every((file) => file.workflowStatus === "unlabeled" || file.workflowStatus === "in_progress" || file.workflowStatus === "needs_revisit");
    }
    if (workflowStatus === "in_progress") {
      return selectedFiles.every((file) => file.workflowStatus === "in_review" && file.updatedBy === currentUser.userId);
    }
    return false;
  };
  const folderOptions = (() => {
    const result: FolderEntry[] = [];
    const visit = (nodes: TreeNode[]) => nodes.forEach((node) => { if (node.kind === "folder") { result.push(node); visit(node.children); } });
    visit(fileTree);
    return result;
  })();
  const labelCounts = labels.map((label) => ({ label, count: label.id === "none" ? unlabeledCount : [...assignments.values()].filter((labelId) => labelId === label.id).length }));

  const setSelectedFileStatus = async (workflowStatus: FileWorkflowState) => {
    if (!canTransitionSelectedFilesTo(workflowStatus)) {
      setLoadError(currentUser.role === "annotator"
        ? "Annotators may only send editable files to review or take back their own current review submission."
        : "Your role cannot apply this workflow change.");
      setFileContextMenu(null);
      return;
    }

    let rejectionMessage = "";
    const results = await Promise.all(selectedFiles.map(async (file) => {
      if (!file.cloudBacked) return { file, saved: true, version: undefined as number | undefined };
      const expectedVersion = file.id === fileName ? fileVersionRef.current : file.version;
      const response = await fetch("/api/files/status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileId: file.id, status: WORKFLOW_META[workflowStatus].api, expectedVersion }),
      });
      if (response.status === 409) {
        const conflict = (await response.json()) as { currentVersion?: number };
        if (file.id === fileName) setSaveConflict({ currentVersion: conflict.currentVersion ?? expectedVersion ?? 1, message: "The workflow changed in another session. Reload the latest file state before retrying." });
        return { file, saved: false, version: undefined };
      }
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string };
        rejectionMessage ||= payload.error || "The workflow change was rejected.";
        return { file, saved: false, version: undefined };
      }
      const saved = (await response.json()) as { version?: number };
      return { file, saved: true, version: saved.version };
    }));

    const savedResults = results.filter((result) => result.saved);
    if (savedResults.length) {
      recordFileOperation();
      setFileTree((current) => savedResults.reduce((tree, result) => updateTreeNode(tree, result.file.id, (node) => node.kind === "file" ? {
        ...node,
        workflowStatus,
        labeledPercent: workflowStatus === "finished" ? 100 : node.labeledPercent,
        updatedBy: currentUser.userId,
        version: result.version ?? node.version,
      } : node), current));
      const activeResult = savedResults.find((result) => result.file.id === fileName);
      if (activeResult) {
        setStatus(WORKFLOW_META[workflowStatus].label);
        if (activeResult.version) fileVersionRef.current = activeResult.version;
      }
    }
    if (results.some((result) => !result.saved)) {
      setLoadError(rejectionMessage || "One or more workflow changes were rejected and were not applied.");
    }
    setFileContextMenu(null);
  };

  const openUserManager = async () => {
    if (!isAdmin) return;
    setShowAccountMenu(false);
    setShowUserManager(true);
    setUserManagerState("loading");
    setUserManagerMessage("");
    try {
      const response = await fetch("/api/admin/users");
      const payload = await response.json() as { users?: ManagedUser[]; error?: string };
      if (!response.ok || !payload.users) throw new Error(payload.error || "User access could not be loaded");
      setManagedUsers(payload.users);
      setUserManagerState("ready");
    } catch (error) {
      setUserManagerMessage(error instanceof Error ? error.message : "User access could not be loaded");
      setUserManagerState("error");
    }
  };

  const updateManagedUser = async (userId: string, changes: { role?: ManagedUser["role"]; active?: boolean }) => {
    setUserManagerMessage("Saving access…");
    const response = await fetch("/api/admin/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId, ...changes }) });
    const payload = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) {
      setUserManagerMessage(payload.error || "Access could not be updated");
      return;
    }
    setManagedUsers((current) => current.map((user) => user.userId === userId ? { ...user, ...changes } : user));
    setUserManagerMessage("Access saved");
  };

  const copyPreviewLink = async (user: ManagedUser) => {
    if (!user.previewPath) return;
    const url = `${window.location.origin}${user.previewPath}`;
    try {
      await navigator.clipboard.writeText(url);
      setUserManagerMessage(`${user.displayName} link copied`);
    } catch {
      setUserManagerMessage(url);
    }
  };

  const moveSelectedToFolder = (targetFolderId: string | null) => {
    if (!selectedNodes.size) return;
    recordFileOperation();
    const ids = [...selectedNodes].map((key) => key.slice(key.indexOf(":") + 1));
    setFileTree((current) => {
      let next = current;
      const moved: TreeNode[] = [];
      ids.forEach((id) => {
        const node = findTreeNode(next, id);
        if (!node || (node.kind === "folder" && targetFolderId && containsNode(node, targetFolderId))) return;
        const result = removeTreeNode(next, id);
        next = result.nodes;
        if (result.removed) moved.push(result.removed);
      });
      return moved.reduce((tree, node) => insertTreeNode(tree, targetFolderId, node), next);
    });
    if (targetFolderId) setOpenFolders((current) => new Set([...current, targetFolderId]));
    setFileContextMenu(null);
    const fileIds = [...selectedNodes].filter((key) => key.startsWith("file:")).map((key) => key.slice(5));
    const folderIds = [...selectedNodes].filter((key) => key.startsWith("folder:")).map((key) => key.slice(7));
    if (fileIds.length) void persistProjectMutation("/api/files", "PATCH", { fileIds, folderId: targetFolderId });
    if (folderIds.length) void persistProjectMutation("/api/folders", "PATCH", { folderIds, parentId: targetFolderId });
  };

  const downloadSelectedFiles = async () => {
    if (selectedFiles.length === 1 && selectedFolders.length === 0) await downloadFile(selectedFiles[0]);
    else if (selectedFolders.length === 1 && selectedFiles.length === 0) await downloadFolder(selectedFolders[0]);
    else if (selectedNodeCount > 0) {
      const requested: Array<{ file: FileEntry; name: string }> = selectedFiles.map((file) => ({ file, name: file.name }));
      const addFolder = (folder: FolderEntry, prefix = folder.name) => folder.children.forEach((node) => {
        if (node.kind === "file") requested.push({ file: node, name: `${prefix}/${node.name}` });
        else addFolder(node, `${prefix}/${node.name}`);
      });
      selectedFolders.forEach((folder) => addFolder(folder));
      const files: Array<{ name: string; content: Uint8Array }> = [];
      for (const requestedFile of requested) {
        const slash = requestedFile.name.lastIndexOf("/");
        const prefix = slash >= 0 ? requestedFile.name.slice(0, slash + 1) : "";
        files.push(...await packageFiles(requestedFile.file, prefix));
      }
      triggerDownload(createZip(files), "selected-point-clouds.zip");
    }
    setFileContextMenu(null);
  };

  const duplicateSelectedFile = async () => {
    if (selectedFiles.length !== 1 || selectedFolders.length) return;
    const source = selectedFiles[0];
    setProjectSyncState("loading");
    try {
      const response = await fetch("/api/files", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourceFileId: source.id }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(failure.error || "File duplication failed");
      }
      const payload = (await response.json()) as { file: PersistedFile };
      const duplicate: FileEntry = {
        kind: "file", id: payload.file.id, name: payload.file.name, source: payload.file.hasStoredBytes ? "upload" : source.source,
        cloudBacked: true, workflowStatus: workflowFromApi(payload.file.workflowStatus), labeledPercent: source.labeledPercent,
        pointCount: payload.file.pointCount, sizeBytes: payload.file.sizeBytes, version: payload.file.version,
        sortOrder: payload.file.sortOrder, createdAt: payload.file.createdAt, updatedAt: payload.file.updatedAt, updatedBy: payload.file.updatedBy,
        seed: source.seed, variant: source.variant,
      };
      recordFileOperation();
      setFileTree((current) => insertTreeNode(current, payload.file.folderId, duplicate));
      const localFile = uploadedFilesRef.current.get(source.id);
      const localPoints = uploadedPointsRef.current.get(source.id);
      if (localFile) uploadedFilesRef.current.set(duplicate.id, new File([localFile], duplicate.name, { type: localFile.type }));
      if (localPoints) uploadedPointsRef.current.set(duplicate.id, localPoints.map((point) => ({ ...point })));
      setSelectedNodes(new Set([`file:${duplicate.id}`]));
      setProjectSyncState("ready");
    } catch (error) {
      setProjectSyncState("local");
      setLoadError(error instanceof Error ? error.message : "File could not be duplicated.");
    }
    setFileContextMenu(null);
  };

  const renderTreeNodes = (nodes: TreeNode[], parentId: string | null, depth = 0): ReactNode => nodes.map((node) => {
    const nodeKey = `${node.kind}:${node.id}`;
    const parentNode = parentId ? findTreeNode(fileTree, parentId) : undefined;
    const treeStyle = { "--tree-depth": depth, "--folder-color": node.kind === "folder" ? node.color : parentNode?.kind === "folder" ? parentNode.color : FOLDER_COLORS[0] } as CSSProperties;
    if (node.kind === "folder") {
      const folderFiles = walkFiles(node.children);
      const completed = folderFiles.filter((file) => file.workflowStatus === "finished").length;
      const review = folderFiles.filter((file) => file.workflowStatus === "in_review").length;
      const working = folderFiles.filter((file) => file.workflowStatus === "in_progress" || file.workflowStatus === "needs_revisit").length;
      const total = Math.max(1, folderFiles.length);
      return (
        <div key={node.id} className="folder-block" style={treeStyle}>
          <div
            className={`folder-row ${selectedNodes.has(nodeKey) ? "selected" : ""}`}
            draggable={isAdmin}
            onDragStart={() => { draggedFolderIdRef.current = node.id; draggedFileRef.current = null; }}
            onDragOver={(event) => { if (isAdmin) event.preventDefault(); }}
            onDrop={(event) => { if (event.dataTransfer.types.includes("Files") || !isAdmin) return; event.stopPropagation(); if (draggedTrashIndexRef.current !== null) restoreDraggedTrashItem(node.id); else if (draggedFileRef.current) moveFileToFolder(node.id); else moveFolderToFolder(node.id); }}
            onContextMenu={(event) => {
              event.preventDefault();
              if (!selectedNodes.has(nodeKey)) setSelectedNodes(new Set([nodeKey]));
              setFileContextMenu({ x: Math.min(event.clientX, document.documentElement.clientWidth - 270), y: Math.min(event.clientY, document.documentElement.clientHeight - 430), nodeId: node.id, kind: "folder", showFolders: false });
            }}
          >
            <div className="folder-main" role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" && renamingNode !== nodeKey) setOpenFolders((current) => { const next = new Set(current); if (next.has(node.id)) next.delete(node.id); else next.add(node.id); return next; }); }} onClick={(event) => { selectTreeNode(nodeKey, event); if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setOpenFolders((current) => { const next = new Set(current); if (next.has(node.id)) next.delete(node.id); else next.add(node.id); return next; }); }} onDoubleClick={(event) => { if (!isAdmin) return; event.stopPropagation(); startRenaming(nodeKey, node.name); }}>
              <span className={`folder-toggle ${openFolders.has(node.id) ? "open" : ""}`} aria-hidden="true" /><span className="folder-shape" aria-hidden="true" />
              {renamingNode === nodeKey ? <input autoFocus value={renameValue} onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} onChange={(event) => setRenameValue(event.target.value)} onBlur={() => finishRenaming()} onKeyDown={(event) => { if (event.key === "Enter") finishRenaming(); if (event.key === "Escape") finishRenaming(true); }} aria-label="Rename folder" /> : <strong>{node.name}</strong>}
              <span className="folder-progress" title={`${completed} finished · ${review} in review · ${working} in progress`}><i className="finished" style={{ width: `${completed / total * 100}%` }} /><i className="in-review" style={{ width: `${review / total * 100}%` }} /><i className="in-progress" style={{ width: `${working / total * 100}%` }} /></span>
              <small>{completed}/{folderFiles.length}</small>
            </div>
            <button className="tree-download" onClick={(event) => { event.stopPropagation(); void downloadFolder(node); }} title={`Download ${node.name}`} aria-label={`Download folder ${node.name}`}>↓</button>
          </div>
          {openFolders.has(node.id) && <div className="folder-children">{renderTreeNodes(node.children, node.id, depth + 1)}</div>}
        </div>
      );
    }
    const displayedPercent = node.id === fileName ? progress : node.labeledPercent;
    const displayedStatus: FileWorkflowState = node.id === fileName && displayedPercent > 0 && node.workflowStatus === "unlabeled" ? "in_progress" : node.workflowStatus;
    const statusClass = displayedStatus.replaceAll("_", "-");
    return (
      <div
        className={`file-row ${node.id === fileName ? "active" : ""} ${selectedNodes.has(nodeKey) ? "selected" : ""}`}
        style={treeStyle}
        key={node.id}
        draggable={canManageFiles}
        onDragStart={() => { draggedFileRef.current = { fileId: node.id, folderId: parentId }; draggedFolderIdRef.current = null; }}
        onDragOver={(event) => { if (canManageFiles) event.preventDefault(); }}
        onDrop={(event) => { if (event.dataTransfer.types.includes("Files") || !canManageFiles) return; event.stopPropagation(); if (draggedTrashIndexRef.current !== null) restoreDraggedTrashItem(parentId); else moveFileBefore(parentId, node.id); }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (!selectedNodes.has(nodeKey)) setSelectedNodes(new Set([nodeKey]));
          setFileContextMenu({ x: Math.min(event.clientX, document.documentElement.clientWidth - 270), y: Math.min(event.clientY, document.documentElement.clientHeight - 430), nodeId: node.id, kind: "file", showFolders: false });
        }}
      >
        <div className="file-select" role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" && renamingNode !== nodeKey) switchFile(node.id); }} onClick={(event) => { selectTreeNode(nodeKey, event); if (!event.ctrlKey && !event.metaKey && !event.shiftKey) switchFile(node.id); }} onDoubleClick={(event) => { if (!canManageFiles) return; event.stopPropagation(); startRenaming(nodeKey, node.name); }}>
          <span className={`file-status ${statusClass}`} title={WORKFLOW_META[displayedStatus].label} />
          {renamingNode === nodeKey ? <input autoFocus value={renameValue} onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} onChange={(event) => setRenameValue(event.target.value)} onBlur={() => finishRenaming()} onKeyDown={(event) => { if (event.key === "Enter") finishRenaming(); if (event.key === "Escape") finishRenaming(true); }} aria-label="Rename file" /> : <span>{node.name}</span>}
          <b className={`file-state-badge ${statusClass}`}>{WORKFLOW_META[displayedStatus].label}</b>
          <small>{displayedPercent}%</small>
        </div>
        <button className="tree-download" onClick={(event) => { event.stopPropagation(); void downloadFile(node); }} title={`Download ${node.name}`} aria-label={`Download file ${node.name}`}>↓</button>
      </div>
    );
  });

  const overallSaveState = projectSyncState === "loading" || toolSaveState === "loading" ? "loading"
    : saveState === "saving" || toolSaveState === "saving" ? "saving"
      : saveState === "local" || projectSyncState === "local" || toolSaveState === "local" ? "local" : "saved";
  const workspaceStyle = { "--right-rail-width": `${rightRailWidth}px` } as CSSProperties;

  return (
    <main
      className="studio-shell"
      onDragEnter={(event) => {
        if (!isAdmin || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setExternalFileDrag(true);
      }}
      onDragOver={(event) => {
        if (!isAdmin || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setExternalFileDrag(false);
      }}
      onDrop={(event) => {
        if (!isAdmin || !event.dataTransfer.files.length) return;
        event.preventDefault();
        setExternalFileDrag(false);
        void importDroppedFiles([...event.dataTransfer.files]);
      }}
    >
      {isAdmin && externalFileDrag && <div className="external-drop-overlay page-drop-overlay"><button onClick={() => setExternalFileDrag(false)} aria-label="Close upload drop target">×</button><strong>Drop PCD files and annotation JSON</strong><span>Files will be imported into the dataset root.</span></div>}
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true"><span /><span /><span /></div>
          <span className="brand-name">CANOPY</span>
        </div>
        <div className="editor-toolbar">
          <div className="tool-group" aria-label="Annotation tools">
            {visibleToolPresets.slice(0, 7).map((preset, shortcutIndex) => {
              const glyph = preset.base === "inspect" ? "↗" : preset.base === "brush" ? "●" : preset.base === "eraser" ? "" : preset.base === "box" ? "□" : preset.base === "region-grow" ? "◉" : preset.base === "controlled-region-grow" ? "◎" : "⌁";
              const isGrowth = preset.base === "region-grow" || preset.base === "controlled-region-grow";
              return <button key={preset.id} draggable onDragStart={() => { draggedToolIdRef.current = preset.id; }} onDragOver={(event) => event.preventDefault()} onDrop={() => reorderToolPreset(preset.id)} className={`${activeToolId === preset.id ? "active " : ""}${isGrowth ? "region-growth-tool" : ""}`} onClick={() => selectToolPreset(preset)} disabled={preset.base !== "inspect" && !canAnnotateCurrentFile} title={`${preset.name} tool · shortcut ${shortcutIndex + 1} · drag to reorder`} aria-label={`${preset.name} tool`}><span className={preset.base === "eraser" ? "eraser-glyph" : ""}>{glyph}</span><kbd>{shortcutIndex + 1}</kbd><small>{preset.base === "region-grow" ? <>Region<br />growth</> : preset.base === "controlled-region-grow" ? <>Controlled<br />growth</> : preset.name}</small></button>;
            })}
          </div>
          <button className="toolbar-menu-button" onClick={openNewToolBuilder}>＋ Tools</button>
          <span className="toolbar-divider" />
          <button className="history-button" disabled={historyCursor === 0 && selectionUndoDepth === 0} onClick={performUndo} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
          <button className="history-button" disabled={historyCursor >= history.length && selectionRedoDepth === 0} onClick={performRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
          <button className="project-manager-button file-project-button" onClick={() => setShowProjectManager(true)} title="Open project manager"><span className="status-pip" /><strong>{currentFileDisplayName}</strong><small>{currentPointCount.toLocaleString()} points · Project</small></button>
        </div>
        <div className="top-actions">
          <div className={`save-state ${overallSaveState}`} title="Project edits and personal tool settings are tracked here"><span className="save-dot" />{overallSaveState === "loading" ? "Loading workspace…" : overallSaveState === "saving" ? "Saving…" : overallSaveState === "local" ? "Local changes" : "All changes saved"}</div>
          <button className="presence-stack" aria-label={`${activeUsers.length} active users`} onClick={() => { setShowPresenceMenu((current) => !current); setShowAccountMenu(false); setShowControls(false); }}>
            {activeUsers.slice(0, 3).map((person) => <span key={`${person.initials}-${person.name}`} style={{ background: person.color }} title={`${person.name} — ${person.status}`}>{person.initials}</span>)}
            {activeUsers.length > 3 && <span className="presence-count">+{activeUsers.length - 3}</span>}
          </button>
          <button className={`icon-button settings-button ${showControls ? "active" : ""}`} aria-label="Open settings" onClick={() => { setShowControls((current) => !current); setShowAccountMenu(false); setShowPresenceMenu(false); }}><span className="gear-icon" aria-hidden="true">{"\u2699"}</span></button>
          <button className="user-avatar" title={currentUser.email} onClick={() => { setShowAccountMenu((current) => !current); setShowControls(false); setShowPresenceMenu(false); }}>{initials}</button>
          {showPresenceMenu && <div className="top-popover presence-menu"><div className="top-popover-title"><span>ACTIVE USERS</span><strong>{activeUsers.length} with Canopy open</strong></div>{activeUsers.map((person) => <div className="active-user-row" key={`${person.name}-${person.initials}`}><i style={{ background: person.color }}>{person.initials}</i><div><strong>{person.name}</strong><small>{person.status}</small></div><span>Online</span></div>)}</div>}
          {showAccountMenu && <div className="top-popover account-menu"><div className="account-summary"><i>{initials}</i><div><strong>{currentUser.name}</strong><small>{currentUser.email}</small><span>{currentUser.role}{currentUser.isPreview ? " · preview" : ""}</span></div></div>{isAdmin && <button className="manage-users-link" onClick={() => void openUserManager()}>Manage users</button>}<a href={currentUser.isPreview ? "/api/preview?logout=1" : "/signout-with-chatgpt?return_to=/"}>{currentUser.isPreview ? "Exit preview account" : "Sign out"}</a></div>}
          {showControls && (
            <div className="controls-menu top-controls-menu settings-modal" role="dialog" aria-modal="true" aria-label="Controls and appearance settings">
              <input ref={controlSettingsImportRef} type="file" accept="application/json,.json" className="sr-only" onChange={importControls} />
              <div className="floating-panel-title"><div><span>SETTINGS</span><strong>Controls & appearance</strong></div><div className="settings-json-actions"><button onClick={exportControls}>Export JSON</button><button onClick={() => controlSettingsImportRef.current?.click()}>Import JSON</button><button onClick={() => setShowControls(false)}>×</button></div></div>
              <div className="control-reference"><span><kbd>Wheel</kbd> Zoom</span><span><kbd>RMB</kbd> {controls.rightMouseAction}</span><span><kbd>MMB</kbd> {controls.middleMouseAction}</span></div>
              <div className="control-mapping"><label><span>Right mouse</span><select value={controls.rightMouseAction} onChange={(event) => { setControls((current) => ({ ...current, rightMouseAction: event.target.value as NavigationAction })); setControlsSaved(false); }}><option value="pan">Pan</option><option value="rotate">Orbit</option><option value="none">None</option></select></label><label><span>Middle mouse</span><select value={controls.middleMouseAction} onChange={(event) => { setControls((current) => ({ ...current, middleMouseAction: event.target.value as NavigationAction })); setControlsSaved(false); }}><option value="rotate">Orbit</option><option value="pan">Pan</option><option value="none">None</option></select></label></div>
              <label><span>Point size <strong>{controls.pointSize.toFixed(1)} px</strong></span><input type="range" min="1" max="5" step="0.2" value={controls.pointSize} onChange={(event) => { setControls((current) => ({ ...current, pointSize: Number(event.target.value) })); setControlsSaved(false); }} /></label>
              <label><span>Orbit sensitivity <strong>{controls.orbitSensitivity.toFixed(1)}×</strong></span><input type="range" min="0.2" max="1.8" step="0.1" value={controls.orbitSensitivity} onChange={(event) => { setControls((current) => ({ ...current, orbitSensitivity: Number(event.target.value) })); setControlsSaved(false); }} /></label>
              <label><span>Pan sensitivity <strong>{controls.panSensitivity.toFixed(1)}×</strong></span><input type="range" min="0.2" max="2.5" step="0.1" value={controls.panSensitivity} onChange={(event) => { setControls((current) => ({ ...current, panSensitivity: Number(event.target.value) })); setControlsSaved(false); }} /></label>
              <label><span>Zoom sensitivity <strong>{controls.zoomSensitivity.toFixed(1)}×</strong></span><input type="range" min="0.2" max="2" step="0.1" value={controls.zoomSensitivity} onChange={(event) => { setControls((current) => ({ ...current, zoomSensitivity: Number(event.target.value) })); setControlsSaved(false); }} /></label>
              <label title="Move the virtual camera farther away to flatten perspective. Zoom is compensated automatically so the cloud keeps its apparent size."><span>Lens distance <strong>{controls.lensDistance >= 100 ? "∞" : `${lensDistanceFactor(controls.lensDistance).toFixed(1)}×`}</strong></span><input type="range" min="0" max="100" step="1" value={controls.lensDistance} onChange={(event) => updateLensDistance(Number(event.target.value))} /></label>
              <div className="color-settings"><label><span>Background</span><input type="color" value={controls.backgroundColor} onChange={(event) => { setControls((current) => ({ ...current, backgroundColor: event.target.value })); setControlsSaved(false); }} /></label><label><span>Floor top</span><input type="color" value={controls.floorColor} onChange={(event) => { setControls((current) => ({ ...current, floorColor: event.target.value })); setControlsSaved(false); }} /></label><label><span>Floor underside</span><input type="color" value={controls.floorUndersideColor} onChange={(event) => { setControls((current) => ({ ...current, floorUndersideColor: event.target.value })); setControlsSaved(false); }} /></label></div>
              <div className="settings-toggles"><label><input type="checkbox" checked={controls.shiftRightPan} onChange={(event) => { setControls((current) => ({ ...current, shiftRightPan: event.target.checked })); setControlsSaved(false); }} /><span>Shift + right mouse pans</span></label><label><input type="checkbox" checked={controls.showFloor} onChange={(event) => { setControls((current) => ({ ...current, showFloor: event.target.checked })); setControlsSaved(false); }} /><span>Show floor</span></label><label><input type="checkbox" checked={controls.showAxes} onChange={(event) => { setControls((current) => ({ ...current, showAxes: event.target.checked })); setControlsSaved(false); }} /><span>Show axes</span></label><label><input type="checkbox" checked={controls.showCameraDepth} onChange={(event) => { setControls((current) => ({ ...current, showCameraDepth: event.target.checked })); setControlsSaved(false); }} /><span>Color points by camera distance</span></label><label><input type="checkbox" checked={controls.showPointDistances} onChange={(event) => { setControls((current) => ({ ...current, showPointDistances: event.target.checked })); setControlsSaved(false); }} /><span>Show point distance to orbit pivot</span></label></div>
              <div className="control-actions"><button onClick={saveControls}>{controlsSaved ? "Saved" : "Save settings"}</button><button onClick={resetControls}>Reset defaults</button></div>
              <button className="reset-view" onClick={() => { setRotation({ yaw: -0.58, pitch: 0.34 }); setPan({ x: 0, y: 8 }); setOrbitPivot(null); setZoom(lensDistanceFactor(controls.lensDistance) / 4.2); }}>Reset view</button>
            </div>
          )}
        </div>
      </header>

      <section className="workspace" style={workspaceStyle}>
        <aside
          className={`left-rail project-manager ${showProjectManager ? "open" : ""} ${externalFileDrag ? "external-drop-active" : ""}`}
          role="dialog"
          aria-modal="true"
          aria-label="Project manager"
          onMouseDown={() => { filePaneActiveRef.current = true; }}
          onFocusCapture={() => { filePaneActiveRef.current = true; }}
        >
          <div className="project-manager-header"><div><strong>Files</strong></div><div><button onClick={() => setShowProjectManager(false)} aria-label="Close project manager">×</button></div></div>
          <div className="project-manager-body">
          <section className="project-dataset-sidebar" aria-label="Datasets">
            <div className="project-dataset-title"><span>DATASETS</span><strong>{datasets.length}</strong></div>
            <div className="dataset-menu project-dataset-menu">
              {datasets.map((dataset) => <div key={dataset.id} className={`dataset-menu-row ${activeDatasetId === dataset.id ? "selected" : ""}`}>
                {datasetEditor?.mode === "rename" && datasetEditor.datasetId === dataset.id
                  ? <form className="dataset-name-form" onSubmit={(event) => { event.preventDefault(); void saveDatasetEditor(); }}>
                    <input autoFocus value={datasetEditor.value} onChange={(event) => setDatasetEditor((current) => current ? { ...current, value: event.target.value } : current)} onKeyDown={(event) => { if (event.key === "Escape") setDatasetEditor(null); }} aria-label="Dataset name" />
                    <button type="submit" title="Save dataset name" aria-label="Save dataset name">✓</button>
                    <button type="button" onClick={() => setDatasetEditor(null)} title="Cancel rename" aria-label="Cancel rename">×</button>
                  </form>
                  : <>
                    <button className="dataset-option" onClick={() => setActiveDatasetId(dataset.id)}><span>{dataset.initials}</span><div><strong>{dataset.name}</strong><small>{dataset.detail}</small></div></button>
                    {isAdmin && <button className="dataset-rename" onClick={() => { setDatasetEditor({ mode: "rename", datasetId: dataset.id, value: dataset.name }); setDatasetActionError(null); }} title={`Rename ${dataset.name}`} aria-label={`Rename ${dataset.name}`}>✎</button>}
                  </>}
              </div>)}
              {isAdmin && (datasetEditor?.mode === "create"
                ? <form className="dataset-name-form create" onSubmit={(event) => { event.preventDefault(); void saveDatasetEditor(); }}>
                  <input autoFocus value={datasetEditor.value} onChange={(event) => setDatasetEditor((current) => current ? { ...current, value: event.target.value } : current)} onKeyDown={(event) => { if (event.key === "Escape") setDatasetEditor(null); }} aria-label="New dataset name" placeholder="Dataset name" />
                  <button type="submit" title="Create dataset" aria-label="Create dataset">✓</button>
                  <button type="button" onClick={() => setDatasetEditor(null)} title="Cancel dataset creation" aria-label="Cancel dataset creation">×</button>
                </form>
                : <button className="new-dataset" onClick={() => { setDatasetEditor({ mode: "create", value: "New point-cloud dataset" }); setDatasetActionError(null); }}>＋ Create dataset</button>)}
              {datasetActionError && <p className="dataset-action-error" role="alert">{datasetActionError}</p>}
            </div>
            <button className="download-dataset-button" onClick={() => void downloadDataset()} title="Download the full dataset with annotations">↓ Download dataset</button>
          </section>
          <section className="project-files-pane">
          <div className="dataset-progress">
            <div><span>Dataset progress</span><strong>{activeDatasetFinishedCount} / {activeDatasetFileCount}</strong></div>
            <div className="progress-track"><span style={{ width: `${datasetProgressPercent}%` }} /></div>
            <div className="progress-legend"><span><i className="done" />Finished {activeDatasetFinishedCount}</span><span><i className="working" />Remaining {Math.max(0, activeDatasetFileCount - activeDatasetFinishedCount)}</span></div>
          </div>
          <div className="file-browser-toolbar">
            <div className="file-search-row"><span aria-hidden="true">⌕</span><input value={fileSearch} onChange={(event) => setFileSearch(event.target.value)} placeholder="Search files and folders" aria-label="Search project files" /><button className={showFileFilters ? "active" : ""} onClick={() => setShowFileFilters((current) => !current)} title="Sort and filter files" aria-label="Sort and filter files">≡</button></div>
            {showFileFilters && <div className="file-filter-panel">
              <label><span>Sort</span><select value={fileSort} onChange={(event) => setFileSort(event.target.value as FileSort)}><option value="name">Name</option><option value="updated">Last modified</option><option value="points">Point count</option><option value="size">File size</option><option value="status">Workflow stage</option></select></label>
              <button className="sort-direction" onClick={() => setFileSortDescending((current) => !current)} title={fileSortDescending ? "Descending" : "Ascending"}>{fileSortDescending ? "↓" : "↑"}</button>
              <label><span>Stage</span><select value={fileStageFilter} onChange={(event) => setFileStageFilter(event.target.value as FileWorkflowState | "all")}><option value="all">All stages</option>{Object.entries(WORKFLOW_META).map(([value, meta]) => <option key={value} value={value}>{meta.label}</option>)}</select></label>
              <label><span>Modified</span><select value={modifiedFilter} onChange={(event) => setModifiedFilter(event.target.value as ModifiedFilter)}><option value="any">Any time</option><option value="day">Past 24 hours</option><option value="week">Past week</option><option value="month">Past month</option></select></label>
              <label><span>Points</span><select value={pointCountFilter} onChange={(event) => setPointCountFilter(event.target.value as PointCountFilter)}><option value="any">Any count</option><option value="under-10k">Under 10k</option><option value="10k-50k">10k–50k</option><option value="over-50k">Over 50k</option></select></label>
              <button className="clear-file-filters" onClick={() => { setFileSearch(""); setFileSort("name"); setFileSortDescending(false); setFileStageFilter("all"); setModifiedFilter("any"); setPointCountFilter("any"); }}>Clear filters</button>
            </div>}
          </div>
          <div className="file-tree" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (draggedTrashIndexRef.current !== null) restoreDraggedTrashItem(null); else moveDraggedToRoot(); }}>
            {renderTreeNodes(displayFileTree, null)}
            {!displayFileTree.length && <p className="file-empty-state">No files match these filters.</p>}
            <div className="root-drop-zone" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }} onDrop={(event) => { if (event.dataTransfer.types.includes("Files")) return; event.preventDefault(); event.stopPropagation(); if (draggedTrashIndexRef.current !== null) restoreDraggedTrashItem(null); else moveDraggedToRoot(); }}><span>Drop here to move to project root</span></div>
          </div>
          {isAdmin && <div className="file-action-bar">
            <input ref={fileInputRef} type="file" accept=".pcd" className="sr-only" onChange={onFileInput} />
            <input ref={folderInputRef} type="file" accept=".pcd,.json" multiple className="sr-only" onChange={onFolderInput} {...{ webkitdirectory: "" }} />
            <input ref={annotationImportInputRef} type="file" accept="application/json,.json" className="sr-only" onChange={onAnnotationInput} />
            <button onClick={addFolder} title="Add folder" aria-label="Add folder"><span className="folder-plus-icon" /> <small>Folder</small></button>
            <button onClick={() => fileInputRef.current?.click()} title="Upload PCD file" aria-label="Upload PCD file"><span>⇧</span><small>File</small></button>
            <button onClick={() => folderInputRef.current?.click()} title="Upload folder" aria-label="Upload folder"><span>⇧▱</span><small>Folder upload</small></button>
            <button onClick={() => annotationImportInputRef.current?.click()} title="Import Segments.ai annotations for the open file" aria-label="Import annotations"><span>JSON</span><small>Annotations</small></button>
          </div>}
          <div className={`trash-folder ${showTrash ? "open" : ""}`} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { if (event.dataTransfer.types.includes("Files")) return; event.stopPropagation(); moveDraggedToTrash(); }}>
            <div className="trash-folder-header"><button className="trash-folder-row" onClick={() => setShowTrash((current) => !current)}><span className={`folder-toggle ${showTrash ? "open" : ""}`} /><span className="trash-folder-icon">♲</span><strong>Trash</strong><small>{trash.length}</small></button>{isAdmin && trash.length > 0 && <button className="empty-trash-button" onClick={() => void emptyTrash()} disabled={emptyingTrash}>{emptyingTrash ? "Emptying…" : "Empty"}</button>}</div>
            {showTrash && <div className="trash-folder-children">{trash.length ? trash.map((item, index) => <div key={`${item.node.id}-${index}`} draggable onDragStart={() => { draggedTrashIndexRef.current = index; draggedFileRef.current = null; draggedFolderIdRef.current = null; }}><span>{item.node.kind === "folder" ? "▱" : "●"}</span><strong>{item.node.name}</strong><button onClick={() => restoreTrashItem(index)}>Restore</button></div>) : <p>Drop files or folders here</p>}</div>}
          </div>
          </section>
          </div>
        </aside>

        <section className="editor-region">
          <div className={`canvas-wrap tool-${tool} ${showToolPanel ? "tool-settings-open " : ""}${status === "Finished" ? "editor-locked" : ""}`}>
            <canvas
              ref={canvasRef}
              onContextMenu={(event) => event.preventDefault()}
              onPointerDown={(event) => { filePaneActiveRef.current = false; onPointerDown(event); }}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onPointerEnter={() => setBrushCursor((current) => ({ ...current, visible: true }))}
              onPointerLeave={() => setBrushCursor((current) => ({ ...current, visible: false }))}
              onDoubleClick={onCanvasDoubleClick}
              onWheel={onWheel}
              aria-label="Interactive three-dimensional point-cloud viewport"
            />

            <div className={`viewport-controls-guide ${showViewportHelp ? "open" : "collapsed"}`}>
              <button className="viewport-guide-toggle" onClick={() => setShowViewportHelp((current) => !current)} aria-expanded={showViewportHelp} title={showViewportHelp ? "Collapse controls" : "Show controls"}>{showViewportHelp ? "‹" : ">"}</button>
              {showViewportHelp && <div className="viewport-guide-content"><span>CONTROLS</span><dl><div><dt>LMB</dt><dd>{leftMouseHelp}</dd></div><div><dt>RMB</dt><dd>{navigationHelp(controls.rightMouseAction)}{rightClickPivot ? " · click to center" : ""}</dd></div><div><dt>MMB</dt><dd>{navigationHelp(controls.middleMouseAction)}</dd></div><div><dt>Wheel</dt><dd>Zoom</dd></div></dl></div>}
            </div>

            <div className="camera-dock" aria-label="Preset camera views">
              <div className="camera-grid">
                <button className="view-top" onClick={() => setView("top")}><i>↑</i>Top</button>
                <button className="view-left" onClick={() => setView("left")}><i>←</i>Left</button>
                <button className="view-front" onClick={() => setView("front")}><i>●</i>Front</button>
                <button className="view-right" onClick={() => setView("right")}><i>→</i>Right</button>
                <button className="view-bottom" onClick={() => setView("bottom")}><i>↓</i>Bottom</button>
                <button className="view-back" onClick={() => setView("back")}><i>○</i>Back</button>
                <button className="view-y-axis" onClick={resetYAxisOrbit} title="Reset the orbit pivot to its default position">Reset orbit</button>
              </div>
            </div>

            <div className="viewport-visibility-controls" aria-label="Viewport visibility">
              <button className={controls.showAxes ? "active" : ""} onClick={() => { setControls((current) => ({ ...current, showAxes: !current.showAxes })); setControlsSaved(false); }} aria-pressed={controls.showAxes} aria-label={controls.showAxes ? "Hide axes" : "Show axes"} title={controls.showAxes ? "Hide axes" : "Show axes"}><i className="axes-toggle-icon" aria-hidden="true"><span className="axis-x">X</span><span className="axis-y">Y</span><span className="axis-z">Z</span></i></button>
              <button className={controls.showFloor ? "active" : ""} onClick={() => { setControls((current) => ({ ...current, showFloor: !current.showFloor })); setControlsSaved(false); }} aria-pressed={controls.showFloor} aria-label={controls.showFloor ? "Hide floor" : "Show floor"} title={controls.showFloor ? "Hide floor" : "Show floor"}><i className="floor-toggle-icon" /></button>
              <button className={highlightUnlabeled ? "active" : ""} onClick={() => setHighlightUnlabeled((current) => !current)} aria-pressed={highlightUnlabeled} aria-label={highlightUnlabeled ? "Stop highlighting unlabeled points" : "Highlight unlabeled points"} title={highlightUnlabeled ? "Stop highlighting unlabeled points" : "Highlight unlabeled points"}><i className="eye-toggle-icon" /></button>
              <button className={controls.showCameraDepth ? "active" : ""} onClick={() => { setControls((current) => ({ ...current, showCameraDepth: !current.showCameraDepth })); setControlsSaved(false); }} aria-pressed={controls.showCameraDepth} aria-label={controls.showCameraDepth ? "Use uniform point sizes" : "Scale point size by camera distance"} title={controls.showCameraDepth ? "Use uniform point sizes" : "Scale point size by camera distance"}><i className="depth-toggle-icon" aria-hidden="true"><span /><span /><span /></i></button>
            </div>

            {controls.showCameraDepth && <div className="camera-depth-legend" aria-label="Point size by camera distance"><span>Far</span><i><b /><b /><b /></i><span>Near</span></div>}

            {(tool === "brush" || tool === "eraser" || tool === "region-grow") && brushCursor.visible && <div className={`brush-cursor ${tool === "region-grow" ? "region-cursor" : ""}`} style={{ left: brushCursor.x, top: brushCursor.y, width: brushRadius * 2, height: brushRadius * 2, borderColor: annotationMode === "select" || tool === "eraser" ? "#f2fff6" : selectedLabel.color }} />}
            {tool === "controlled-region-grow" && controlledGrowthSeeds.length > 0 && <>
              <div className="controlled-growth-tray"><div><strong>Controlled growth</strong><small>{controlledGrowthSeeds.length} active seed{controlledGrowthSeeds.length === 1 ? "" : "s"} · {annotationMode === "select" ? "adds to selection" : "class-aware"}</small><button className={showControlledGrowthMarkers ? "active seed-marker-toggle" : "seed-marker-toggle"} onClick={() => setShowControlledGrowthMarkers((current) => !current)} aria-pressed={showControlledGrowthMarkers} title={showControlledGrowthMarkers ? "Hide all on-canvas seed sliders" : "Show all on-canvas seed sliders"}><i className="visibility-eye"><i /></i></button></div>{controlledGrowthSeeds.map((seed, index) => <div className="controlled-growth-seed" key={seed.id}><span style={{ background: annotationMode === "select" ? "#f2fff6" : labelById.get(seed.labelId)?.color }}>{index + 1}</span><b>{seed.indices.length.toLocaleString()} points</b><small>{annotationMode === "select" ? "Select" : labelById.get(seed.labelId)?.name ?? "None"} · {Math.round(seed.sensitivity)}px</small><button className={seed.showMarker ? "marker-eye visible" : "marker-eye hidden"} onClick={() => toggleControlledGrowthMarker(seed.id)} title={seed.showMarker ? "Hide this seed slider" : "Show this seed slider"} aria-label={seed.showMarker ? "Hide this seed slider" : "Show this seed slider"}><i /></button><button onClick={() => confirmControlledGrowthSeed(seed.id)} title="Confirm this region">✓</button><button className="cancel-seed" onClick={() => cancelControlledGrowthSeed(seed.id)} title="Cancel this region" aria-label="Cancel this region">×</button></div>)}<button className="confirm-all" onClick={confirmAllControlledGrowthSeeds}>Confirm all</button><button className="discard-all" onClick={() => setControlledSeedsAndPreview([])}>Discard all</button></div>
              {controlledGrowthSeeds.map((seed, index) => {
                const projectedSeed = projectedRef.current.find((point) => point.index === seed.pointIndex);
                return projectedSeed && showControlledGrowthMarkers && seed.showMarker ? <div className="controlled-growth-marker" key={`marker-${seed.id}`} style={{ left: projectedSeed.x, top: projectedSeed.y, borderColor: annotationMode === "select" ? "#f2fff6" : labelById.get(seed.labelId)?.color }} onPointerDown={(event) => event.stopPropagation()}><b style={{ background: annotationMode === "select" ? "#f2fff6" : labelById.get(seed.labelId)?.color }}>{index + 1}</b><input aria-label={`Sensitivity for controlled growth seed ${index + 1}`} type="range" min="4" max="120" value={seed.sensitivity} onChange={(event) => updateControlledGrowthSeed(seed.id, Number(event.target.value))} /><span>{Math.round(seed.sensitivity)}px</span><button className="marker-eye visible" onClick={() => toggleControlledGrowthMarker(seed.id)} title="Hide this seed slider" aria-label="Hide this seed slider"><i /></button><button onClick={() => confirmControlledGrowthSeed(seed.id)} title="Confirm this region">✓</button><button className="cancel-seed" onClick={() => cancelControlledGrowthSeed(seed.id)} title="Cancel this region" aria-label="Cancel this region">×</button></div> : null;
              })}
            </>}
            {historyPreview && <div className="history-preview-banner"><div><span>PREVIEWING VERSION {historyPreview.version}</span><strong>{historyPreview.summary}</strong><small>{historyPreview.actor} · {historyPreview.timestamp}</small></div><button className="secondary" onClick={closeHistoryPreview}>Exit preview</button><button className="primary" onClick={() => void continueFromHistoryPreview()}>Continue from here</button></div>}
            {saveConflict && <div className="save-conflict-banner" role="alert"><div><strong>Collaboration conflict</strong><span>{saveConflict.message}</span></div><button onClick={() => setSaveConflict(null)}>Keep local</button><button className="upload" onClick={() => void uploadConflictingChanges()} disabled={saveState === "saving"}>{saveState === "saving" ? "Uploading…" : "Upload local changes"}</button><button className="reload" onClick={() => { setSaveConflict(null); setCloudReloadToken((current) => current + 1); }}>Reload latest</button></div>}
            {selectedPointData && (
              <div ref={pointPopoverRef} className="point-popover">
                <div><strong>#{selectedPoint}</strong><span style={{ color: selectedPointLabel?.color }}>{selectedPointLabel?.name ?? "None"}</span><button onClick={() => setSelectedPoint(null)}>×</button></div>
                <p>X {formatNumber(selectedPointData.x)} · Y {formatNumber(selectedPointData.y)} · Z {formatNumber(selectedPointData.z)}{selectedPointDistance !== null ? ` · Pivot distance ${formatNumber(selectedPointDistance)}` : ""}</p>
              </div>
            )}
            {loadError && <div className="load-error"><strong>Could not open the file</strong><span>{loadError}</span><button onClick={() => setLoadError(null)}>×</button></div>}
          </div>

          <footer className="editor-footer">
            <div className="footer-progress ratio-progress"><span>CLASS DISTRIBUTION</span><div>{labelCounts.filter(({ label }) => label.id !== "none").map(({ label, count }) => <i key={label.id} title={`${label.name}: ${count.toLocaleString()}`} style={{ width: `${count / Math.max(1, currentPointCount) * 100}%`, background: label.color }} />)}<i className="unlabeled-ratio" title={`None: ${unlabeledCount.toLocaleString()}`} style={{ width: `${100 - progress}%`, background: labelById.get("none")?.color }} /></div><small>{labelCounts.filter(({ count }) => count > 0).map(({ label, count }) => <span key={label.id}><b style={{ background: label.color }} />{label.name} {count.toLocaleString()}</span>)}</small></div>
            {currentUser.role === "annotator"
              ? <div className="workflow-control annotator-workflow"><span>WORKFLOW</span><strong>{status}</strong>{annotatorCanTakeBack ? <button onClick={() => void setSelectedFileStatus("in_progress")}>Take back for editing</button> : canAnnotateCurrentFile ? <button onClick={() => void setSelectedFileStatus("in_review")}>Send to review →</button> : <small>Read-only</small>}</div>
              : <div className="workflow-control"><span>WORKFLOW</span><select value={status} onChange={(event) => { const next = (Object.entries(WORKFLOW_META) as Array<[FileWorkflowState, { label: string; api: string }]>).find(([, metadata]) => metadata.label === event.target.value)?.[0]; if (next) void setSelectedFileStatus(next); }}><option>Unlabeled</option><option>In progress</option><option>In review</option><option>Finished</option><option>Needs revisiting</option></select><button onClick={() => void setSelectedFileStatus(status === "Finished" ? "in_progress" : "in_review")}>{status === "Finished" ? "Reopen" : "Send to review"} →</button></div>}
          </footer>
        </section>

        <div className="rail-splitter right" role="separator" aria-label="Resize right-side panels" aria-orientation="vertical" onPointerDown={startRightRailResize} />
        <aside className="right-rail">
          <section className="plant-hierarchy-panel" style={{ order: 1 }}>
            <div className="plant-hierarchy-title"><div><span>PLANTS</span><strong>Instances and parts</strong></div><div><button className={`boundary-cube-toggle ${allPlantBoundariesHighlighted ? "active" : ""}`} onClick={toggleAllPlantBoundaries} disabled={!plants.length} title={allPlantBoundariesHighlighted ? "Hide all plant boundaries" : "Highlight all plant boundaries"} aria-label={allPlantBoundariesHighlighted ? "Hide all plant boundaries" : "Highlight all plant boundaries"} aria-pressed={allPlantBoundariesHighlighted}><i /></button><button onClick={automaticallySegmentPlants} disabled={!canAnnotateCurrentFile} title="Split the whole scan into plants using spatial distance">Auto segment</button><button onClick={addEmptyPlant} disabled={!canAnnotateCurrentFile} title="Add an empty plant" aria-label="Add an empty plant">＋</button></div></div>
            <div className="plant-hierarchy-tree">
              {plants.length ? plants.map((plant) => <div className="plant-instance" key={plant.id}>
                <div className={`plant-row ${selectedPlantIds.has(plant.id) && !selectedPlantPartId ? "selected" : ""}`}>
                  <button className={`plant-expand ${expandedPlants.has(plant.id) ? "open" : ""}`} onClick={() => setExpandedPlants((current) => { const next = new Set(current); if (next.has(plant.id)) next.delete(plant.id); else next.add(plant.id); return next; })}>›</button>
                  <button className="plant-name" onClick={(event) => selectPlant(plant.id, event)} title="Click to select; Ctrl-click to select multiple plants for merging"><strong>{plant.name}</strong><small>{plant.parts.length} parts</small></button>
                  <button className={`visibility-eye ${plant.hidden ? "hidden" : "visible"}`} onClick={() => togglePlantVisibility(plant.id)} title={plant.hidden ? "Show plant points" : "Hide plant points"} aria-label={plant.hidden ? `Show ${plant.name} points` : `Hide ${plant.name} points`} aria-pressed={!plant.hidden}><i /></button>
                </div>
                {expandedPlants.has(plant.id) && <div className="plant-parts">{plant.parts.map((part) => <div className={`plant-part-row ${selectedPlantPartId === part.id ? "selected" : ""}`} key={part.id}><button onClick={() => { setSelectedPlantId(plant.id); setSelectedPlantIds(new Set([plant.id])); setSelectedPlantPartId(part.id); }}><span style={{ background: labelById.get(part.labelId)?.color }} /><strong>{part.name}</strong><small>{part.pointIndices.length.toLocaleString()}</small></button><button className="fill-part-gaps" onClick={() => fillPlantPartInterior(plant.id, part.id)} disabled={!canAnnotateCurrentFile || part.hidden} title="Fill enclosed unlabeled gaps inside this segment" aria-label={`Fill enclosed gaps in ${part.name}`}><i /></button><button className={`visibility-eye ${part.hidden ? "hidden" : "visible"}`} onClick={() => togglePlantVisibility(plant.id, part.id)} title={part.hidden ? "Show part points" : "Hide part points"} aria-label={part.hidden ? `Show ${part.name} points` : `Hide ${part.name} points`} aria-pressed={!part.hidden}><i /></button></div>)}</div>}
              </div>) : <div className="plant-empty"><p>No plant instances yet.</p><button onClick={addEmptyPlant} disabled={!canAnnotateCurrentFile}>＋ Add plant</button></div>}
            </div>
            <div className="plant-actions">
              <button onClick={moveSelectedPlantPart} disabled={!selectedPlantPartId || !canAnnotateCurrentFile}>Move part</button>
              <button onClick={selectedPlantPartId ? mergeSelectedPlantPart : mergeSelectedWholePlants} disabled={!canAnnotateCurrentFile || (!selectedPlantPartId && selectedPlantIds.size < 2)}>{selectedPlantPartId ? "Merge parts" : "Merge plants"}</button>
              <button onClick={selectedPlantPartId ? splitSelectedPlantPart : splitSelectedPlant} disabled={!canAnnotateCurrentFile || (!selectedPlantPartId && !selectedPlantId)} title={selectedPlantPartId ? "Split the selected part" : "Split selected points into a new plant"}>{selectedPlantPartId ? "Split part" : "Split plant"}</button>
            </div>
          </section>
          <div ref={historyListRef} className={`history-panel ${showHistoryPanel ? "open" : "collapsed"}`} style={{ order: 8 }}>
            <button className="history-panel-toggle" onClick={() => setShowHistoryPanel((current) => !current)} aria-expanded={showHistoryPanel}><span>HISTORY</span><strong>{showHistoryPanel ? "Hide" : `${history.length} items`}</strong></button>
            <section className={showHistoryPanel ? "" : "history-content-hidden"}>
              <div className="history-section-title"><div><span>HISTORY</span></div><button className="earlier-history-toggle" onClick={() => setShowEarlierHistory((current) => !current)} aria-expanded={showEarlierHistory}>{showEarlierHistory ? "Hide earlier" : `Show earlier (${sharedHistorySessions.filter((session) => session.closed).length})`}</button></div>
              {showEarlierHistory && [...sharedHistorySessions].filter((session) => session.closed).reverse().map((session) => (
                <div key={session.id} className="shared-history-session">
                  <button className="history-row compact-history-row history-folder-row" onClick={() => setExpandedSharedSessions((current) => { const next = new Set(current); if (next.has(session.id)) next.delete(session.id); else next.add(session.id); return next; })}>
                    <i className={expandedSharedSessions.has(session.id) ? "open" : ""}>›</i><strong>{session.contributors.join(", ")}</strong><small>{session.closed ? "Archived" : "Collaborating"}</small><b>{session.events.length}</b>
                  </button>
                  {expandedSharedSessions.has(session.id) && <div className="shared-session-events">{[...session.events].reverse().map((entry) => <button key={entry.id} onClick={() => previewSharedVersion(entry.version)} title={`Preview version ${entry.version}`}><span style={{ background: labelById.get(entry.labelId)?.color ?? "#7d8a84" }} /><strong>{conciseHistorySummary(entry.summary)}</strong><b>{entry.pointCount.toLocaleString()}</b><small>{new Date(entry.timestamp).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</small><em>Preview</em></button>)}</div>}
                </div>
              ))}
              <div className="current-history-session">
                <div className="session-heading"><span className="open-session-dot" /><div><strong>Current editing session</strong><small>{[currentUser.name, ...collaborators.map((person) => person.name).filter((name) => name !== currentUser.name)].join(", ")}</small></div></div>
                <div className="history-row compact-history-row session-start-row"><i className="base-state" /><strong>Session start</strong></div>
                {selectionSteps.length > 0 && <div className="history-group active-selection-history"><button className="history-row compact-history-row history-folder-row" onClick={() => setExpandedHistoryGroups((current) => { const next = new Set(current); if (next.has("active-selection")) next.delete("active-selection"); else next.add("active-selection"); return next; })}><i className={expandedHistoryGroups.has("active-selection") ? "open" : ""}>›</i><strong>Selection in progress</strong><b className="history-point-count selection-count">{selectedIndices.size.toLocaleString()}</b></button>{expandedHistoryGroups.has("active-selection") && <div className="history-group-steps">{selectionSteps.map((step, stepIndex) => <button key={step.id} className={`${stepIndex + 1 === selectionStepCursor ? "current " : ""}${stepIndex >= selectionStepCursor ? "future" : ""}`} onClick={() => restoreActiveSelectionStep(stepIndex)} title="Return to this selection step"><i className={`venn-icon ${step.operation}`}><span /><span /></i><span>{step.source} · {step.operation}</span><b>{step.count.toLocaleString()}</b></button>)}</div>}</div>}
                {history.map((entry, index) => entry.kind === "selection-session" ? (
                  <div key={entry.id} className={`history-group ${entry.disabled ? "disabled" : ""}`}>
                    <button className="history-row compact-history-row history-folder-row" onClick={() => setExpandedHistoryGroups((current) => { const next = new Set(current); if (next.has(entry.id)) next.delete(entry.id); else next.add(entry.id); return next; })} title="Show or hide the selection steps"><i className={expandedHistoryGroups.has(entry.id) ? "open" : ""}>›</i><strong>{conciseHistorySummary(entry.summary)}</strong><b className="history-point-count" style={{ background: labelById.get(entry.labelId)?.color ?? "#7d8a84" }}>{entry.changes.length.toLocaleString()}</b></button>
                    <button className="history-entry-toggle" onClick={() => toggleHistoryEntry(index)}>{entry.disabled ? "Restore item" : "Disable item"}</button>
                    {expandedHistoryGroups.has(entry.id) && <div className="history-group-steps">{(entry.selectionSteps ?? []).map((step, stepIndex) => <button key={step.id} onClick={() => restoreHistoricalSelectionStep(entry, index, stepIndex)} title="Return to this selection step"><i className={`venn-icon ${step.operation}`}><span /><span /></i><span>{step.source} · {step.operation}</span><b>{step.count.toLocaleString()}</b></button>)}</div>}
                  </div>
                ) : (
                  <button key={entry.id} className={`${entry.disabled ? "disabled " : ""}history-row compact-history-row`} onClick={() => toggleHistoryEntry(index)} title={`${entry.disabled ? "Restore" : "Disable"} this item without changing later items`}><strong>{conciseHistorySummary(entry.summary)}</strong><b className="history-point-count" style={{ background: labelById.get(entry.labelId)?.color ?? "#7d8a84" }}>{entry.changes.length.toLocaleString()}</b></button>
                ))}
              </div>
            </section>
          </div>
          <section className={`tool-settings-panel ${showToolPanel ? "open" : "collapsed"}`} style={{ order: 3 }}>
            <div className="tool-settings-title"><button className="tool-panel-collapse" onClick={() => setShowToolPanel((current) => !current)} title={showToolPanel ? "Collapse tool settings" : "Open tool settings"}>{showToolPanel ? "‹" : ">"}</button><div>{showToolPanel && <span>TOOL</span>}<strong>{showToolPanel ? activeTool.name : "Tool"}</strong></div></div>
            <div className="tool-live-controls">
              {(activeTool.base === "brush" || activeTool.base === "eraser" || activeTool.base === "region-grow" || activeTool.base === "controlled-region-grow" || activeTool.base === "inspect") && <label title={activeTool.base === "region-grow" ? "Maximum neighbor distance. Drag away from the seed to adjust it temporarily." : activeTool.base === "controlled-region-grow" ? "Starting sensitivity for each seed. Adjust each seed with its on-canvas slider." : activeTool.base === "inspect" ? "Maximum screen distance for selecting the nearest point." : "Screen-space radius affected by each brush sample."}><span>{activeTool.base === "region-grow" || activeTool.base === "controlled-region-grow" ? "Sensitivity" : activeTool.base === "inspect" ? "Pick radius" : "Radius"}<strong>{brushRadius}px</strong></span><input type="range" min="4" max="90" value={brushRadius} onChange={(event) => updateActiveToolSettings({ radius: Number(event.target.value) })} /></label>}
              {(activeTool.base === "box" || activeTool.base === "lasso" || (activeTool.base === "brush" || activeTool.base === "eraser") && visibleOnly) && <label title="Maximum camera-depth difference from the point where the gesture started. Lower values keep the edit on a thinner surface layer."><span>{activeTool.base === "brush" || activeTool.base === "eraser" ? "Camera depth range" : "Depth separation"}<strong>{depthTolerance}%</strong></span><input type="range" min="1" max={activeTool.base === "brush" || activeTool.base === "eraser" ? "25" : "100"} value={depthTolerance} onChange={(event) => updateActiveToolSettings({ depthTolerance: Number(event.target.value) })} /></label>}
              {activeTool.base === "box" && <div className="box-shape-control" title="Choose a rectangular or elliptical screen-space selection area"><span>Selection shape</span><div><button className={boxShape === "rectangle" ? "active" : ""} onClick={() => updateActiveToolSettings({ boxShape: "rectangle" })}>Rectangle</button><button className={boxShape === "ellipse" ? "active" : ""} onClick={() => updateActiveToolSettings({ boxShape: "ellipse" })}>Round</button></div></div>}
              {(activeTool.base === "brush" || activeTool.base === "eraser" || activeTool.base === "lasso") && <label title="Minimum cursor travel between samples. Lower values create a denser, more continuous gesture."><span>Sampling distance<strong>{brushSpacing}px</strong></span><input type="range" min="1" max="24" value={brushSpacing} onChange={(event) => updateActiveToolSettings({ spacing: Number(event.target.value) })} /></label>}
              {(activeTool.base === "region-grow" || activeTool.base === "controlled-region-grow") && <label className="tool-visible-toggle" title="Adapt the threshold to average point spacing so an isolated seed cannot flood a dense cloud"><input type="checkbox" checked={smoothGrowth} onChange={(event) => updateActiveToolSettings({ smoothGrowth: event.target.checked })} /><span>Smooth growth</span></label>}
              {(activeTool.base === "region-grow" || activeTool.base === "controlled-region-grow") && <label className="tool-visible-toggle" title="Reject neighbors whose surface direction differs too much from the current region."><input type="checkbox" checked={normalAware} onChange={(event) => updateActiveToolSettings({ normalAware: event.target.checked })} /><span>Use surface normals</span></label>}
              {(activeTool.base === "region-grow" || activeTool.base === "controlled-region-grow") && normalAware && <label title="Largest allowed angular difference between neighboring surface normals."><span>Normal angle<strong>{normalAngle}°</strong></span><input type="range" min="5" max="90" value={normalAngle} onChange={(event) => updateActiveToolSettings({ normalAngle: Number(event.target.value) })} /></label>}
              {(activeTool.base === "brush" || activeTool.base === "eraser" || activeTool.base === "box" || activeTool.base === "lasso") && <label className="tool-visible-toggle" title="Keep edited points near the camera distance of the point where the gesture started."><input type="checkbox" checked={visibleOnly} onChange={(event) => updateActiveToolSettings({ visibleOnly: event.target.checked })} /><span>Match starting camera depth</span></label>}
              <label className="tool-visible-toggle" title="A short right click centers the orbit on the nearest point; right-drag still pans."><input type="checkbox" checked={rightClickPivot} onChange={(event) => updateActiveToolSettings({ rightClickPivot: event.target.checked })} /><span>Right-click centers orbit</span></label>
            </div>
          </section>
          <section className="right-annotation-panel" style={{ order: 5 }}>
            <div className="right-annotation-row">
              <button className={`unlabeled-only-toggle ${unlabeledOnly ? "active" : ""}`} onClick={toggleUnlabeledOnly} aria-pressed={unlabeledOnly} title="Caps Lock · edit only points with the None class"><i />Edit unlabeled only <kbd>Caps</kbd></button>
              <div className="annotation-mode-toggle" aria-label="Annotation mode"><button className={annotationMode === "paint" ? "active" : ""} onClick={() => { if (tool === "eraser") { const brush = toolPresets.find((preset) => preset.base === "brush" && !preset.hidden); if (brush) setActiveToolId(brush.id); } setAnnotationMode("paint"); }}>Paint</button><button className={annotationMode === "select" ? "active" : ""} onClick={() => setAnnotationMode("select")}>Select</button></div>
            </div>
            {annotationMode === "select" && <div className="right-annotation-row selection-row"><div className="selection-operations" aria-label="Selection operation">{(["rewrite", "add", "subtract", "intersect"] as SelectionOperation[]).map((operation) => <button key={operation} className={selectionOperation === operation && tool !== "eraser" ? "active" : ""} onClick={() => setSelectionOperation(operation)} disabled={tool === "eraser"} title={tool === "eraser" ? "Eraser always subtracts from the current selection" : `${operation[0].toUpperCase()}${operation.slice(1)} selection`} aria-label={`${operation} selection`}><i className={`venn-icon ${operation}`}><span /><span /></i></button>)}<button className={tool === "eraser" ? "active quick-eraser" : "quick-eraser"} onClick={() => { const eraser = toolPresets.find((preset) => preset.base === "eraser"); if (eraser) selectToolPreset(eraser); }} title="Remove points from the current selection" aria-label="Eraser brush"><i className="eraser-glyph" /></button><button className="clear-selection" onClick={discardSelection} disabled={!selectedIndices.size} title="Clear selection">×</button></div></div>}
          </section>
          <div className="label-panel" style={{ order: 7 }}>
            <div className="label-panel-title"><span>CLASSES</span></div>
            <div className="label-list">
              {labels.map((label) => <div className={`class-row ${label.id === "none" ? "none-class-row" : ""}`} key={label.id}>
                <button style={{ background: label.color, borderColor: label.color }} className={annotationMode === "paint" && selectedLabel.id === label.id ? "active" : ""} onClick={() => chooseLabel(label)} disabled={!canAnnotateCurrentFile} title={annotationMode === "select" && selectedIndices.size ? `Apply ${label.name} to ${selectedIndices.size.toLocaleString()} selected points` : `Use ${label.name}`}>
                  <span>{label.name}</span><kbd>{label.shortcut.toUpperCase()}</kbd><b>{annotationMode === "paint" && selectedLabel.id === label.id ? "✓" : ""}</b>
                </button>
              </div>)}
            </div>
            {isAdmin && <button className="manage-classes" onClick={() => setShowLabelManager(true)}>＋ Manage labels</button>}
          </div>
        </aside>
      </section>

      {fileContextMenu && (
        <>
          <button className="context-menu-dismiss" aria-label="Close file menu" onClick={() => setFileContextMenu(null)} />
          <div className="file-context-menu" style={{ left: fileContextMenu.x, top: fileContextMenu.y }} role="menu">
            <div><strong>{selectedNodeCount > 1 ? `${selectedNodeCount} items selected` : findTreeNode(fileTree, fileContextMenu.nodeId)?.name}</strong><small>{fileContextMenu.kind === "folder" ? "Folder actions" : "File actions"}</small></div>
            <button onClick={() => { if (fileContextMenu.kind === "file") switchFile(fileContextMenu.nodeId); else setOpenFolders((current) => new Set([...current, fileContextMenu.nodeId])); setFileContextMenu(null); }}>Open</button>
            {canManageSelectedNodes && selectedNodeCount === 1 && <button onClick={() => { const node = findTreeNode(fileTree, fileContextMenu.nodeId); if (node) startRenaming(`${node.kind}:${node.id}`, node.name); setFileContextMenu(null); }}>Rename</button>}
            {canManageSelectedNodes && selectedFiles.length === 1 && selectedFolders.length === 0 && <button onClick={() => void duplicateSelectedFile()}>Duplicate</button>}
            {canManageSelectedNodes && <button onClick={() => setFileContextMenu((current) => current ? { ...current, showFolders: !current.showFolders } : current)}>Move to folder <span>›</span></button>}
            {canManageSelectedNodes && fileContextMenu.showFolders && <div className="context-folder-list"><button onClick={() => moveSelectedToFolder(null)}>Project root</button>{folderOptions.map((folder) => <button key={folder.id} onClick={() => moveSelectedToFolder(folder.id)}>▱ {folder.name}</button>)}</div>}
            {selectedFiles.length > 0 && <><hr />
              {currentUser.role === "annotator" ? <>{canTransitionSelectedFilesTo("in_progress") ? <button onClick={() => void setSelectedFileStatus("in_progress")}>Take back for editing</button> : canTransitionSelectedFilesTo("in_review") ? <button onClick={() => void setSelectedFileStatus("in_review")}>Send to review</button> : <span className="context-readonly">Read-only for this role</span>}</> : <>
                <button onClick={() => void setSelectedFileStatus("in_review")}>Mark ready for review</button>
                <button onClick={() => void setSelectedFileStatus("finished")}>Mark as finished</button>
                <button onClick={() => void setSelectedFileStatus("needs_revisit")}>Needs revisiting</button>
                <button onClick={() => void setSelectedFileStatus("in_progress")}>Return to in progress</button>
              </>}
            </>}
            <hr />
            <button onClick={() => void downloadSelectedFiles()}>Download</button>
            {canManageSelectedNodes && selectedFileCount === 2 && selectedFolders.length === 0 && <button onClick={() => { setFileContextMenu(null); void mergeSelectedFiles(); }}>Merge point clouds</button>}
            {canManageSelectedNodes && <button className="danger" onClick={() => { setFileContextMenu(null); trashSelected(); }}>Move to Trash</button>}
          </div>
        </>
      )}

      {showUserManager && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Manage users">
          <div className="editor-modal user-manager-modal">
            <div className="modal-title"><div><span>ADMINISTRATION</span><h2>User access</h2><p>Assign roles to signed-in users and copy role-specific preview links for testing.</p></div><button onClick={() => setShowUserManager(false)}>×</button></div>
            <div className="role-summary-grid">
              <div><strong>Admin</strong><span>All permissions, including project settings and users.</span></div>
              <div><strong>Reviewer</strong><span>Annotates, reviews, finishes and returns files without project administration.</span></div>
              <div><strong>Annotator</strong><span>Edits active files, sends to review and takes back own submissions.</span></div>
            </div>
            {userManagerState === "loading" ? <p className="user-manager-loading">Preparing preview accounts…</p> : <div className="managed-user-list">
              {managedUsers.map((user) => <div className={`managed-user-row ${user.active ? "" : "disabled"}`} key={user.userId}>
                <div className="managed-user-identity"><i>{user.displayName.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</i><div><strong>{user.displayName}</strong><small>{user.email}</small><span>{user.isPreview ? "Preview account" : "Signed-in user"}</span></div></div>
                <select value={user.role} disabled={user.userId === currentUser.userId} onChange={(event) => void updateManagedUser(user.userId, { role: event.target.value as ManagedUser["role"] })} aria-label={`${user.displayName} role`}><option value="admin">Admin</option><option value="reviewer">Reviewer</option><option value="annotator">Annotator</option></select>
                <label className="user-active-toggle"><input type="checkbox" checked={user.active} disabled={user.userId === currentUser.userId} onChange={(event) => void updateManagedUser(user.userId, { active: event.target.checked })} /><span>Active</span></label>
                {user.previewPath ? <button className="copy-preview-link" onClick={() => void copyPreviewLink(user)}>Copy preview link</button> : <span className="last-seen">Seen {new Date(user.lastSeenAt).toLocaleDateString()}</span>}
              </div>)}
            </div>}
            {userManagerMessage && <p className={`user-manager-message ${userManagerState === "error" ? "error" : ""}`}>{userManagerMessage}</p>}
            <div className="modal-actions"><button className="primary" onClick={() => setShowUserManager(false)}>Done</button></div>
          </div>
        </div>
      )}

      {showLabelManager && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Manage labels">
          <div className="editor-modal label-manager-modal">
            <div className="modal-title"><div><span>LABELS</span><h2>Manage labels</h2><p>Keep the list flat and use color for quick recognition.</p></div><button onClick={() => setShowLabelManager(false)}>×</button></div>
            <div className="label-editor-list">
              {labels.map((label, index) => (
                <div key={label.id}>
                  <input type="color" value={label.color} onChange={(event) => updateLabel(label.id, { color: event.target.value })} aria-label={`${label.name} color`} />
                  <input value={label.name} disabled={label.id === "none"} onChange={(event) => updateLabel(label.id, { name: event.target.value })} aria-label={`Label ${index + 1} name`} />
                  <kbd>{label.shortcut.toUpperCase()}</kbd>
                  <button disabled={label.id === "none"} onClick={() => { setLabels((current) => current.filter((item) => item.id !== label.id)); if (selectedLabel.id === label.id) setSelectedLabel(DEFAULT_LABELS[0]); }}>Remove</button>
                </div>
              ))}
            </div>
            <div className="modal-actions"><button className="secondary" onClick={addLabel}>＋ Add label</button><button className="primary" onClick={persistLabels}>Save labels</button></div>
          </div>
        </div>
      )}

      {showToolBuilder && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Tool settings">
          <div className="editor-modal tool-builder-modal">
            <div className="modal-title tool-modal-title"><div><h2>Tool settings</h2></div><div className="tool-modal-actions"><input ref={toolImportInputRef} type="file" accept="application/json,.json" className="sr-only" onChange={(event) => void importToolSettings(event)} /><button onClick={() => toolImportInputRef.current?.click()} title="Import tool settings from JSON">Import</button><button onClick={exportToolSettings} title="Export every tool setting as JSON">Export</button><button className="reset-tools" onClick={resetAllToolSettings} title="Reset all tools to Canopy defaults">Reset all</button><button className="close-tool-modal" onClick={() => setShowToolBuilder(false)} title="Close tool settings" aria-label="Close tool settings">×</button></div></div>
            <div className="tool-builder-layout">
              <div className="preset-list"><span>TOOL PRESETS</span>{toolPresets.map((preset) => <div key={preset.id} className={`preset-row ${editingToolId === preset.id ? "active" : ""} ${preset.hidden ? "hidden" : ""}`}><button className="preset-select" onClick={() => editToolPreset(preset)}><i>{preset.base === "brush" ? "●" : preset.base === "eraser" ? "⌫" : preset.base === "box" ? "□" : preset.base === "lasso" ? "⌁" : preset.base === "region-grow" ? "◉" : "↗"}</i><div><strong>{preset.name}</strong><small>{preset.base}{preset.isDefault ? " · default" : " · custom"}</small></div></button><button className="preset-action" onClick={() => toggleToolVisibility(preset.id)} title={preset.hidden ? "Show tool" : "Hide tool"} aria-label={preset.hidden ? `Show ${preset.name}` : `Hide ${preset.name}`}>{preset.hidden ? "○" : "◉"}</button>{!preset.isDefault && <button className="preset-action delete" onClick={() => deleteToolPreset(preset.id)} title="Delete tool" aria-label={`Delete ${preset.name}`}>×</button>}</div>)}</div>
              <div className="tool-form">
                <label className="text-field" title="Name shown on the main tool bar."><span>Name</span><input value={toolDraft.name} onChange={(event) => setToolDraft((current) => ({ ...current, name: event.target.value }))} /></label>
                <label className="text-field" title="The selection algorithm used by this preset."><span>Type</span><select value={toolDraft.base} onChange={(event) => setToolDraft((current) => ({ ...current, base: event.target.value as Tool }))}><option value="brush">Brush</option><option value="eraser">Eraser</option><option value="box">Box</option><option value="lasso">Lasso</option><option value="region-grow">Region growth</option><option value="controlled-region-grow">Controlled region growth</option><option value="inspect">Inspect</option></select></label>
                {(toolDraft.base === "brush" || toolDraft.base === "eraser" || toolDraft.base === "region-grow" || toolDraft.base === "controlled-region-grow" || toolDraft.base === "inspect") && <label title={toolDraft.base === "region-grow" || toolDraft.base === "controlled-region-grow" ? "Maximum neighbor distance used while growing a connected region." : toolDraft.base === "inspect" ? "Maximum screen distance for selecting the nearest point." : "Screen-space radius affected by each brush sample."}><span>{toolDraft.base === "region-grow" || toolDraft.base === "controlled-region-grow" ? "Sensitivity" : toolDraft.base === "inspect" ? "Pick radius" : "Radius"} <strong>{toolDraft.radius}px</strong></span><input type="range" min="4" max="90" value={toolDraft.radius} onChange={(event) => setToolDraft((current) => ({ ...current, radius: Number(event.target.value) }))} /></label>}
                {(toolDraft.base === "box" || toolDraft.base === "lasso" || (toolDraft.base === "brush" || toolDraft.base === "eraser") && toolDraft.visibleOnly) && <label title="Maximum camera-depth difference from the point where the gesture starts."><span>{toolDraft.base === "brush" || toolDraft.base === "eraser" ? "Camera depth range" : "Depth separation"} <strong>{toolDraft.depthTolerance}%</strong></span><input type="range" min="1" max={toolDraft.base === "brush" || toolDraft.base === "eraser" ? "25" : "100"} value={toolDraft.depthTolerance} onChange={(event) => setToolDraft((current) => ({ ...current, depthTolerance: Number(event.target.value) }))} /></label>}
                {toolDraft.base === "box" && <div className="box-shape-control" title="Choose a rectangular or elliptical screen-space selection area"><span>Selection shape</span><div><button className={toolDraft.boxShape === "rectangle" ? "active" : ""} onClick={() => setToolDraft((current) => ({ ...current, boxShape: "rectangle" }))}>Rectangle</button><button className={toolDraft.boxShape === "ellipse" ? "active" : ""} onClick={() => setToolDraft((current) => ({ ...current, boxShape: "ellipse" }))}>Round</button></div></div>}
                {(toolDraft.base === "brush" || toolDraft.base === "eraser" || toolDraft.base === "lasso") && <label title="Minimum cursor travel between samples; lower values create a denser gesture."><span>Sampling distance <strong>{toolDraft.spacing}px</strong></span><input type="range" min="1" max="24" value={toolDraft.spacing} onChange={(event) => setToolDraft((current) => ({ ...current, spacing: Number(event.target.value) }))} /></label>}
                {(toolDraft.base === "region-grow" || toolDraft.base === "controlled-region-grow") && <label className="checkbox-line" title="Adapt the threshold to the average spacing of accepted points so isolated seeds do not flood dense regions."><input type="checkbox" checked={toolDraft.smoothGrowth} onChange={(event) => setToolDraft((current) => ({ ...current, smoothGrowth: event.target.checked }))} /><span>Smooth growth using average point spacing</span></label>}
                {(toolDraft.base === "region-grow" || toolDraft.base === "controlled-region-grow") && <label className="checkbox-line" title="Reject neighbors whose surface direction differs too much from the current region."><input type="checkbox" checked={toolDraft.normalAware} onChange={(event) => setToolDraft((current) => ({ ...current, normalAware: event.target.checked }))} /><span>Use surface normals</span></label>}
                {(toolDraft.base === "region-grow" || toolDraft.base === "controlled-region-grow") && toolDraft.normalAware && <label title="Largest allowed angular difference between neighboring surface normals."><span>Maximum normal angle <strong>{toolDraft.normalAngle}°</strong></span><input type="range" min="5" max="90" value={toolDraft.normalAngle} onChange={(event) => setToolDraft((current) => ({ ...current, normalAngle: Number(event.target.value) }))} /></label>}
                {(toolDraft.base === "brush" || toolDraft.base === "eraser" || toolDraft.base === "box" || toolDraft.base === "lasso") && <label className="checkbox-line" title="Keep edited points near the camera distance where the gesture begins."><input type="checkbox" checked={toolDraft.visibleOnly} onChange={(event) => setToolDraft((current) => ({ ...current, visibleOnly: event.target.checked }))} /><span>Match starting camera depth</span></label>}
                <label className="checkbox-line" title="A short right click centers the orbit on the nearest point; right-drag still pans."><input type="checkbox" checked={toolDraft.rightClickPivot} onChange={(event) => setToolDraft((current) => ({ ...current, rightClickPivot: event.target.checked }))} /><span>Right-click centers orbit</span></label>
              </div>
            </div>
            <div className="modal-actions"><button className="secondary" onClick={() => setShowToolBuilder(false)}>Cancel</button><button className="primary" onClick={editingToolId ? saveToolPreset : addToolPreset}>{editingToolId ? "Save changes" : "＋ Create preset"}</button></div>
          </div>
        </div>
      )}
    </main>
  );
}
