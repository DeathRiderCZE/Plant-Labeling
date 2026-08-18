# Canopy

Canopy is a collaborative browser application for labeling plant point clouds. It combines a PCD-aware annotation workspace with dataset management, flat color labels, review workflow, local and cloud history, and a foundation for assisted-labeling experiments.

## Current vertical slice

- Interactive point-cloud viewport with zoom, pan, rotation, six camera presets, and XYZ orientation.
- ASCII and standard binary PCD loading with bounded client-side preview rendering and R2-backed uploads.
- Brush, Eraser, Box, Lasso, Region growth, and point-inspection interactions; editable runtime tool presets; toolbar reordering; class shortcuts; Undo/Redo; autosave feedback; and workflow status.
- Multi-select file trees with muted folder colors, inline renaming, drag-and-drop organization, and per-item downloads.
- A full-screen project manager with whole-page PCD drop import, paired annotation import, dataset ZIP export, and individual PCD-plus-annotation ZIP export.
- Durable plant-instance and plant-part hierarchy with visibility controls, boundary highlighting, moving, merging, and splitting.
- A Z-up scene with a point-cloud-aligned floor, signed X/Y axes, positive Z axis, and six camera presets.
- D1-backed datasets, file metadata, annotations, plant hierarchy, presence, optimistic concurrency, and immutable audit events.
- R2-backed point-cloud upload endpoint.
- Identity attribution from the hosting platform's authenticated-user headers.

## Local development

Requirements: Node.js 22.13 or newer. Docker is not required.

```bash
npm install
npm run dev
```

The application uses local Cloudflare-compatible bindings declared in `.openai/hosting.json`. Apply every migration listed in `drizzle/meta/_journal.json`, in order, to the local D1 database before testing persisted edits. Hosted releases apply the same migration sequence automatically.

```bash
npm run build
npm run lint
```

## Annotation interchange

Canopy exports one `<point-cloud>.annotations.json` file next to each PCD. The JSON follows the Segments.ai point-cloud segmentation layout with `format_version: "0.1"`, an `annotations` object list, and a `point_annotations` array in the exact source-point order. Object ID `0` means unlabeled.

The optional `canopy` extension stores class metadata and the plant â†’ part hierarchy. Each part references the Segments.ai annotation object that owns its points. Import accepts the same format and rejects files whose `point_annotations` length does not match the authoritative point count declared by the PCD.

To import paired data, upload or drop a PCD together with a JSON file that shares its base name, for example `plant_014.pcd` and `plant_014.annotations.json`. Dataset and folder downloads preserve the folder tree and include both files for every point cloud.

## Documentation

- [Product requirements](docs/product-requirements.md)
- [Architecture](docs/architecture.md)
- [Delivery plan](docs/project-plan.md)
- [AI development instructions](AGENTS.md)

