# Transcript Trimmer Batch

Standalone Windows batch desktop application and headless CLI (Electron + React + TypeScript) powered by local **Silero VAD v5** (reusable ONNX worker pool), **FFmpeg**, and optional **OpenRouter Speech-to-Text** with automatic filler-word cutting and `.ttrim` project compatibility with **[Transcript Trimmer](https://github.com/Hypercub3/Transcript-Trimmer)**.

## Downloads (Windows x64)

Download prebuilt, self-contained Windows x64 binaries (with **FFmpeg**, **FFprobe**, and **Silero VAD v5** bundled — no Node.js or external `PATH` setup required) from the **[Latest GitHub Release (v1.0.4)](https://github.com/Hypercub3/Transcript-Trimmer-Batch/releases/latest)**:

- **NSIS Installer** (`Transcript-Trimmer-Batch-1.0.4-win-x64-setup.exe`) — Standard Windows installer with selectable install directory and uninstaller.
- **Single-File Portable** (`Transcript-Trimmer-Batch-1.0.4-win-x64-portable.exe`) — Self-contained executable storing settings, logs, and caches in a sibling `Transcript Trimmer Batch Data/` folder.
- **Portable Folder Archive** (`Transcript-Trimmer-Batch-1.0.4-win-x64-portable.zip`) — Zero-installation folder archive with `portable.flag` (stores all data in `./data/`).
- **Checksums** (`SHA256SUMS.txt`) — SHA-256 checksums for verifying every release archive.

## Features

- **Streamlined Batch Trimming, Transcript-Only Export & `.ttrim` Compatibility**: Process raw audio/video files and `.ttrim` projects together in one queue — local Silero VAD (+ optional OpenRouter STT, word-gap trimming, and automatic filler-word removal) exporting trimmed audio (`MP3`, `WAV`, `M4A`, `FLAC`, `OGG`) + re-timed transcripts (`TXT`, `SRT`, `VTT`, `JSON`), **transcripts only** (edited/re-timed or original uncut timeline, skipping FFmpeg audio encoding via sidebar, context menu, single-file editor, or CLI `--transcripts-only`), and optional companion `.ttrim` projects. The headless CLI also supports `trim-export`, `prep-ttrim`, and `export-ttrim` workflow modes.
- **Multi-File Queue & Right-Click Context Menu**: Native desktop multi-select (`Click`, `Ctrl/Shift-Click`, `Shift+Arrows`, `Ctrl+A`, `Delete`), keyboard navigation (`ArrowUp`/`ArrowDown`, `Enter`, `Space` audio audition, `F2` rename on disk), right-click context menu for single- and multi-file actions (Open in Editor, Run/Export, Export Selected…, Analyze VAD Preview, Transcribe / Re-transcribe, Export Transcripts…, Apply VAD Preset, Reset Custom VAD, Clear Manual Overrides, Cut Filler Words, Find & Cut Phrase, Rename File, Reset Status, Show in Explorer, Remove), unified filename & transcript search with highlighted match snippets, selection-aware File Inspector, and optional automatic local Silero VAD preview when files are added.
- **Integrated Full Interactive Editor**: Double-click any file in the queue (or press `Enter`) to open the full single-file Transcript Trimmer editor — zoomable waveform with draggable cut edges, Silero VAD probability curve overlay, 60fps skip-cuts playback, all 3 transcript views (Inline/Markup, Clean Edited, Side-by-Side Diff), context-aware right-click menu across words, pauses, waveform segments/ranges, and file actions, filler highlighter, search & bulk cut, inline typo edits, safe disk file renaming (pen icon or `Shift+F2`), `Show File in Folder` (`Ctrl+Shift+E`), automatic orphan padding/sliver pruning on word deletion, 60-step Undo/Redo, re-transcription, single-file Export (with configurable auto-dismiss on completion) / Save `.ttrim`, and Prev/Next queue navigation.
- **Per-File VAD Inheritance & Overrides**: Every file inherits the Batch sidebar VAD by default; adjusting VAD inside a file's editor pins a protected **Custom VAD** override for that file only, with one-click **Reset to Batch** and **Apply to Batch** controls. Edited files are automatically marked **Edited** and re-queued for the next Batch Run (reusing cached Silero VAD and transcripts), and resetting or undoing edits back to baseline cleanly restores their prior status.
- **Sortable & Resizable Queue Table**: Click column headers to cycle ascending/descending/queue-order sorting (with natural numeric filename ordering), drag column dividers to resize columns (double-click to auto-fit to content, `Shift`+double-click to reset all), and inspect mini cut-preview timelines per row.
- **Batch Project Export, Recent Projects & Session Recovery (`.tbatch`)**: Save your entire working set—queued files, batch/export settings, custom per-file VAD overrides, manual cuts, word edits, and cached Silero VAD/transcripts—to a portable `.tbatch` file (**Save Project** / `Ctrl+S`), jump quickly between up to 15 recently opened or saved projects via the **Recent** dropdown next to **Open**, or re-open via drag-and-drop. Automatic session persistence also lets you restore your previous working session on launch (configurable in Settings).
- **Persistent Silero VAD Worker Pool**: Reuses initialized ONNX sessions across parallel workers (`1–4` configurable) while skipping unnecessary playback audio caching, with streaming per-batch FFmpeg progress for heavy jump-cut exports.
- **OpenRouter Resilience, Skip-Silence STT & Preflight**: Live duration probing & estimated cost preflight before running, optional **Skip VAD-cut silence before transcription** (`--trim-before-transcribe`) that packs VAD-kept speech with 250 ms spacers and remaps timestamps back to the original timeline, VAD-guided silence-boundary chunking, exponential-backoff retries on `429`/5xx/timeouts, and per-file VAD/transcript checkpoints so **Retry Failed** resumes without repeating completed stages.
- **Portable Mode & Safe Edge-Case Handling**: Detects `PORTABLE_EXECUTABLE_DIR`, sibling `portable.flag`, `--portable`, or `TRANSCRIPT_TRIMMER_BATCH_PORTABLE=1` for zero-footprint local storage. Files with `0s` detected speech log a warning and skip cleanly without aborting the queue; supports subfolder preservation, `{name}` output naming templates with live preview, and `skip` (resume), `overwrite`, or `suffix` collision policies.
- **Headless CLI Mode (`--batch`)**: Run `Transcript Trimmer Batch.exe --batch ...` (or the synchronous console launcher `ttrim-batch.exe --batch ...` built from source) from PowerShell or Task Scheduler reusing bundled FFmpeg, Silero VAD v5, custom presets, granular VAD thresholds, and DPAPI-encrypted OpenRouter key without opening a GUI window.

## Development & Build Scripts

Requires **Node.js 20+** on Windows x64.

```powershell
npm install
npm run dev            # Launch Electron + Vite dev server
npm run build          # Build Electron main/preload/vadWorker + React renderer
npm run build:launcher # Compile Transcript Trimmer Batch.exe (GUI) & ttrim-batch.exe (console CLI)
npm run prepare:ffmpeg # Stage static Windows x64 FFmpeg & FFprobe into resources/bin/
npm test               # Run Vitest unit test suite (82 tests across 13 suites)
npm run typecheck      # Run TypeScript type check
npm run dist:win       # Build NSIS installer, portable .exe, portable .zip & SHA256SUMS.txt
npm run dist:portable  # Build portable .exe, portable .zip & SHA256SUMS.txt only
```

## Headless CLI Example

```powershell
& ".\ttrim-batch.exe" --batch `
  --input "C:\Recordings\Season-04" `
  --output "C:\Recordings\Season-04\Trimmed" `
  --mode trim-export `
  --vad-preset natural `
  --transcribe --trim-before-transcribe `
  --format mp3 --bitrate 192 --lufs -16 `
  --on-exists skip --workers 2
```

Run `"ttrim-batch.exe" --batch --help` (or `"Transcript Trimmer Batch.exe" --batch --help` in packaged builds) to see all supported CLI flags.
