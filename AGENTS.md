# Canopy Development Instructions

These instructions apply to the entire repository.

## Language and product scope

- Keep source code, identifiers, comments, documentation, migrations, commit messages, and user-facing product copy in English.
- Treat PCD point clouds as the primary dataset item. Image annotation is a possible later adapter, not part of the current editor.
- Preserve the annotation workflow: `to_annotate` → `in_annotation` → `ready_for_review` → `reviewed`.
- Do not add role-based restrictions unless the product requirements change. Every authenticated workspace user may annotate and review.

## Data and collaboration

- D1 is the source of truth for datasets, files, labels, annotations, workflow state, presence, and audit history.
- R2 is the source of truth for uploaded point-cloud bytes. D1 stores searchable file metadata and the R2 object key.
- Never use browser storage as the authoritative store for annotations or workflow state.
- Attribute every write to the authenticated user and append a human-readable audit event.
- Preserve optimistic concurrency with the file `version`. Return HTTP 409 when a stale client attempts a write.
- Keep presence ephemeral: a user is online only while their heartbeat is recent.

## Database changes

- Define schema changes in `db/schema.ts`, generate a Drizzle migration, and inspect the resulting SQL.
- Add indexes only for real query paths and finish migration changes with `PRAGMA optimize` when indexes change.
- Keep each raw D1 prepared statement to exactly one SQL statement.

## Point-cloud editor

- Keep wheel zoom fixed. Default to right-drag pan and middle-drag rotate, while allowing users to remap the two mouse buttons as a device-local preference.
- Maintain the six deterministic camera presets and the visible XYZ orientation indicator.
- Keep the editor Z-up. The floor follows the lowest point; X and Y extend in both directions on the floor and Z extends positively upward.
- Keep labels in a flat color-coded list unless the product requirements explicitly reintroduce grouping.
- Preserve an independent local edit stack and cloud-version list for every open file when users switch between files.
- Keep demo point clouds completely unlabeled until a user assigns a label.
- Keep local reversible states separate from durable cloud versions, and always restore an old cloud version as a new version instead of mutating history.
- Keep Undo/Redo operations reversible and ensure autosave records the same logical edit shown in History.
- Parse untrusted uploads defensively. Bound preview point counts and reject unsupported PCD encodings with a clear message.
- Support both ASCII and standard interleaved binary PCD. Keep binary-compressed PCD explicitly unsupported until a bounded decompressor is added.
- Move heavy parsing, decimation, and spatial indexing to a Web Worker before raising the current 50,000-point preview ceiling.

## Quality bar

- Run the deployment build before handing off changes.
- Add focused tests for parsers, data validation, concurrency conflicts, and workflow transitions.
- Preserve keyboard accessibility and labels for icon-only controls.
- Do not commit credentials, local runtime state, uploaded datasets, or generated preview logs.
