# Project Instructions

## Project Goal

Build a production-oriented collaborative spreadsheet application from scratch.

Technology direction:

- Vue 3
- TypeScript
- Vite
- Univer OSS only
- Yjs
- WebSocket / y-websocket
- Node.js collaboration server

Do not use Univer Pro or any commercial spreadsheet/collaboration SDK.

## Start From Zero

This repository is intentionally almost empty.

Before implementing business functionality:

1. Initialize a Vue 3 + TypeScript + Vite frontend in this repository.
2. Keep this `AGENTS.md` and the `docs/` directory.
3. Use the current stable ecosystem versions that are compatible with each other.
4. Do not introduce unnecessary frameworks or dependencies.
5. After the frontend skeleton works, follow `docs/collaborative-sheet-plan.md`.

## General Rules

- Follow TypeScript strict typing where practical.
- Avoid `any`.
- Keep Univer, Yjs, WebSocket, persistence, and Vue UI decoupled.
- Do not synchronize the whole workbook on every change.
- Do not put collaboration logic directly into Vue components.
- Do not implement custom timestamp-based conflict resolution.
- Do not use Luckysheet as the core of a new project.
- Do not use Handsontable or other commercial spreadsheet libraries.
- Do not use Univer Pro.
- Run typecheck and build after meaningful changes.
- Add linting if appropriate for the initialized project.
- Do not add Redis or a database before the local collaboration MVP works.

## Repository Layout

This repository uses npm workspaces:

- `apps/web`: Vue, Univer, and browser-side Yjs.
- `apps/api`: Express HTTP API.
- `apps/collaboration`: Yjs WebSocket collaboration service.
- `packages/auth`: shared server authentication and authorization.
- `packages/database`: MySQL 8 connection, SQL migrations, and migration runner.
- `packages/documents`: document and member domain service.
- `packages/collaboration-core`: collaboration persistence and room lifecycle.
- `packages/shared`: stable cross-runtime protocols.

Do not move application code back into root-level `src/` or `server/` directories. Do not import one
application's internal source from another application; extract reusable production code into `packages/`.

## Main Design Document

Read this file completely before implementation:

`docs/collaborative-sheet-plan.md`

Read the current roadmap and technology decisions before starting a new stage:

`docs/development-roadmap.md`
