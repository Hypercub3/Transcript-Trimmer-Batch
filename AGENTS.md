# AGENTS.md — Transcript Trimmer Batch

Project guidance for AI coding agents working in this repository. Incorporates architecture invariants, UX conventions established through iterative development, release workflows, and future trajectory guardrails.

---

## 1. Project Overview

**Transcript Trimmer Batch** is a standalone **Electron + React 19 + TypeScript + Vite** desktop application and headless CLI (`--batch`) for Windows x64. It combines:

- **Local Silero VAD v5** (`onnxruntime-node` in a persistent `1–4` thread worker pool)
- **Bundled FFmpeg / FFprobe** for probing, PCM decoding, waveform peaks, and jump-cut audio export
- **Optional OpenRouter Speech-to-Text** (word timestamps, filler-word cutting, skip-VAD-silence STT, re-transcription, cost preflight)
- **Integrated Single-File Interactive Editor** (`FileEditorView.tsx`) embedded inside the batch app, maintaining `.ttrim` v1 compatibility with the sibling single-file [Transcript Trimmer](https://github.com/Hypercub3/Transcript-Trimmer) app and `.tbatch` v1 for full batch working sets

For detailed system diagrams, IPC channels, and file schemas, see `docs/ARCHITECTURE.md` and `docs/USER_GUIDE.md`.

---

## 2. Repository Map

| Path | Role |
| --- | --- |
| `src/shared/` | Pure, deterministic, unit-tested logic shared by Main and Renderer: `types.ts`, `timelineEngine.ts`, `queueTable.ts`, `shortcuts.ts`, `fileRename.ts`, `recentProjects.ts`. |
| `src/main/` | Electron main process (`main.ts`), typed context-isolated preload (`preload.ts`), batch orchestrator & checkpoints (`batchRunner.ts`), headless CLI (`cli.ts`), Silero VAD worker pool (`vadPool.ts`, `vadWorker.ts`), FFmpeg pipeline (`ffmpeg.ts`), OpenRouter STT client (`openrouter.ts`), `.ttrim`/`.tbatch` I/O (`projectFile.ts`), session autosave (`sessionStore.ts`), DPAPI/settings (`storage.ts`), and portable mode (`portable.ts`). |
| `src/renderer/` | React 19 UI (`App.tsx`, `styles.css`) and focused components in `src/renderer/components/` (`FileEditorView`, `WaveformCanvas`, `TranscriptWorkspace`, `VadControlsPanel`, `MiniTimelineCanvas`, `QueueContextMenu`, `RecentProjectsDropdown`, `RenameFileModal`, `BatchPhraseCutModal`, `ExportModal`, `SettingsModal`, `CliModal`, `ShortcutsModal`, `ConfirmModal`). |
| `launcher/Launcher.cs` | C# `.NET` wrapper compiled into `Transcript Trimmer Batch.exe` (GUI) and `ttrim-batch.exe` (synchronous console CLI). |
| `scripts/` | Build, FFmpeg staging, icon generation, and release packaging (`build-electron.mjs`, `build-launcher.mjs`, `prepare-ffmpeg.mjs`, `build-release.mjs`, `dev.mjs`). |
| `tests/` | Vitest unit test suites covering pure shared logic, CLI parsing, VAD overrides, re-transcription, renaming, recent projects, portable mode, and session storage. |
| `SYNC.md` | End-to-end repository maintenance, documentation audit, build, and GitHub Release workflow. |

---

## 3. Product & UX Principles

These conventions reflect explicit user decisions from prior iterations—preserve them when adding or modifying features:

1. **No UI Redundancy:** Avoid duplicate controls or overlapping interaction models.
   - The main queue uses **native desktop multi-select** (`Click`, `Ctrl/Shift-Click`, `Shift+Arrows`, `Ctrl+A`, `Delete`, `Esc`) + a **right-click context menu** (`QueueContextMenu.tsx`). Do **not** re-introduce row checkboxes or duplicate action buttons in the File Inspector or toolbar.
   - Queue filtering always searches **both filename/path and transcript contents** via a single input—no search-scope dropdown.
   - The GUI sidebar stays focused on the core **Trim & Export** flow (collapsible cards with 1-line collapsed summaries). Do not re-add the removed Workflow Mode selector card to the GUI sidebar (the headless CLI retains `trim-export`, `prep-ttrim`, and `export-ttrim`).
   - Keep toolbar controls concise (e.g., `Transcribe (N)` rather than `Transcribe All (N)`, `Recent` dropdown next to `Open` with visible path context).
   - Auto-dismiss single-file export dialogs after export completes.
2. **Delete All Leftovers:** Whenever removing or simplifying a feature, remove all dead state, props, `localStorage` keys, unused imports, and orphaned CSS rules in `styles.css`.
3. **Clear Main Page vs. Editor Scope:**
   - **Main Queue Page:** Multi-file batch operations (analyze VAD preview, transcribe/re-transcribe, apply/reset VAD presets, batch filler/phrase cutting, rename, audition, sortable/resizable table).
   - **Interactive Editor (`FileEditorView`):** Single-file deep editing (waveform/cut edges, transcript word deletion/typos, inline title rename, `Show File in Folder`, single-file export, Prev/Next filtered queue navigation).
   - Keep editor-only shortcuts and menu actions strictly scoped to the editor when intended for single-file editing.
4. **Keyboard & Modal Ergonomics:**
   - Register every new keyboard shortcut in `src/shared/shortcuts.ts` so `ShortcutsModal` (`?` / `Ctrl+/`) stays accurate and tested.
   - Keep `registerAccelerator: false` on Edit menu `Undo`/`Redo`/`Find` so native text inputs keep standard text editing.
   - Guard global shortcuts whenever a modal or text input is focused, and ensure `Esc` dismisses modals and context menus cleanly.
5. **Non-Destructive State & Baseline Reset:**
   - Operations like renaming, re-transcribing, or retrying failed items must preserve unaffected cached work (`ItemWorkState`: Silero VAD, waveforms, manual cuts, custom VAD).
   - Undoing or resetting edits back to baseline should restore the item's prior status cleanly rather than leaving it permanently stuck as `Edited`.
6. **Respect Question/Approval Boundaries:** When the user asks a design/feasibility question or asks for approval before editing, answer clearly without modifying files until confirmed.

---

## 4. Technical Invariants & Gotchas

- **Strict Electron Isolation:** Keep `contextIsolation: true` and `nodeIntegration: false`. Route all renderer ↔ main communication through typed methods in `src/main/preload.ts` (`window.batchApi`).
- **Pure Timeline Engine (`src/shared/timelineEngine.ts`):** All interval math, filler/word cutting, crossfade capping, and subtitle/transcript re-timing must stay pure, deterministic, and unit-tested.
- **Preventing Audio Clicks/Clipping on Word Deletion:**
  - Contiguous transcript word deletions must bridge internal pauses (`buildWordCutOverrides`) rather than splitting at short gaps.
  - `computeEffectiveKeptIntervals` prunes wordless orphan VAD padding/slivers adjacent to word/filler/search cuts.
  - `FileEditorView` playback in *Preview Edited* mode guards against empty timelines and skips cut boundaries proactively to avoid brief audio blips.
  - Note: Fixes to shared timeline/audio-cutting bugs may occasionally be requested as a backport prompt for the sibling single-file `Transcript-Trimmer` repository.
- **Per-File VAD Inheritance:** Files inherit Batch sidebar VAD by default (`hasCustomVad: false`); editing VAD inside the editor pins a protected `Custom VAD` override (`hasCustomVad: true`). Sidebar changes recompute only inheriting files.
- **Skip-Silence STT (`--trim-before-transcribe`):** Packs VAD-kept speech with 250 ms spacers before sending to OpenRouter and remaps returned word/segment timestamps back onto the original timeline. Preserve this coordinate mapping when touching STT code.
- **Disk File Renaming (`src/shared/fileRename.ts`, `batchRunner.ts`, `main.ts`):** Validates Windows filename rules, preserves extensions, blocks overwrites (allowing case-only renames), preserves cached `ItemWorkState`, and updates active `ttrim-media://` playback token mappings in place so playback isn't interrupted.
- **Portable Mode & Secrets:** Always resolve data/cache paths via `portable.ts` / `storage.ts` (never hardcode `%APPDATA%` or `%TEMP%`), and keep OpenRouter API keys encrypted via Electron `safeStorage` (Windows DPAPI).
- **Large Edit FFmpeg Batching:** `exportTrimmedAudio` batches edits with `> 65` kept intervals into intermediate WAV chunks and streams per-batch progress; maintain cancellation (`AbortSignal`) and temp-folder cleanup.

---

## 5. Development, Verification & Release Workflow

### Standard Verification (Run After Code Changes)
```powershell
npm run typecheck   # tsc --noEmit
npm test            # Vitest unit test suite (tests/*.test.ts)
npm run build       # esbuild Electron bundles + Vite renderer bundle
```

### Other Useful Scripts
- `npm run dev` — Launch Electron + Vite dev server
- `npm run build:launcher` — Recompile `Transcript Trimmer Batch.exe` & `ttrim-batch.exe`
- `npm run prepare:ffmpeg` — Stage static Windows x64 FFmpeg/FFprobe into gitignored `resources/bin/`
- `npm run dist:win` / `npm run dist:portable` — Build Windows release artifacts and `release/SHA256SUMS.txt`

### Sync & GitHub Releases (`SYNC.md`)
- When the user invokes `sync`, `sync vX.Y.Z`, or `sync --replace`, follow `SYNC.md` from start to finish.
- This repository uses **Release Mode A** (Local Build + `gh` Upload) with tag prefix `vX.Y.Z`, publishing the NSIS installer, single-file portable `.exe`, portable `.zip`, and `SHA256SUMS.txt`.
- Keep `README.md`, `docs/ARCHITECTURE.md`, and `docs/USER_GUIDE.md` updated whenever user-facing features, shortcuts, CLI flags, or defaults change.
- **Git hygiene:** Never commit `node_modules/`, `dist/`, `dist-electron/`, `release/`, `resources/bin/`, secrets, or ad-hoc backup `.zip` archives unless explicitly requested.

---

## 6. Future Trajectory & Architectural Guardrails

Keep these long-term directions in mind when making structural decisions:

1. **Product Direction — Human-in-the-Loop Batch Audio Studio:**
   - The app is optimized for medium-sized creator batches (podcasts, courses, voiceovers: ~10–100 files) where ~90% of work runs automatically in batch and outliers are rescued in the embedded editor, with full GUI ↔ CLI parity for automation.
   - Prefer clean extensions to VAD/timeline rules, OpenRouter STT workflows, batch multi-file ergonomics, and CLI parity over one-off UI clutter.
2. **Avoid Growing Monoliths:**
   - `src/renderer/App.tsx`, `src/main/batchRunner.ts`, `src/renderer/components/FileEditorView.tsx`, and `src/renderer/styles.css` are already large.
   - Put new pure logic in `src/shared/` with dedicated Vitest suites, and extract new UI features into focused components under `src/renderer/components/` rather than expanding monolithic files.
3. **Future macOS Portability:**
   - A future single-codebase macOS build has been discussed. Do **not** introduce new Windows-only assumptions into `src/shared/` or `src/renderer/`.
   - Keep platform-specific code isolated in `src/main/` (binary discovery in `ffmpeg.ts`, Explorer/Finder reveal, DPAPI/Keychain via `safeStorage`, portable path handling, and `Ctrl`/`Cmd` shortcut mapping) so adding a macOS `electron-builder` target, `.icns` icon, macOS FFmpeg binary, and re-enabling `darwin` `onnxruntime-node` binaries stays straightforward.
4. **Scaling & Pipeline Extensibility:**
   - If future work adds pluggable processing stages (e.g., local Whisper STT, audio denoising, LLM transcript cleanup/chaptering), refactor `BatchRunner.processItem()` into composable pipeline stages instead of duplicating imperative logic across `processItem`, `transcribeSingleItem`, and `loadItemForEditor`.
   - If future work targets very large archives (hundreds/thousands of files), move heavy per-file blobs (VAD arrays, waveform peaks, transcripts) out of in-memory snapshots and single gzipped `.tbatch` files into on-demand storage.
   - If video cutting or NLE timeline export (EDL/FCPXML/Resolve) is ever added, design it as a dedicated export/pipeline layer rather than overloading the audio-only `atrim`/`acrossfade` path.
