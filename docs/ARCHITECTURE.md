# Transcript Trimmer Batch — Architecture & Developer Guide

This document describes the internal architecture, batch processing pipelines, worker pool, embedded interactive editor, IPC contract, file formats (`.ttrim` & `.tbatch`), headless CLI, and build/test tooling for **Transcript Trimmer Batch**.

---

## 1. System Architecture Overview

Transcript Trimmer Batch is an **Electron + React + TypeScript** Windows batch desktop application and headless CLI structured around strict context isolation (`contextIsolation: true`, `nodeIntegration: false`), a reusable **Silero VAD v5 ONNX Worker Pool**, an orchestrating **`BatchRunner`** with per-file checkpoints, an integrated single-file **Interactive Editor**, and a shared pure-TypeScript **Timeline Engine**.

```mermaid
flowchart LR
    subgraph Renderer["Renderer Process (React 19 + Vite)"]
        App["App.tsx\n(Batch Queue, Sidebar Config, Preflight Cost,\nSortable/Resizable Table, File Inspector)"]
        MiniTL["MiniTimelineCanvas.tsx\n(Per-File Cut & Filler Preview)"]
        Editor["FileEditorView.tsx\n(Full Interactive Editor, Prev/Next Queue Nav,\n60fps RAF Playback, Undo/Redo, Hotkeys)"]
        EditorSub["WaveformCanvas, VadControlsPanel,\nTranscriptWorkspace, ExportModal, ShortcutsModal"]
        Modals["SettingsModal & CliModal"]
        AudioEl["HTMLAudioElement"]
    end

    subgraph Shared["Shared Pure Logic (src/shared/)"]
        Engine["timelineEngine.ts\n(Intervals, Fillers, Remapping, Output Paths,\nSRT/VTT/TXT/JSON, CLI Preview)"]
        QueueTbl["queueTable.ts\n(Natural Sort & Column Width Clamping)"]
        Shortcuts["shortcuts.ts\n(Shortcut Registry, Search, Smart Skip Math)"]
        Types["types.ts\n(Batch & Editor Models, Presets, Schemas)"]
    end

    Preload["preload.ts\n(contextBridge -> window.batchApi)"]

    subgraph Main["Main Process (Electron / Node 20)"]
        IPC["main.ts\n(IPC Handlers, Menu, Window, Headless CLI Dispatch)"]
        CLI["cli.ts\n(Headless --batch Argument Parser & Runner)"]
        Runner["batchRunner.ts\n(Recursive Scan, Queue Orchestrator,\nWork-State Checkpoints, Editor Hydration)"]
        Portable["portable.ts\n(Portable Mode & Local Data Paths)"]
        Proto["ttrim-media:// Protocol\n(HTTP 206 Byte-Range Stream)"]
        FFmpeg["ffmpeg.ts\n(Probe, Decode, Peaks, Slice, Export)"]
        OR["openrouter.ts\n(Catalog, Chunking, Retry/Backoff STT, Parse)"]
        Proj["projectFile.ts\n(.ttrim v1 & .tbatch v1 Gzip I/O)"]
        Sess["sessionStore.ts\n(Autosave & Startup Session Recovery)"]
        Store["storage.ts\n(DPAPI safeStorage, Settings, Secrets)"]
    end

    Pool["vadPool.ts + vadWorker.ts\n(Persistent Pool of 1-4 CPU Worker Threads\nonnxruntime-node Silero VAD v5)"]
    Bin["Bundled / System FFmpeg & FFprobe"]
    API["OpenRouter API\n(/api/v1/audio/transcriptions)"]

    App --> MiniTL & Editor & Modals
    Editor --> EditorSub & AudioEl
    App & Editor --> Engine & QueueTbl & Shortcuts
    App & Editor <--> Preload
    Preload <--> IPC
    AudioEl -- "ttrim-media://media/<token>" --> Proto
    IPC --> CLI & Runner & Portable & FFmpeg & OR & Proj & Sess & Store
    CLI --> Runner
    Runner --> Pool & FFmpeg & OR & Proj & Engine
    FFmpeg --> Bin
    OR --> API
    OR --> FFmpeg
```

---

## 2. Repository Structure

