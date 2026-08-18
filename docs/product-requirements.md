# Product Requirements

## Product objective

Canopy is a multi-user web application for manually labeling plant point clouds, managing multiple datasets, reviewing annotations, and later comparing semi-automatic labeling methods.

The attached brief also mentions image datasets. The current product interpretation is that PCD point clouds are the primary item type; a future adapter may add 2D images without changing dataset, class, review, or audit concepts.

## Primary workflows

1. An admin creates a dataset and uploads ASCII or standard binary PCD files, optionally paired with Segments.ai annotation JSON, into a folder structure.
2. An annotator opens a file, chooses a class, configures a tool, and labels points.
3. Every logical edit is saved automatically with author, timestamp, file version, and an audit event.
4. The item advances through `To annotate`, `In annotation`, `Ready for review`, and `Reviewed`; reviewed files are locked until an authorized reviewer or admin reopens them.
5. Admins manage datasets and users, reviewers control review outcomes, and annotators edit active files, send them to review, and may take back their own current submission.

## Editor requirements

- Render PCD data in a three-dimensional viewport.
- Wheel: zoom. Right mouse drag: screen-parallel pan. Middle mouse drag: rotate.
- Provide Top, Bottom, Left, Right, Front, and Back camera presets in an unfolded-cube layout.
- Use a Z-up scene. Place the floor at the lowest point, rotate it with the point cloud, draw X and Y in both signed directions, and draw Z positively upward from floor level.
- Inspect a point and show its coordinates, intensity, RGB value, and current class.
- Use the left mouse button for the selected annotation tool.
- Map visible tools to physical number-row keys 1–0 in toolbar order and map the default labels to Q, W, E, R, and T. Physical tool bindings remain consistent across keyboard layouts.
- Provide functional Brush, Box, Lasso, Region growth, and Inspect tools. Users can create and edit runtime presets, tune radius or sensitivity, depth separation, sampling distance, surface-normal tolerance, adaptive smooth growth, and visible-surface behavior, reorder visible presets directly on the toolbar, hide any preset, and delete custom presets. Smooth region growth caps connectivity using the rolling average spacing of accepted points so an isolated seed cannot flood a dense cloud.
- Show a brush-sized circular cursor over the viewport. Right-click cancels an in-progress Brush, Box, or Lasso operation without recording history.
- Support keyboard class shortcuts, Undo, Redo, autosave, and a Photoshop-style edit history.
- Show a flat list of fully color-filled classes in the right rail, with current tool controls and the collapsed item-based history below it.
- Default labels are None, Leaf, Stem, Root, and Petiole. The active label is highlighted in the list without a separate summary card.
- Keep navigation instructions, mouse-button mappings, and point-size/sensitivity settings in a collapsible controls menu. A minimal viewport guide reflects the current mappings and active tool. Control mappings can be saved locally and reset to defaults.
- Allow files to move between folders and within a folder by drag and drop. Support Ctrl/Cmd toggle selection and Shift range selection. Allow folders to be added, reordered, and assigned muted identifying colors. Files and folders can be renamed by double-clicking, and every row owns its download action.
- Show point details in a compact popover anchored to the selected point.
- A short right click makes the nearest point the current orbit pivot for every tool. Right-drag remains pan, and Shift+right-drag can be configured as an explicit pan override.
- Keep project browsing in a full-screen manager instead of permanently reserving a left rail. Accept external PCD drops across the entire application and import them into the dataset root.
- Store plants as containers of leaf, stem, root, and petiole parts. Users can hide, highlight, move, merge, and split parts; hidden points cannot be edited.
- Export each file as a ZIP containing the original PCD and Segments.ai-compatible annotation JSON. Export folders and full datasets as ZIP archives that preserve their folder structure.

## Collaboration and data integrity

- Multiple authenticated users can open the same item concurrently.
- Presence updates are near-real-time and expire automatically.
- Every write is attributed to a stable user identity.
- File versions provide optimistic conflict detection. Stale writes return a conflict instead of silently overwriting a collaborator.
- Local history exposes logical edit items and is preserved independently for each file while switching. A user can disable or restore an individual current-session item without removing the edits that follow it. The resulting snapshot is saved as a new durable file version; previous server versions remain immutable.
- Each intermediate selection step stores its resulting point set and can be restored directly. Restoring a completed selection step branches from the state before the original label assignment.
- Bundled demo files start with every point assigned to None.
- Audit history is append-only at the application level.
- Annotation and workflow state survives browsers and sessions.
- Folder nesting, file placement, names, ordering, workflow state, and Trash state survive browsers and sessions. Uploaded PCD bytes remain in R2 and can be reopened or downloaded after a reload.
- Every preview point retains its original source index so durable annotations do not depend on the current preview decimation stride.

## Experimental module

The assisted-labeling module will accept a dataset item, algorithm configuration, and model suggestion. Suggested annotations must remain distinguishable from accepted human annotations. Experiments need reproducible parameters, quality metrics, runtime measurements, and comparison across datasets and plant species.

## Current constraints

- The browser preview parses ASCII and standard interleaved binary PCD files and caps rendering at 50,000 sampled points.
- Binary-compressed PCD, streaming octrees, GPU picking, and model execution are follow-up work.
- The current collaboration transport uses polling and heartbeats. WebSockets or Durable Objects may replace it if lower latency becomes necessary.
