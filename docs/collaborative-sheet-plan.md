# Collaborative Spreadsheet Plan — Zero Start

## 1. Goal

Create a collaborative web spreadsheet from scratch, similar in interaction style to Tencent Docs / Feishu Sheets.

Core stack:

- Vue 3
- TypeScript
- Vite
- Univer OSS
- Yjs
- y-websocket or a compatible Yjs WebSocket provider
- Node.js + TypeScript collaboration server

All core dependencies must be open-source and suitable for private production deployment.

Do not use Univer Pro.

---

## 2. Target Architecture

Frontend:

Vue 3
↓
Univer OSS
↓
UniverYjsAdapter
↓
Y.Doc
↓
WebSocket Provider

Backend:

Node.js Collaboration Server
↓
Room / Y.Doc lifecycle
↓
Future Redis Pub/Sub
↓
Future Persistence

Responsibilities:

- Vue: application UI and routing.
- Univer OSS: spreadsheet UI, workbook, sheets, cells, formulas and formatting.
- UniverYjsAdapter: converts local Univer mutations into Yjs updates and applies Yjs changes back into Univer.
- Yjs: CRDT collaborative state.
- Awareness: online users, current sheet and selections.
- WebSocket: real-time synchronization.
- Server: room lifecycle, authentication hooks, persistence hooks and future horizontal scaling.

---

# 3. Development Phases

## Step 0 — Initialize the Project

This repository starts almost empty.

Initialize the frontend directly in the current repository.

Required stack:

- Vue 3
- TypeScript
- Vite

Do not delete:

- `AGENTS.md`
- `docs/`

Before creating files:

1. Inspect the directory.
2. Determine the safest current Vue/Vite initialization approach.
3. Initialize the frontend in-place.
4. Keep the repository simple.
5. Do not add UI frameworks unless required.
6. Do not add Pinia unless there is an actual need.
7. Do not add backend frameworks in this step.

After initialization:

- run dependency installation
- run typecheck if available
- run build
- verify the default application starts

Expected project shape can be similar to:

```text
project/
├── AGENTS.md
├── docs/
│   └── collaborative-sheet-plan.md
├── package.json
├── vite.config.ts
├── tsconfig.json
├── index.html
└── src/
    ├── main.ts
    ├── App.vue
    └── ...
```

Do not force this exact shape if the current official Vue scaffold differs.

---

## Step 1 — Install and Verify Univer OSS

After the base Vue application works:

1. Determine the current official Univer OSS packages required for a spreadsheet.
2. Use only open-source Univer packages.
3. Do not install Univer Pro packages.
4. Verify package licenses if a package is unclear.
5. Implement a standalone spreadsheet page first.

Create a route/page such as:

`/collaborative-sheet/demo`

The page should initially work without Yjs.

Minimum standalone spreadsheet capabilities:

- create workbook
- create sheet
- edit cells
- formulas
- basic formatting
- rows and columns

Do not implement collaboration yet.

After implementation:

- typecheck
- build
- manually verify the page

---

## Step 2 — Establish Feature Structure

Before adding collaboration, organize the feature cleanly.

Suggested structure:

```text
src/
└── features/
    └── collaborative-sheet/
        ├── components/
        ├── adapters/
        ├── collaboration/
        ├── composables/
        ├── types/
        └── utils/
```

Adjust to the generated project conventions if needed.

Do not place all logic in `CollaborativeSheet.vue`.

---

## Step 3 — Introduce Yjs Locally

Install Yjs.

Do not connect WebSocket yet.

Create a local collaborative data model.

Suggested Y.Doc logical structure:

```text
Y.Doc
├── workbookMeta
├── sheets
└── sheetOrder
```

Each sheet:

```text
sheet
├── meta
├── cells
├── rows
├── columns
├── merges
└── config
```

Cells must be sparse.

Use keys such as:

```text
0:0
0:1
10:5
```

Do not allocate a huge 2D matrix.

Possible type:

```ts
interface CollaborativeCellData {
  value?: unknown
  formula?: string
  style?: Record<string, unknown>
}
```

