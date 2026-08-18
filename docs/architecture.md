# Architecture

## System shape

Canopy is a Node.js-compatible, server-rendered React application deployed as a Cloudflare Worker. The browser owns transient camera and tool state. Durable product data remains on the platform.

```text
Browser editor
  ├─ Canvas point renderer and bounded ASCII/binary PCD parser
  ├─ Perspective camera, configurable navigation, tools, and temporary stroke state
  ├─ Per-file local workspaces for Undo/Redo continuity while switching
  ├─ Stable source-point indices across bounded preview decimation
  └─ Serialized autosave, visible conflict handling, and presence polling
          │
          ▼
React server routes / Worker
  ├─ Authenticated-user attribution
  ├─ Validation and optimistic version checks
  ├─ Annotation, dataset creation/rename, presence, and upload APIs
  └─ Audit-event creation
          │
          ├─ D1: datasets, nested folders, files, labels, annotations, presence, audit
          └─ R2: authoritative original PCD bytes and future derived artifacts
```

## Collaboration model

Each point-cloud file owns a monotonically increasing `version`. The client serializes writes per file and includes the expected version with every annotation or workflow write. D1 stores the annotation, version increment, and audit record as one batch. A mismatch returns HTTP 409 and the editor keeps the affected edit local while presenting an explicit reload choice; it never silently retries against a version it has not read.

The browser keeps a transient workspace cache per open file so switching files does not discard local history, assignments, cloud-version previews, or concurrency versions. D1 remains authoritative across sessions. Only device-level navigation preferences are stored in browser storage.

Presence uses an upserted `(file_id, user_id)` record. A collaborator is considered online only when `last_seen_at` is less than 60 seconds old. This design is intentionally simple and can move to a stateful real-time coordinator later.

## Annotation representation

The current slice records a logical edit as a class ID plus a JSON array of stable source-point indices. A restored, Undo, Redo, or independently disabled history item is stored as a full assignment snapshot under the reserved `__snapshot__` operation. Disabling one current-session item rebuilds the result from the base state and every other enabled item, so later edits remain applied.

Interchange files follow the Segments.ai point-cloud segmentation format 0.1: `annotations` describes objects and `point_annotations` maps every source point to an object ID, with `0` reserved for unlabeled points. The `canopy` extension adds class colors and a durable plant-to-part hierarchy. Plant instances and parts are normalized in D1 for collaborative editing; export reconstructs the portable JSON representation and packages it beside the original PCD.

Before production-scale clouds, replace large index arrays with compressed runs, chunk masks, or spatial segments, and perform picking through an octree.

Nested folders use an adjacency-list model in D1. Files reference a nullable folder ID; both files and folders use soft deletion for Trash. R2 object keys never act as user-facing identities, and authenticated content reads resolve a file ID through D1 before accessing stored bytes. Uploads become project files only after both their R2 object and D1 metadata are stored successfully; failed uploads are not retained as local-only files.

## Security boundaries

- Hosting provides authenticated user headers; API routes reject anonymous production writes.
- Local preview identity is permitted only for `localhost` and `127.0.0.1`.
- Authorization is enforced server-side. Admin, reviewer, and annotator permissions are checked again in every write route; hiding buttons is never the security boundary.
- Reviewed files reject annotation and plant-hierarchy writes until an authorized reviewer or admin reopens them.
- Uploads are restricted by extension, parsed defensively, and stored outside D1. Production work should also add quotas and decompression limits before accepting binary-compressed PCD.

## Scaling path

1. Move parsing and decimation into a Web Worker.
2. Move ASCII and binary PCD parsing into a Web Worker and add bounded binary-compressed support.
3. Replace the Canvas projection renderer with WebGL and GPU picking.
4. Build an octree/chunk format for progressive R2 streaming.
5. Compact annotation selections and add server-side merge/rebase support.
6. Introduce a model-run service and reproducible experiment records.