| Path | Responsibility |
| --- | --- |
| `src/shared/types.ts` | Canonical TypeScript interfaces for both batch and interactive editing (`VadConfig`, `ManualOverride`, `WordToken`, `TranscriptData`, `VadAnalysisData`, `WaveformData`, `ProjectFileData`, `BatchJobConfig`, `BatchFileItem`, `BatchProjectFileData`, `PreviousBatchSessionData`, `EditorSessionPayload`, `EditorSavePatch`, `AppSettings`), built-in VAD presets, default filler words, and default batch configuration. |
| `src/shared/timelineEngine.ts` | Deterministic, pure-function timeline math shared by Main (batch/single export & filler cutting) and Renderer (live editor preview & CLI command preview). Includes `buildFillerWordOverrides`, `resolveBatchOutputPath`, and `buildCliCommandPreview`. |
| `src/shared/queueTable.ts` | Natural numeric filename comparison (`Intl.Collator`), tri-state sort cycling (`asc` → `desc` → queue order), status priority ranking, and queue column width clamping/sanitization. |
| `src/shared/fileRename.ts` | Windows filename validation, extension preservation, case-only rename handling, and safe rename path resolution shared by queue and editor rename workflows. |
| `src/shared/recentProjects.ts` | Case- and slash-insensitive deduplication, 15-entry capping, removal, and sanitization for the recent `.tbatch` projects list. |
| `src/shared/shortcuts.ts` | Centralized keyboard shortcut registry (`KEYBOARD_SHORTCUTS`), category/synonym search filtering (`filterShortcuts`), playback rate constants, segment jumping (`findPreviousKeptSegmentTime` / `findNextKeptSegmentTime`), and Preview-Edited-aware skip calculation (`computeSkipTargetTime`). |
| `src/shared/editorContext.ts` | Pure context-menu hit-testing, word selection, scoped manual-override clearing, filler-candidate, range-bound, and zoom-viewport helpers for the interactive editor (`findIntervalAtTime`, `isTimeInsideRange`, `resolveWordContextSelection`, `findMatchingWordOccurrences`, `getSelectableWordIds`, `buildFillerPhraseCandidate`, `computeZoomViewportForRange`, `computeUpdatedRangeSelection`, `countManualOverridesInRange`, `clearManualOverridesInRange`). |
| `src/main/main.ts` | Electron lifecycle, Portable Mode initialization, headless `--batch` / `--help` CLI branch (exits without creating a window), BrowserWindow setup, native application menu, `ttrim-media://` byte-range protocol handler, startup file/folder/`.tbatch` loading, and all `ipcMain.handle` endpoints. |
| `src/main/batchRunner.ts` | Core batch orchestrator (`BatchRunner`) and recursive file scanner (`scanInputPaths`). Manages parallel worker loops (`1–4`), pause/resume/cancel via `AbortController`, in-memory `ItemWorkState` checkpoints, per-file Custom VAD inheritance/overrides, interactive editor hydration (`loadItemForEditor`) and persistence (`saveEditorState`), `transcribeAll`, `.ttrim` prep/export pipelines, and session export/restore. |
| `src/main/vadPool.ts` | Persistent `VadWorkerPool` managing `1–4` reusable Node `worker_threads` (resolving `app.asar.unpacked` automatically) so Silero ONNX sessions initialize once per worker instead of once per file, with `AbortSignal` job cancellation. |
| `src/main/vadWorker.ts` | Long-lived worker thread script loading `resources/models/silero_vad.onnx` via `onnxruntime-node` on CPU and handling multiple sequential `{ type: 'run' }` inference jobs. |
| `src/main/cli.ts` | Headless CLI parser (`parseBatchCliArgs`) and executor (`runHeadlessBatchCli`) supporting all `--batch` flags, built-in and saved custom VAD presets, and DPAPI/env/flag API key resolution. |
| `src/main/portable.ts` | Detects Portable Mode (`PORTABLE_EXECUTABLE_DIR`, sibling `portable.flag`, `--portable`, `TRANSCRIPT_TRIMMER_BATCH_PORTABLE=1|true`, or `TRANSCRIPT_TRIMMER_PORTABLE=1`) before `app.whenReady()` and redirects `userData`, `sessionData`, `logs`, and temp caches into a local data folder with read-only media fallback. |
| `src/main/preload.ts` | Context-isolated `contextBridge` exposing typed `window.batchApi` (`BatchElectronApi`) methods and batch/editor/menu event subscriptions. |
| `src/main/ffmpeg.ts` | FFmpeg/FFprobe discovery (bundled `resources/bin/` first), media probing, on-demand editor playback caching (`ensurePlaybackFile`) with LRU/age eviction (`prunePlaybackCache`), 16 kHz mono Float32 PCM decoding, waveform peak generation, STT audio chunking, and single-pass / batched `filter_complex` audio export — all supporting `AbortSignal` cancellation. |
| `src/main/openrouter.ts` | Live STT model catalog fetching & capability/pricing inference, VAD-guided silence-boundary chunk planning, multipart/JSON audio upload with automatic fallback, exponential-backoff retries (`408`/`429`/`5xx`/network/timeout) honoring `Retry-After`, response parsing, and proportional word timing interpolation. |
| `src/main/projectFile.ts` | Async gzip-compressed JSON persistence for single-file `.ttrim` v1 projects (100% compatible with **Transcript Trimmer**) and full batch `.tbatch` / `.ttrim-batch` v1 project archives with atomic temp-file writes. |
| `src/main/sessionStore.ts` | Automatic working-session persistence (`last-batch-session.json.gz` + lightweight `last-batch-session-meta.json`) with atomic async & synchronous (`beforeunload`) writes and startup missing-file detection. |
| `src/main/storage.ts` | User preferences (`settings.json`), Windows DPAPI-encrypted OpenRouter API key (`secrets.json`), active portable storage metadata, and session-store wrappers. |
| `src/renderer/App.tsx` | Top-level Batch Queue UI: streamlined collapsible Batch VAD, OpenRouter STT & output sidebar, live preflight cost telemetry, native multi-select sortable/resizable queue table, unified filename + transcript search with highlighted snippets, selection-aware File Inspector with mini cut-map & quick audio audition, Recent projects dropdown, previous-session restore prompt, `.tbatch` save/open, drag-and-drop, and switching into `FileEditorView`. |
| `src/renderer/components/QueueContextMenu.tsx` | Right-click context menu consolidating single- and multi-file queue actions (Open in Editor, Run/Export, Export Selected, Analyze VAD Preview, Transcribe / Re-transcribe, Export Transcripts, Apply VAD Preset, Reset Custom VAD, Clear Manual Overrides, Cut Filler Words, Find & Cut Phrase, Rename File, Reset Status, Show in Explorer, Remove). |
| `src/renderer/components/BatchExportModal.tsx` | Focused modal for exporting selected queue items as **Audio + Transcripts** or **Transcripts Only** (Edited & Re-timed or Original Timeline) with per-export format, loudness, folder, naming pattern, and collision overrides without modifying saved sidebar defaults. |
| `src/renderer/components/RecentProjectsDropdown.tsx` | Toolbar dropdown next to **Open** showing up to 15 recently opened or saved `.tbatch` projects with active status, file counts, timestamps, wrapped folder paths, and one-click removal for missing entries. |
| `src/renderer/components/RenameFileModal.tsx` | Wide theme-matched file rename modal with docked extension suffix used from both the queue (`F2` / context menu) and the interactive editor (pen icon / `Shift+F2` / `F2` with no word selected). |
| `src/renderer/components/BatchPhraseCutModal.tsx` | Modal for finding and bulk-cutting matching words or phrases across multiple transcribed files in the queue. |
| `src/renderer/components/FileEditorView.tsx` | Full integrated single-file editor (waveform, VAD sidebar with Batch inheritance banner, 3-mode transcript workspace, context-aware right-click menu, 60 fps RAF skip-cuts playback, 60-step Undo/Redo, re-transcription, file rename & Explorer reveal, single-file Export & Save `.ttrim`, Prev/Next queue navigation, and complete keyboard shortcuts). |
| `src/renderer/components/EditorContextMenu.tsx` | Context-aware right-click menu for the interactive editor covering transcript words/selections, pause chips, waveform segments/cuts/ranges, transcript view/copy controls, and file actions. |
| `src/renderer/components/MiniTimelineCanvas.tsx` | High-DPI per-file cut-map bar in the File Inspector showing kept segments (green), cut regions (rose/red), and auto/manual filler cuts (amber), or a progress bar prior to VAD completion. |
| `src/renderer/components/WaveformCanvas.tsx` | Dual HTML5 canvases (main waveform + VAD overlay + threshold lines + draggable edges + Shift-drag selection, and minimap pan bar) plus transport, zoom, and mute/volume controls. |
| `src/renderer/components/VadControlsPanel.tsx` | Editor VAD sidebar with the **Inheriting Batch VAD / Custom VAD Override** banner (`Reset to Batch` & `Apply to Batch`), granular sliders, built-in/custom preset management, transcript word-gap toggle, and live trim metrics. |
| `src/renderer/components/TranscriptWorkspace.tsx` | OpenRouter STT toolbar, 3 view modes (`inline`, `clean`, `diff`) with `Show cuts / Hide cuts` strikethrough toggle, word drag/Shift selection, search + bulk cut, filler drawer, inline typo editor, and karaoke auto-scroll. |
| `src/renderer/components/ExportModal.tsx` | Single-file export modal inside the editor supporting both **Audio + Transcripts** (format, bitrate, crossfade, LUFS, re-timed transcripts) and **Transcripts Only** (Edited & Re-timed or Original Timeline, skipping FFmpeg), progress bar, configurable **auto-close on completion** toggle with inline output summary / Explorer reveal, and persisted preferences. |
| `src/renderer/components/SettingsModal.tsx` | DPAPI API key entry/test, default filler words, **On Startup** session-restore behavior (`restore-prompt` vs. `clean-canvas`), Light/Dark theme selector, and FFmpeg/FFprobe/VAD pool/storage diagnostics. |
| `src/renderer/components/CliModal.tsx` | Displays and copies a PowerShell command (`buildCliCommandPreview`) equivalent to the current GUI batch configuration (including named custom presets or granular custom VAD flags). |
| `src/renderer/components/ShortcutsModal.tsx` | Searchable keyboard shortcuts reference modal (`?` / `Ctrl+/`) accessible from both the Batch Queue and Interactive Editor, grouped by category with live match counts. |
| `src/renderer/components/ConfirmModal.tsx` | Theme-aware confirmation dialog used to guard destructive queue operations (`New`, `Remove Checked`, `Reset Queue`, and replacing active work with a `.tbatch` project). |
| `launcher/Launcher.cs` | Lightweight C# launcher compiled into both `Transcript Trimmer Batch.exe` (`/target:winexe` GUI launcher) and `ttrim-batch.exe` (`/target:exe /define:CONSOLE_CLI` synchronous console CLI wrapper with native stdout/stderr and exit codes). |
| `scripts/` | Build, FFmpeg staging & release scripts (`build-electron.mjs`, `build-launcher.mjs`, `prepare-ffmpeg.mjs`, `build-release.mjs`, `dev.mjs`, `generate-icon.ps1`). |
| `resources/` | Bundled `models/silero_vad.onnx` (~2.2 MB), multi-size Windows `icon.ico`, and gitignored `bin/` (`ffmpeg.exe`, `ffprobe.exe`) staged for releases. |
| `tests/` | Vitest unit test suites (82 tests across 13 suites): `batchVadOverride.test.ts`, `cli.test.ts`, `editorContext.test.ts`, `fileRename.test.ts`, `openrouterAndCache.test.ts`, `portable.test.ts`, `queueTable.test.ts`, `recentProjects.test.ts`, `retranscribe.test.ts`, `sessionStore.test.ts`, `shortcuts.test.ts`, `timelineEngine.test.ts`, and `transcriptExport.test.ts`. |