The real fields must match current Univer OSS data structures.

Do not invent incompatible data shapes.

---

## Step 4 — Implement UniverYjsAdapter

Create:

`UniverYjsAdapter`

This is the key abstraction.

Responsibility:

```text
Univer
⇅
Yjs
```

Vue components must not directly manipulate Y.Map/Y.Array/Y.Doc across the page.

Local flow:

```text
User edits cell
↓
Univer command/mutation
↓
UniverYjsAdapter
↓
Yjs transaction
↓
Y.Map
```

Remote/local-Yjs flow:

```text
Yjs observer
↓
UniverYjsAdapter
↓
Univer API/command
↓
Spreadsheet UI
```

Prevent event loops.

Prefer transaction origins such as:

```ts
const LOCAL_ORIGIN = Symbol('univer-local')

ydoc.transact(() => {
  // update shared state
}, LOCAL_ORIGIN)
```

If current Univer APIs provide a cleaner source/origin mechanism, use them.

First supported operations:

1. cell value modification
2. formula modification
3. batch paste
4. batch delete

Do not synchronize the entire workbook snapshot for every edit.

---

## Step 5 — Add WebSocket Collaboration

Only after local Univer ⇄ Yjs synchronization works.

Add:

- Yjs WebSocket provider
- Node.js + TypeScript collaboration server

If appropriate, use `y-websocket` initially.

Route example:

```text
/collaborative-sheet/:documentId
```

Room mapping:

```text
sheet:{documentId}
```

Examples:

```text
/collaborative-sheet/demo
→ sheet:demo

/collaborative-sheet/demo2
→ sheet:demo2
```

Rooms must be isolated.

Test:

- two tabs with same documentId synchronize
- different documentIds do not synchronize

---

## Step 6 — Awareness

Add Yjs Awareness.

Example user type:

```ts
interface CollaborationUser {
  id: string
  name: string
  color: string
}
```

Synchronize temporary presence:

- user
- selectedSheetId
- selection

Later:

- cursor
- editingCell

Awareness data must not be persisted.

Show:

- online users
- connection state

Optional:

- user A editing A1
- user B selecting B2:D5

---

## Step 7 — Reliability

Handle:

- WebSocket connected
- disconnected
- reconnecting
- temporary offline editing
- reconnection convergence
- page teardown
- duplicate listener prevention
- repeated route entry
- batch operations

On Vue unmount:

- dispose Univer listeners
- dispose Yjs observers
- destroy WebSocket provider
- clean Awareness listeners
- destroy/detach feature resources

One operation must never be sent twice because the page was entered more than once.

---

# 4. Yjs Data Rules

Forbidden:

```text
cell edit
→ get entire workbook snapshot
→ JSON.stringify
→ broadcast whole workbook
```

Required:

- fine-grained updates
- sparse data
- Yjs transactions for batches
- CRDT convergence

For a large paste:

```ts
ydoc.transact(() => {
  // update all affected cells
})
```

Do not manually send one WebSocket message per cell.

---

# 5. Conflict Requirements

## Case A

A edits A1.

B edits B1.

Both changes must remain.

## Case B

A and B edit A1 concurrently.

All clients must eventually converge to the same state.

Do not create a custom timestamp LWW algorithm.

## Case C

A goes offline and edits A1/A2/A3.

B remains online and edits B1/B2.

When A reconnects, all independent changes must converge.

---

# 6. Undo / Redo

Do not blindly combine Univer's local undo stack with Yjs.

Analyze:

- Univer Undo/Redo
- Y.UndoManager
- transaction origins

Goal:

A user's undo should not accidentally undo another user's operation.

If a fully correct implementation is deferred:

- document the limitation
- disable or constrain problematic behavior if necessary
- provide the next implementation step

Never hide an inconsistency.

---

# 7. Backend Design

Start simple.

Suggested future server directory:

```text
server/
├── src/
└── package.json
```

Node.js + TypeScript.

First version responsibilities:

- WebSocket connections
- document rooms
- Y.Doc lifecycle
- Awareness
- disconnect/reconnect

