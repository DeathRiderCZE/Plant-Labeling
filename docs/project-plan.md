# Delivery Plan

## Phase 0 — Product foundation (current)

- Convert the brief into an English product specification and repository instructions.
- Establish the browser editor shell, distinct unlabeled demo point clouds, single-file ASCII/binary PCD loading, multi-select draggable file and folder management, Z-up perspective camera and floor controls, Brush/Box/Lasso labeling, inspection popovers, editable toolbar-ordered tool presets, per-file Undo/Redo state, autosave feedback, flat labels, workflow, compact local history, and fixed restorable cloud versions.
- Establish D1 schema, R2 uploads, authenticated attribution, presence, audit events, and optimistic concurrency.
- Produce a private hosted preview for stakeholder feedback.

Exit criterion: a reviewer can understand and exercise the complete intended workflow with a demo cloud and can upload a representative ASCII or standard binary PCD.

## Phase 1 — Production point-cloud core

- Persist nested folders, file placement, names, Trash, workflow state, and R2 content reads. Serialize annotation writes, make conflicts explicit, persist Undo/Redo snapshots, and preserve source-point indices across decimation. (Implemented foundation.)
- Move existing ASCII/binary PCD support into a Web Worker and add bounded binary-compressed PCD support.
- Add WebGL rendering, progressive chunk loading, octree spatial indexing, GPU picking, and visibility-aware painting.
- Complete Box and Lasso tools, brush presets, deterministic history replay, and conflict-reconciliation UI.
- Add upload jobs, file validation, quotas, and derived preview generation.

Exit criterion: representative production clouds remain interactive and annotations round-trip without point-index drift.

## Phase 2 — Dataset operations and review

- Build dataset administration, folder operations, filters, assignment views, class-tree editing, batch status changes, and cross-dataset comparison.
- Complete review diffing, rejection notes, reopen flow, progress reporting, exports, and deletion/retention rules.
- Add end-to-end tests for concurrent edits and workflow transitions.

Exit criterion: a research team can manage multiple plant datasets from upload through review and export.

## Phase 3 — Assisted-labeling experiments

- Define a versioned algorithm adapter and suggestion format.
- Record datasets, parameters, model versions, runtimes, metrics, and user acceptance/rejection.
- Compare experiments across species and datasets without mixing suggestions into ground truth.

Exit criterion: experiments are reproducible and their effect on annotation speed and quality can be measured.