---

## 3. Batch Orchestration, Workflows & Checkpoints (`src/main/batchRunner.ts`)

### Input Discovery & Metadata Probing (`scanInputPaths`)
- Accepts any combination of files, folders (scanned recursively in sorted order), and `.ttrim` projects.
- Deduplicates paths case-insensitively against items already in the queue.
- Probes up to `4` items in parallel:
  - Media files run `ffprobe` to collect duration, codec, sample rate, channels, and video-track presence.
  - `.ttrim` files are parsed via `loadProjectFile` so duration, custom VAD config, manual override count, word edit count, and cached VAD/transcript flags populate immediately.

### Three Batch Workflow Modes
1. **`trim-export` (Trim & Export):**
   - Resolves the output path via `resolveBatchOutputPath` (checking `skip` / `overwrite` / `suffix` collision policy).
   - Decodes 16 kHz mono PCM (only if VAD is not cached, or if `alsoSaveTtrim` needs waveform peaks) and runs Silero VAD via the reusable `VadWorkerPool`.
   - Optionally transcribes via OpenRouter (reusing any cached/editor transcript) and automatically adds filler-word cut overrides when `autoCutFillers` is enabled on a fresh batch transcription.
   - Evaluates `computeEffectiveKeptIntervals`. If `0` speech segments remain, logs a `warning` (`Skipped · 0s speech`) with peak VAD probability and moves on cleanly without aborting the batch.
   - Renders trimmed audio via FFmpeg, writes selected re-timed transcripts (`TXT`, `SRT`, `VTT`, `JSON`), and optionally writes a companion `{name}.ttrim` project.