Keep extension points for:

- JWT auth
- permission checks
- persistence
- Redis Pub/Sub

Do not couple the server to Univer.

The server only understands collaboration documents and updates.

---

# 8. Permission Model

Reserve:

```ts
type CollaborationPermission = 'owner' | 'editor' | 'viewer'
```

Future handshake:

```text
wss://host/collaboration?documentId=123&token=xxx
```

Server validates:

```text
token
↓
user
↓
document permission
↓
allow / reject
```

`viewer` must not be enforced only by disabled frontend UI.

Server-side enforcement is required before production.

---

# 9. Persistence

Do not implement persistence until the collaboration MVP works.

Define an abstraction first:

```ts
interface CollaborationPersistence {
  load(documentId: string): Promise<unknown>
  save(documentId: string, update: Uint8Array): Promise<void>
}
```

Future model:

```text
Y.Doc in memory
↓
incremental updates
↓
debounced/batched persistence
↓
database
```

Later add:

- snapshot
- incremental updates
- compaction

Do not write to SQL on every keystroke.

---

# 10. Multi-instance / Redis

Production may run multiple collaboration pods.

Do not assume one document always stays in one Node process.

Reserve:

```ts
interface CollaborationBus {
  publish(...): Promise<void>
  subscribe(...): Promise<() => void>
}
```

Initial:

`InMemoryCollaborationBus`

Future:

`RedisCollaborationBus`

Do not add Redis before the basic two-browser collaboration test passes.

---

# 11. Performance

Design for:

- 10,000+ active cells
- large paste ranges
- 20–50 concurrent users
- frequent edits
- temporary offline mode

Avoid:

- deep-watching whole workbook
- serializing whole workbook per edit
- huge Vue reactive structures for collaborative state
- unnecessary nested Y.Map per cell
- one database write per keypress

Evaluate whether:

```text
Y.Map<string, CellData>
```

is preferable to one Y.Map per cell.

Prefer low overhead and clear incremental updates.

---

# 12. Explicitly Forbidden

Do not:

1. Use Univer Pro.
2. Use commercial collaboration SDKs.
3. Use Handsontable.
4. Build the new project around Luckysheet.
5. Synchronize entire workbook for every change.
6. Use timestamps as a homemade CRDT.
7. Put all Yjs code into a Vue component.
8. Deep-watch the whole workbook.
9. Poll the whole workbook with setInterval.
10. Use SQL as a real-time event bus.
11. Add Redis/database before MVP collaboration works.
12. Silence type errors using widespread `as any`.
13. Upgrade unrelated packages for convenience.

---

# 13. Verification

After meaningful changes run, as available:

```text
typecheck
lint
build
test
```

For collaboration MVP manually verify:

1. Tab A opens `/collaborative-sheet/demo`
2. Tab B opens `/collaborative-sheet/demo`
3. Editing A updates B
4. Editing B updates A
5. `/collaborative-sheet/demo2` remains isolated
6. Close/reopen one tab and state converges
7. Temporarily disconnect one client, edit, reconnect, verify convergence

---

# 14. Codex Working Style

Before implementing each step:

1. Explain what you are about to do.
2. Name the files you expect to add/change.
3. Explain key design decisions briefly.

Then implement.

After implementation:

1. run verification commands
2. fix root causes of errors
3. summarize changed files
4. state what is working
5. state any known limitations

Do not ask the user to provide information that can be determined from the repository.

---

# 15. Current Instruction

Start from **Step 0 only**.

The repository is intentionally almost empty.

Do the following now:

1. Inspect the current directory.
2. Keep `AGENTS.md` and `docs/collaborative-sheet-plan.md`.
3. Initialize a Vue 3 + TypeScript + Vite application in the current repository.
4. Use a clean, minimal structure.
5. Do not install Univer or Yjs yet.
6. Run the project's typecheck/build commands.
7. Confirm the base Vue application builds correctly.
8. Summarize what was created.

After Step 0 succeeds, stop and report the result before proceeding to Step 1.