2. **`prep-ttrim` (Prep `.ttrim` Projects Only):**
   - Computes Silero VAD, high-resolution waveform peaks, optional OpenRouter transcript, and filler overrides, then writes `{name}.ttrim` without rendering audio — ideal for overnight prep before interactive review.
3. **`export-ttrim` (Batch Export `.ttrim` Files):**
   - Loads `.ttrim` projects (or their in-memory edited `ItemWorkState`) and renders trimmed audio + re-timed transcripts using each project's saved VAD config, manual overrides, and typo edits. Non-`.ttrim` queue items log a `warning` and skip cleanly.

### Parallel Workers, Pause/Resume & Per-File Checkpoints
- `BatchRunner.start` and `BatchRunner.transcribeAll` spawn up to `config.maxWorkers` (`1–4`) concurrent worker loops sharing a single `AbortController`.
- **Pause** holds worker loops between items via `waitIfPaused` (allowing active FFmpeg/STT calls to finish cleanly); **Cancel** aborts the `AbortController`, immediately terminating in-flight FFmpeg processes, VAD worker jobs, and HTTP requests.
- Every item stores an in-memory `ItemWorkState` checkpoint (`vad`, `waveform`, `transcript`, `manualOverrides`, `wordEdits`, `fillerWords`, `transcribeOptions`, `hasCustomVad`, `customVadConfig`, `projectPath`).
  - If a file fails during OpenRouter upload or FFmpeg export, **Retry Failed** resumes with cached Silero VAD (and cached transcript if already completed) so completed stages are never repeated.
  - Files edited in the interactive editor are marked `edited: true` and re-queued; on the next **Run Batch**, edited files automatically treat `collisionPolicy: 'skip'` as `'overwrite'` so stale exports are refreshed.

### Per-File VAD Inheritance & Overrides
- By default, every audio/video item has `hasCustomVad: false` and inherits the Batch sidebar's `vadConfig`. Changing the Batch sidebar calls `batch:recomputeInherited` to update cached cut-map previews for all inheriting files without touching custom-VAD files.
- Editing any VAD slider inside `FileEditorView` sets `hasCustomVad: true` and pins `customVadConfig` to that file (`.ttrim` imports also start with `hasCustomVad: true`).
- Clicking **Reset to Batch** calls `batch:resetItemVad`, clearing `customVadConfig` and re-attaching the file to the Batch default. Clicking **Apply to Batch** pushes the editor's `VadConfig` to the Batch sidebar and updates all inheriting files.

---

## 4. Unified Non-Destructive Timeline Engine

All timeline computations live in `src/shared/timelineEngine.ts` and operate on original-timeline timestamps (in seconds). Because `computeEffectiveKeptIntervals` runs in **< 2 ms** even on multi-hour recordings, both batch previews and interactive editor edits recompute reactively.

### Evaluation Pipeline (`computeEffectiveKeptIntervals`)

1. **Base VAD Kept Intervals (`computeVadKeptIntervals`)**:
   - Iterates Silero VAD frame probabilities (`hopSec = 512 / 16000 = 0.032s`).
   - **Hysteresis State Machine:** Enters speech when `p >= startThreshold`; remains in speech while `p >= endThreshold`. Once `p < endThreshold`, tracks `silenceStart` and closes the speech interval at `silenceStart` only after silence persists for `>= minSilenceMs`.
   - **Short-Burst Rejection:** Drops raw speech segments shorter than `minSpeechMs`.
   - **Padding:** Expands each surviving segment backward by `prePadMs` and forward by `postPadMs`, clamped to `[0, totalDuration]`.
   - **Merging:** Runs `normalizeIntervals(..., mergeGapSec, 0.01)` to sort and merge intervals separated by `<= mergeGapMs`.
2. **Optional Transcript Word-Gap Cuts (`computeTranscriptWordGapCuts`)**:
   - When `vadConfig.useTranscriptWordGaps` is enabled and transcript words exist, identifies leading, inter-word, and trailing gaps `>= minSilenceMs`.
   - Subtracts each gap's inner span `[prevEnd + postPadSec, nextStart - prePadSec]` from `kept`.
3. **Chronological Manual Overrides**:
   - Replays `manualOverrides` in array order (`keep` → `unionInterval`; `cut` → `subtractInterval`).
   - Includes both interactive edits (`word`, `gap`, `waveform`, `search`) and automatic batch filler cuts (`buildFillerWordOverrides`, which matches both single filler words and multi-word phrases such as `"you know"` with `±15 ms` padding and `reason: 'filler'`).
4. **Orphan Sliver Pruning & Final Normalization**:
   - Contiguous transcript word deletions (`buildWordCutOverrides`) bridge short inter-word pauses cleanly, and `computeEffectiveKeptIntervals` prunes wordless orphan VAD padding/slivers adjacent to word/filler/search cuts so cut boundaries do not leave behind audible clicks or blips.
   - Merges touching intervals within `2 ms` and removes slivers `< 10 ms`.

### Crossfade, Remapping & Output Naming
- **`effectiveCrossfadeSec(segA, segB, requested)`**: Caps crossfade duration to `min(requested, 0.4 * lenA, 0.4 * lenB)` so short clips never invert or fail FFmpeg `acrossfade`.
- **`computeTrimmedDuration` / `mapOriginalToTrimmedTime` / `findNextKeptTime`**: Drive dual timecodes, 60 fps skip-cuts playback, and re-timed subtitle timestamps.
- **`computeRetimedWords` & `buildRetimedCues`**: Exclude cut words (`cutRatio >= 0.5`), substitute `editedText ?? text`, map timestamps to the trimmed timeline, and break subtitle cues on speaker changes, pauses `> 0.9s`, length `> 72` chars, duration `> 5.5s`, or sentence-ending punctuation after `>= 4` words.
- **Generators**: `generateRetimedTxt` (paragraphs broken on speaker changes or pauses `> 2.0s`), `generateRetimedSrt`, `generateRetimedVtt`, and `generateRetimedJson`.
- **`resolveBatchOutputPath`**: Expands `{name}` naming patterns (default `{name}_trimmed`), optionally preserves `relativeDir` under `outputRootDir` (or writes alongside the source file when blank), and enforces `skip`, `overwrite`, or `_1`/`_2` `suffix` collision policies.

---

## 5. Persistent Silero VAD v5 Worker Pool (`src/main/vadPool.ts` & `vadWorker.ts`)

1. Main process decodes input audio/video to `16 kHz` mono `Float32` PCM (`decodeToPcm16kMono`).
2. `VadWorkerPool` maintains up to `maxWorkers` (`1–4`, configurable) persistent Node `Worker` threads running `dist-electron/vadWorker.js` (automatically resolving `app.asar.unpacked` in packaged builds).
3. Each worker initializes `resources/models/silero_vad.onnx` **once** via `onnxruntime-node` (`executionProviders: ['cpu']`, single-threaded intra/inter op) and emits `{ type: 'ready' }`.
4. For each queued job, the pool transfers a copied `Float32Array` `ArrayBuffer` zero-copy (`transferList`) tagged with a unique `jobId`:
   - Frame size: `512` samples (`32 ms` at `16 kHz`), context window: `64` trailing samples (`input` shape `[1, 576]`).
   - Recurrent hidden state: `state` tensor `[2, 1, 128]` (`float32`), updated from `results.stateN` every frame; sample rate tensor scalar `int64` (`16000`).
   - Emits `{ type: 'progress', jobId, percent }` every `5%` and `{ type: 'done', jobId, data: VadAnalysisData }` on completion.
5. If a job's `AbortSignal` fires while running, the pool terminates only that worker and drains any remaining queued jobs cleanly. On app quit (`before-quit`), `batchRunner.destroy()` terminates all pooled workers.

---

## 6. FFmpeg Media Pipeline & `ttrim-media://` Protocol

### Executable Discovery (`src/main/ffmpeg.ts`)
Searches in order for `ffmpeg.exe` / `ffprobe.exe`:
1. `<process.resourcesPath>/bin/`
2. `<app>/resources/bin/` and `<cwd>/resources/bin/`
3. Directories in `process.env.PATH`
4. Windows common install paths: `C:\ProgramData\chocolatey\bin`, `C:\ffmpeg\bin`, `%USERPROFILE%\scoop\shims`

### On-Demand Editor Playback & Custom Protocol
- Batch processing **skips playback audio caching** to save disk I/O and time.
- When opening an item in the interactive editor, `ensurePlaybackFile` streams native audio (`{.wav, .mp3, .m4a, .flac, .ogg, .webm}` without video) directly, or extracts audio once to `<cacheDir>/playback-<sha1>.{wav|m4a}` (`pcm_s16le` WAV for `<= 25 min`, `192k` AAC M4A `+faststart` for longer files). `<cacheDir>` is `<portableDataDir>/cache` in Portable Mode or `%TEMP%\transcript-trimmer-batch-cache` in Standard Mode.
- **`ttrim-media://media/<token>`**: Registered as a privileged streamable scheme in `main.ts`. Maps random 24-hex-char tokens to local file paths and serves **HTTP `206 Partial Content`** (`Range` / `Content-Range` / `Accept-Ranges: bytes`) responses using Node `Readable.toWeb` for instant seeking.

### Waveform Peak Extraction & Hierarchical Export Batching
- `computeWaveformPeaks` computes ~80 buckets/sec clamped to `[1500, 48000]` buckets and soft-normalizes quiet audio (`globalMax < 0.7`) to `0.92`. Computed only when opening the interactive editor or saving `.ttrim` projects.
- `exportTrimmedAudio` writes an FFmpeg filter graph file passed via `-/filter_complex` on FFmpeg 7+ (or `-filter_complex_script` on FFmpeg <7):
  - Slices intervals with `atrim` + `asetpts=PTS-STARTPTS`, joins with chained `acrossfade=d=...:c1=tri:c2=tri` (or `concat` when crossfade is off), and optionally appends `loudnorm=I=<targetLufs>:TP=-1.5:LRA=11`.
  - Streams `-progress pipe:1` (`out_time_us=...`) for real-time per-item export percentages.
  - **Large Edit Batching:** Splits edits with `> 65` kept intervals into batches of 65 lossless intermediate WAVs before joining and encoding to the target format (`wav`, `mp3`, `m4a`, `flac`, `ogg`), cleaning up temp folders in a `finally` block.

---

## 7. OpenRouter Speech-to-Text Pipeline (`src/main/openrouter.ts`)

### Model Catalog & Preflight Pricing (`listOpenRouterSttModels`)
- Queries `GET https://openrouter.ai/api/v1/audio/transcriptions/models` (12s timeout).
- Infers `supportsWordTimestamps`, `supportsDiarization`, and numeric `pricingPerMinuteUsd` (used by the top-bar preflight cost estimator in `App.tsx`).
- Sorts word-timestamp models first and falls back to 6 built-in STT models (`FALLBACK_STT_MODELS`) if unreachable.

### Silence-Boundary Chunking, Skip-Silence STT & Retry Resilience
- **Optional Skip-Silence Pre-Trimming (`trimSilenceBeforeTranscribe` / `--trim-before-transcribe`):** When enabled, packs VAD-kept speech intervals with `250 ms` synthetic silence spacers into `~6`-minute STT chunks (skipping API calls if no speech is detected) and remaps returned word and segment timestamps back onto the original source timeline.
- Files `<= 420s` upload as a single chunk; longer files split every `~360s` by searching a `±45s` window in `vad.probabilities` with a 7-frame moving average + small distance penalty (`0.02`) to choose the quietest pause.
- Each chunk encodes to `16 kHz` mono `64 kbps` MP3 (`sliceAudioChunkForStt`).
- **Upload & Fallback:** Sends `multipart/form-data` (`verbose_json`, `word` + `segment` timestamps, optional `language` and `diarize=true`, 90s timeout), falling back automatically to `application/json` base64 `input_audio` on HTTP `400`, `415`, or `422`.
- **Automatic Retries (`sendChunkWithRetries`):** Retries up to `maxRetries` (`0–8`, default `3`) on HTTP `408`, `429`, `5xx`, timeouts, and socket/network errors using exponential backoff (`min(30s, 1.5s * 2^attempt) + jitter`) or the server's `Retry-After` header (capped at `60s`), while remaining immediately abortable via `AbortSignal`.
- **Parsing (`parseOpenRouterSttResponse`):** Offsets chunk timestamps, inherits segment speakers when absent on words, proportionally interpolates word timings (`estimatedWordTimings = true`) for segment-only models, sorts monotonically, and clamps to `[0, totalDuration]`.

---

## 8. Persistence, Security, `.ttrim`, `.tbatch` & Session Recovery

Files stored under Electron's `app.getPath('userData')` (redirected in Portable Mode):
- **`settings.json`**: Persists `customPresets`, `defaultFillerWords`, `lastModel`, `theme` (`'dark' | 'light'`), `startupBehavior` (`'restore-prompt' | 'clean-canvas'`), `autoAnalyzeVadOnAdd`, `recentProjects` (up to 15 deduplicated `.tbatch` entries), `lastBatchConfig`, and `lastSingleExportPrefs` (including `autoCloseOnComplete`).
- **`secrets.json`**: Stores the OpenRouter API key encrypted via Electron `safeStorage.encryptString` (**Windows DPAPI**) as `encryptedApiKeyBase64`, falling back to `plainApiKey` only if OS encryption is unavailable. Lookup order: CLI `--api-key` (headless only) → stored encrypted key → stored plain key → `process.env.OPENROUTER_API_KEY`.
- **`last-batch-session.json.gz` & `last-batch-session-meta.json`**: Automatic session persistence (`sessionStore.ts`). `App.tsx` autosaves debounced every `1200 ms` while idle and flushes synchronously on `beforeunload`. The lightweight JSON metadata file lets startup render the Restore prompt and check missing source files without decompressing the full gzipped payload until the user clicks **Restore Previous Session**.

### `.ttrim` Single-File Project Format (v1)
Gzip-compressed UTF-8 JSON (level 6; auto-detects gzip magic header `0x1f 0x8b` on read), 100% compatible with single-file **Transcript Trimmer**:

```ts
interface ProjectFileData {
  version: 1;
  savedAt: string;                  // ISO timestamp
  sourceFilePath: string;           // Absolute path to original media
  sourceFileName: string;
  vadConfig: VadConfig;
  manualOverrides: ManualOverride[];
  vadAnalysis: VadAnalysisData | null;
  waveform: WaveformData | null;
  transcript: TranscriptData | null; // Includes inline editedText on words
  fillerWords: string[];
  transcribeOptions: TranscribeOptions;
}
```

### `.tbatch` Batch Project Format (v1)
Gzip-compressed UTF-8 JSON (level 6, written atomically via temp file + rename; `.tbatch` or `.ttrim-batch`):

```ts
interface BatchProjectFileData {
  version: 1;
  kind: 'transcript-trimmer-batch-project';
  projectName: string;
  savedAt: string;
  config: BatchJobConfig;
  items: BatchFileItem[];
  workStates: Record<string, PersistedItemWorkState>; // Cached VAD, waveforms, transcripts, custom VAD, overrides, wordEdits
}
```

---

## 9. IPC Contract (`src/main/preload.ts` ↔ `src/main/main.ts`)

Exposed to the renderer via `contextBridge.exposeInMainWorld('batchApi', api)`.

### Request / Response (`ipcRenderer.invoke` / `sendSync` → `ipcMain`)

| Channel | Purpose |
| --- | --- |
| `dialog:pickFiles`, `dialog:pickFolders`, `dialog:pickOutputDir` | Native file/folder pickers for media, `.ttrim` projects, recursive folders, and output directory. |
| `batch:getSnapshot`, `batch:addPaths`, `batch:removeItem`, `batch:removeSelected`, `batch:removeItems`, `batch:renameItem` | Inspect queue snapshot, scan/add paths, remove items, and safely rename files on disk while preserving cached work state and updating `ttrim-media://` tokens. |
| `batch:setItemSelected`, `batch:setAllSelected`, `batch:clearCompleted`, `batch:clearAll` | Manage queue selection state and cleanup. |
| `batch:resetFailed`, `batch:resetAll`, `batch:resetItems`, `batch:resetItemVad`, `batch:resetItemsVad`, `batch:clearManualOverrides`, `batch:applyCustomVad`, `batch:recomputeInherited` | Re-queue items, apply/reset per-file Custom VAD overrides, clear manual overrides across selected items, and recompute inherited cut-map previews. |
| `batch:applyFillerCuts`, `batch:countPhraseMatches`, `batch:cutPhrase`, `batch:analyzeVad`, `batch:exportTranscripts`, `queue:getAuditionUrl` | Batch filler/phrase cutting, local Silero VAD preview analysis without exporting, direct transcript-only export for selected queue items, and quick queue audio audition. |
| `batch:start`, `batch:transcribeAll`, `batch:pause`, `batch:resume`, `batch:cancel` | Execute batch workflows, transcribe or force re-transcribe selected files, and control active worker loops. |
| `session:getPreviousSummary`, `session:restorePrevious`, `session:savePrevious`, `session:savePreviousSync`, `session:clearPrevious` | Query, restore, autosave (async & sync `beforeunload`), and clear the automatic previous-session store. |
| `batchProject:saveDialog`, `batchProject:openDialog`, `batchProject:save`, `batchProject:load`, `recentProjects:remove`, `recentProjects:clear` | Save and reopen portable `.tbatch` batch projects and manage the Recent projects history list. |
| `editor:openItem`, `editor:saveState`, `editor:transcribe`, `editor:cancelTranscribe`, `editor:saveProjectDialog`, `editor:saveProject`, `editor:chooseExportPath`, `editor:runExport`, `editor:cancelExport` | Hydrate an item into the embedded single-file editor, persist edits back to `BatchRunner`, transcribe/cancel STT, save `.ttrim`, and export/cancel a single file. |
| `openrouter:listModels` | Fetch live OpenRouter STT catalog (with built-in fallback). |
| `settings:get`, `settings:setApiKey`, `settings:save` | Read/write app preferences and DPAPI-encrypted OpenRouter API key. |
| `shell:showInFolder`, `shell:openPath` | Reveal output files in Windows Explorer or open the output directory. |

Additionally, `window.batchApi.getPathForFile(file)` wraps Electron's `webUtils.getPathForFile` to resolve native file/folder paths during drag-and-drop safely under context isolation.

### Main → Renderer Events (`ipcRenderer.on`)

| Channel | Payload | Purpose |
| --- | --- | --- |
| `batch:update` | `BatchRunnerSnapshot` | Real-time queue state, per-item progress/stage/status, and active worker count. |
| `editor:loadProgress` | `{ percent: number, message: string }` | Streaming progress while decoding PCM / running Silero VAD when opening an item in the editor. |
| `editor:transcribeProgress` | `TranscribeProgress` | Per-chunk STT progress inside the interactive editor. |
| `editor:exportProgress` | `ExportProgress` | Real-time FFmpeg encoding progress during single-file export from the editor. |
| `menu:action` | `string` | Dispatches native menu commands (`new-batch-project`, `add-files`, `add-folder`, `add-projects`, `open-batch-project`, `save-project`, `save-batch-project-as`, `restore-previous`, `export`, `settings`, `undo`, `redo`, `find`, `transcribe`, `run-batch`, `transcribe-all`, `show-cli`, `view-inline`, `view-clean`, `view-diff`, `toggle-theme`, `shortcuts`). |
| `startup:openBatchProject` | `string` | Opens a `.tbatch` / `.ttrim-batch` project passed on command line or dragged onto the executable. |

---

## 10. Renderer Implementation Notes

- **Queue Table Persistence (`App.tsx` + `queueTable.ts`):** Sort state (`ttrim-batch.queueSort.v1`) and custom column widths (`ttrim-batch.queueColWidths.v1`) persist in `localStorage`. Column resize handles support pointer dragging, double-click to auto-fit a column to its rendered content (measuring the header and up to 250 visible rows via an off-screen `.queue-table-measure` table), and `Shift+Double-click` to reset all columns.
- **Editor ↔ Queue Sync (`FileEditorView.tsx`):** Edits debounce-sync to `BatchRunner` every `350 ms` and flush synchronously before navigating Prev/Next or returning to the Queue so no manual edits are lost.
- **60 fps Skip-Cuts Loop (`FileEditorView.tsx`):** While playing, a `requestAnimationFrame` loop checks `audio.currentTime` against `keptIntervals` via `findNextKeptTime`, skipping cut regions instantaneously in *Preview Edited* mode and pausing after the final kept segment.
- **Undo / Redo Grouping (`FileEditorView.tsx`):** Maintains up to `60` `EditSnapshot` entries (`vadConfig`, `hasCustomVad`, `manualOverrides`, `wordEdits`). Continuous VAD slider drags debounce by `400 ms` so each drag records as one undoable step.
- **High-DPI Canvases (`WaveformCanvas.tsx`, `MiniTimelineCanvas.tsx`):** Scale by `window.devicePixelRatio` with `ResizeObserver`/resize listeners. `WaveformCanvas` supports `±7 px` edge hit-testing for draggable cut boundaries and `Shift+Drag` range selection.
- **Karaoke Highlighting (`TranscriptWorkspace.tsx`):** Locates `activeWordId` via binary search in `O(log n)` per animation frame and smooth-scrolls only when the active word changes.

---

## 11. Build, Test & Packaging

### NPM Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Runs `scripts/dev.mjs`: builds Electron bundles, starts Vite on `http://localhost:5174`, and launches Electron with `VITE_DEV_SERVER_URL`. |
| `npm run dev:renderer` | Runs the Vite renderer dev server standalone. |
| `npm run build:electron` | Bundles `src/main/main.ts`, `preload.ts`, and `vadWorker.ts` into `dist-electron/*.js` (CJS, Node 20 target, sourcemaps, externalizing `electron` & `onnxruntime-node`) via `esbuild`. |
| `npm run build:renderer` | Builds the React frontend into `dist/` via Vite. |
| `npm run build` | Runs `build:electron` and `build:renderer`. |
| `npm run build:launcher` | Runs `scripts/build-launcher.mjs`: generates `resources/icon.ico` if missing (`scripts/generate-icon.ps1`) and compiles `launcher/Launcher.cs` into both `Transcript Trimmer Batch.exe` (GUI) and `ttrim-batch.exe` (synchronous console CLI) using Windows `.NET Framework csc.exe`. |
| `npm run prepare:ffmpeg` | Runs `scripts/prepare-ffmpeg.mjs`: stages standalone static Windows x64 `ffmpeg.exe` and `ffprobe.exe` into gitignored `resources/bin/` for offline release packaging. |
| `npm start` | Runs `npm run build` then launches `electron .`. |
| `npm test` | Executes the Vitest unit test suite (82 tests across 13 suites). |
| `npm run typecheck` | Runs TypeScript type checking (`tsc --noEmit`). |
| `npm run dist:win` | Runs `scripts/build-release.mjs`: stages static FFmpeg, builds production bundles, runs `electron-builder --win nsis portable --x64` in a local temp staging directory (preventing cloud-sync EPERM/EBUSY locks), assembles the zero-extraction Portable Folder + `.zip` with `portable.flag`, and copies final release binaries plus `SHA256SUMS.txt` into `release/`. |
| `npm run dist:portable` | Runs `scripts/build-release.mjs --portable-only` to generate the single-file portable `.exe`, portable folder/ZIP, and `SHA256SUMS.txt` without the NSIS installer. |
