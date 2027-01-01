# Transcript Trimmer Batch — User Guide

Transcript Trimmer Batch is a Windows batch desktop application and headless CLI that combines a local **Silero VAD v5** neural voice-detection worker pool, **FFmpeg**, optional **OpenRouter Speech-to-Text** with automatic filler-word removal, and an **integrated full interactive editor** on a **unified, non-destructive timeline**. Process entire folders of recordings in parallel, inspect or refine individual files with waveform and transcript editing, save/reopen entire batch working sets (`.tbatch`), exchange `.ttrim` projects with single-file **Transcript Trimmer**, or automate unattended runs via PowerShell and Windows Task Scheduler.

> **Looking to learn *why* the settings work?** See the separate educational guides under `docs/learn/`: [Personalization & Audio-Tuning Guide](learn/PERSONALIZATION_AND_TUNING.md), [Transcription Models, Workflows & Privacy](learn/TRANSCRIPTION_AND_WORKFLOWS.md), and the [Glossary](learn/GLOSSARY.md).

---

## Table of Contents

1. [Requirements & Setup](#1-requirements--setup)
2. [Launching the Application](#2-launching-the-application)
3. [Building & Managing the Batch Queue](#3-building--managing-the-batch-queue)
4. [Choosing a Batch Workflow Mode](#4-choosing-a-batch-workflow-mode)
5. [Configuring Silero VAD, OpenRouter STT & Output Options](#5-configuring-silero-vad-openrouter-stt--output-options)
6. [Running, Pausing, Retrying & Inspecting Batch Jobs](#6-running-pausing-retrying--inspecting-batch-jobs)
7. [Using the Integrated Interactive File Editor](#7-using-the-integrated-interactive-file-editor)
8. [Per-File VAD Inheritance & Custom Overrides](#8-per-file-vad-inheritance--custom-overrides)
9. [Saving Batch Projects (.tbatch), .ttrim Compatibility & Session Recovery](#9-saving-batch-projects-tbatch-ttrim-compatibility--session-recovery)
10. [Headless CLI Mode (--batch) & Automation](#10-headless-cli-mode---batch--automation)
11. [Settings & Appearance](#11-settings--appearance)
12. [Keyboard Shortcuts & Mouse Gestures](#12-keyboard-shortcuts--mouse-gestures)
13. [Troubleshooting](#13-troubleshooting)

---

## 1. Requirements & Setup

### System Requirements
- **Windows** (64-bit)
- **Packaged Releases (Installer / Portable):** Completely self-contained — **FFmpeg**, **FFprobe**, and **Silero VAD v5** are bundled, with no Node.js or external `PATH` setup required.
- **Running from Source:** **Node.js 20+** and **FFmpeg** (`ffmpeg.exe` and `ffprobe.exe`) on your `PATH` (Transcript Trimmer Batch also checks its bundled `resources\bin` folder, `C:\ProgramData\chocolatey\bin`, `C:\ffmpeg\bin`, and `%USERPROFILE%\scoop\shims`).
- **OpenRouter API Key** (required only when speech-to-text transcription is enabled; local Silero VAD batch trimming and interactive waveform editing work 100% offline without an API key).

### Installing Dependencies (Source Checkout)
```powershell
npm install
```

### Configuring Your OpenRouter API Key
You can supply your API key in any of three ways:
1. **In-App Settings (Recommended):** Click **Settings** in the top bar (or press `Ctrl+,`), paste your `sk-or-v1-...` key, and click **Save Key**. On Windows, the key is encrypted locally using **Windows DPAPI** (`safeStorage`) before being written to disk. Click **Test** to verify connectivity and load the live STT model catalog.
2. **Environment Variable:** Set `OPENROUTER_API_KEY` in your Windows environment. If no key is saved in Settings, both the GUI and headless CLI automatically read `OPENROUTER_API_KEY`.
3. **CLI Flag Override:** Pass `--api-key <key>` when running headless `--batch` jobs.

---

## 2. Launching the Application

- **Native Windows Launcher:** Double-click `Transcript Trimmer Batch.exe` in the project root. You can also **drag and drop multiple audio/video files, folders, `.ttrim` projects, or a `.tbatch` batch project directly onto `Transcript Trimmer Batch.exe`** to load them immediately on startup. (If `dist/` or `dist-electron/` hasn't been built yet, the launcher builds them automatically.)
- **From Terminal:**
  - `npm start` — Builds Electron + React bundles and launches the app.
  - `npm run dev` — Starts Vite with hot reload (`http://localhost:5174`) and opens Electron in development mode.
- **Packaged Installer / Portable Builds:** Run `npm run dist:win` to build the standalone NSIS installer, single-file portable `.exe`, zero-extraction portable folder & `.zip`, and `SHA256SUMS.txt` in `release/`.
- **Portable Mode:** When launched from the single-file portable `.exe` (stores data in sibling `Transcript Trimmer Batch Data/`), a folder containing `portable.flag` (stores data in `./data/`), with `--portable`, or with `TRANSCRIPT_TRIMMER_BATCH_PORTABLE=1`, Transcript Trimmer Batch keeps all settings, sessions, logs, and temp caches locally instead of host `%APPDATA%` / `%TEMP%`. Inspect the active storage mode and folder path in **Settings (`Ctrl+,`)**.

---

## 3. Building & Managing the Batch Queue

Add recordings to the queue using any of these methods:
- **Drag and drop** any mix of audio/video files, nested folders, `.ttrim` projects, or a saved `.tbatch` batch project anywhere onto the window.
- Click **Add Files** (`Ctrl+O`), **Add Folder** (`Ctrl+Shift+O`, scans subfolders recursively), or **Add `.ttrim`** in the queue toolbar (or **File** menu).

### Supported Input Formats
- **Audio:** `.wav`, `.mp3`, `.m4a`, `.flac`, `.ogg`, `.aac`, `.wma`, `.opus`, `.aiff`, `.webm`
- **Video (audio track extracted automatically):** `.mp4`, `.mkv`, `.mov`, `.avi`, `.wmv`
- **Projects:** `.ttrim` (single-file projects from **Transcript Trimmer** or previous batch prep runs) and `.tbatch` / `.ttrim-batch` (full saved batch sessions)

On import, files are automatically deduplicated and probed in parallel with `ffprobe` (or parsed for `.ttrim` metadata) so total audio duration and estimated OpenRouter transcription cost appear immediately in the top bar before you start processing.

### Selecting, Filtering, Sorting & Resizing the Queue Table
- **Native Desktop Multi-Select & Context Menu:** Use `Click`, `Ctrl+Click`, `Shift+Click`, `Shift+↑/↓`, `Ctrl+A`, and `Delete` to select one or more queue rows. Right-click any selection to open the context menu (**Open in Editor**, **Run / Export**, **Export Selected…**, **Analyze VAD Preview**, **Transcribe / Re-transcribe**, **Export Transcripts…**, **Apply VAD Preset**, **Reset Custom VAD**, **Clear Manual Overrides**, **Cut Filler Words**, **Find & Cut Phrase**, **Rename File**, **Reset Status**, **Show in Explorer**, and **Remove**).
- **Filter Tabs & Unified Search:** Filter the queue by `All`, `Active` (queued/running), `Done` (done/skipped), or `Issues` (warning/failed/cancelled) with live counts, and search both **filenames/paths and transcript contents** in a single search box (surfacing highlighted transcript match snippets under matching rows). When a filter is active, **Prev / Next** inside the interactive editor steps through the filtered subset.
- **Column Sorting:** Click **Source File**, **Duration**, **Stage / Progress**, or **Status** column headers to cycle **Ascending → Descending → Default Queue Order**. Filename sorting uses natural numeric ordering (`ep2.mp3` comes before `ep10.mp3`). Your sort order is remembered across restarts and also defines **Prev / Next** order inside the interactive editor.
- **Column Resizing:** Drag any column header divider to resize columns independently (the default Duration column is widened so original-to-trimmed duration pairs fit cleanly). **Double-click** a divider to **auto-fit** that column to its content, or **`Shift` + Double-click** to reset all columns to defaults.
- **Duration Previews:** Once VAD or editor edits are computed, the **Duration** column previews estimated trimmed length (`~MM:SS.t`) and savings percentage before export.
- **Row Badges:**
  - `Transcript` — OpenRouter transcript is cached for editing and export.
  - `Custom VAD` — File uses its own pinned VAD settings rather than the Batch sidebar default.
  - `Edited` — Modified in the interactive editor and queued to export on the next **Run Batch** (resetting or undoing edits back to baseline clears this badge cleanly).

---

## 4. Batch Workflows (GUI & Headless CLI)

In the desktop GUI, the streamlined sidebar focuses on **Trim & Export** and automatically handles mixed queues of raw audio/video files and `.ttrim` projects (importing `.ttrim` files with their saved cuts and custom VAD intact, and optionally saving companion `.ttrim` projects during export).

In the headless CLI (`--batch`), you can select any of three pipeline modes via `--mode`:

| CLI Mode | What It Does | Best For |
| --- | --- | --- |
| **`trim-export`** *(default)* | Runs local Silero VAD (+ optional OpenRouter STT, word-gap trimming, and automatic filler-word cutting) and renders trimmed audio + re-timed transcripts (+ optional companion `.ttrim` project). | End-to-end bulk processing of podcasts, lectures, courses, or voice memos. |
| **`prep-ttrim`** | Pre-computes Silero VAD, high-resolution waveform peaks, and optional OpenRouter transcripts into `{name}.ttrim` files without rendering audio yet. | Overnight batch prep so every recording opens instantaneously for manual review in **Transcript Trimmer** or **Transcript Trimmer Batch**. |
| **`export-ttrim`** | Bulk-renders already-edited `.ttrim` projects using each project's saved VAD parameters, manual cuts/keeps, and inline typo fixes. | Exporting a folder of reviewed `.ttrim` projects in one pass with consistent audio format and loudness settings. |

---

## 5. Configuring Silero VAD, OpenRouter STT & Output Options

### Silero VAD v5 (Local / Offline)
Silero VAD evaluates speech probability (`0–100%`) on every `32 ms` frame locally via a reusable CPU worker pool.

#### Built-in & Custom Presets

| Preset | Start / End | Min Silence | Min Speech | Pre / Post Pad | Merge Gap | Crossfade | Word-Gap Trim |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Natural Conversation** *(default)* | 50% / 35% | 500 ms | 180 ms | 120 / 150 ms | 150 ms | 15 ms | Off |
| **Tight / Jump-Cut** | 52% / 38% | 250 ms | 120 ms | 60 / 80 ms | 80 ms | 12 ms | On |
| **Podcast / Relaxed** | 45% / 30% | 900 ms | 220 ms | 200 / 250 ms | 250 ms | 20 ms | Off |
| **Aggressive Noise Rejection** | 68% / 50% | 350 ms | 250 ms | 100 / 120 ms | 120 ms | 15 ms | Off |

Expand **Fine-tune VAD Sliders** in the Batch sidebar to adjust all 8 thresholds, timings, and crossfade directly (sharing the exact same ranges and `%`/`ms` units as the Interactive Editor), and click the **Save** icon next to the Preset dropdown to save your current settings as a custom preset for reuse in both the GUI and headless CLI (`--vad-preset`).

Enable **Also trim transcript word gaps** (requires OpenRouter transcription) to additionally trim pauses between consecutive transcribed words exceeding **Min Silence** — useful when steady background noise prevents acoustic VAD from dropping below threshold.

### OpenRouter STT (Optional)
Check **Auto in Batch** in the **OpenRouter STT** panel to automatically transcribe untranscribed files during **Run Batch** (model, language, diarize, and filler-word settings remain editable even when off so you can configure **Transcribe All** anytime):
- **STT Model:** Loaded live from OpenRouter (`GET /api/v1/audio/transcriptions/models`), sorted with `[Words]`-capable models first and showing per-minute pricing when published. Falls back to 6 built-in models if offline.
- **Language & Diarize:** Leave `Auto-detect`, pick from 12 built-in languages, or choose **Custom code...** to enter any ISO-639-1 language code. Check **Diarize** to request speaker labels on supported models.
- **Skip VAD-cut silence before transcription (`--trim-before-transcribe`):** Optional setting (off by default; available in the Batch sidebar, editor toolbar, Settings, and CLI) that packs VAD-kept speech with `250 ms` spacers before uploading to OpenRouter and remaps returned timestamps back onto the original timeline — reducing STT cost and silence hallucinations on recordings with heavy dead air.
- **Auto-cut filler words:** Automatically cuts detected filler words and multi-word phrases (such as `um`, `uh`, `you know`) with `±15 ms` padding as non-destructive overrides. Click **Edit** inside the panel to customize project-specific filler words (persisted in `.tbatch`) without altering your global defaults in Settings.
- **Preflight Cost Estimate:** The top bar continuously calculates `Est. OpenRouter: ~$X.XX` from untranscribed selected files and the chosen model's per-minute price (excluding already-cached transcripts, or displaying `100% Offline ($0.00)` when Auto in Batch is off).

### Output & Execution Settings
- **Output Mode (`Audio + Transcripts` vs. `Transcripts Only`):** Switch to **Transcripts Only** to skip FFmpeg audio rendering completely and write only the selected transcript files (`.txt`, `.srt`, `.vtt`, `.json`) — with your choice of **Edited & Re-timed** (cut words removed, timestamps recalculated to trimmed audio) or **Original Timeline** (all words kept with typo fixes applied and original source timestamps preserved). You can also right-click any transcribed row(s) and choose **Export Transcripts…** to write transcripts immediately without re-running the full batch.
- **Audio Format & Bitrate:** `MP3` (`libmp3lame`), `WAV` (`pcm_s16le` lossless), `M4A` (`aac` + `+faststart`), `FLAC` (lossless compressed), or `OGG` (`libvorbis`). Lossy bitrates: `96`, `128`, `192` *(default)*, `256`, or `320 kbps`.
- **Loudness Normalization (EBU R128):** `Off`, `-16 LUFS` *(Podcasts — Recommended)*, `-14 LUFS` *(YouTube / Streaming)*, `-19 LUFS` *(Mono Speech)*, or `-23 LUFS` *(Broadcast)* with a `-1.5 dBTP` True Peak ceiling.
- **Re-timed Transcripts:** Check any combination of **`TXT`**, **`SRT`**, **`VTT`**, and **`JSON`** (all cut words excluded, typo fixes applied, timestamps recalculated for trimmed duration and crossfade overlap).
- **Also save companion `.ttrim` project per file:** Writes a `.ttrim` file next to each exported audio file so you can reopen and tweak individual results later without re-analyzing or re-transcribing.
- **Output Folder:** Leave blank to write outputs beside each source file, or **Browse** to choose a destination directory.
- **Naming Pattern:** Uses `{name}` as the source filename placeholder (default `{name}_trimmed`; ignored in **Prep `.ttrim` Projects Only** mode which writes `{name}.ttrim`).
- **If File Exists (Collision Policy):**
  - **Skip (Resume)** *(default)* — Skips files whose target output already exists (ideal for resuming interrupted batches; note that files you explicitly edited in the interactive editor automatically overwrite stale outputs).
  - **Overwrite** — Replaces existing outputs.
  - **Auto-suffix (`_1`)** — Appends `_1`, `_2`, etc. to avoid overwriting.
- **Preserve input subfolder structure:** Mirrors nested folder hierarchy from added folders inside your chosen Output Folder.
- **Local VAD / FFmpeg Workers (`1–4`, default `2`) & API Retries (`0–8×`, default `3×`):** Controls parallel local processing workers (with live estimated RAM/hr guidance) and exponential-backoff retry count on OpenRouter HTTP `408`/`429`/`5xx` and transient network errors.

---

## 6. Running, Pausing, Retrying & Inspecting Batch Jobs

- **Run Batch / Re-run Batch (`Ctrl+Enter`):** Processes pending (`queued`, `failed`, or `cancelled`) items in the queue (or right-click selected rows to run a subset). When all items have already completed, the button switches to **Re-run Batch (N)** so you can re-process them with updated settings in one click.
- **Transcribe (N) & Re-transcribe:** Runs local Silero VAD + OpenRouter STT across untranscribed items **without exporting audio yet**. To re-transcribe already-transcribed files (for example, with a different model or with skip-silence enabled), right-click selected rows and choose **Re-transcribe File / Re-transcribe Selected** (preserves manual waveform cuts while refreshing the transcript and filler cuts).
- **Analyze VAD Preview:** Right-click any selection to run local Silero VAD preview analysis without exporting audio so duration savings and cut maps populate immediately (you can also enable **Auto-analyze VAD when adding files** in Settings).
- **Pause / Resume:** Pauses worker loops between items (letting in-flight jobs finish cleanly) so you can free CPU or resume later.
- **Cancel:** Immediately aborts in-flight FFmpeg, Silero VAD, and OpenRouter requests.
- **Retry Failed:** Appears whenever items fail or are cancelled. Re-queues failed items while preserving cached Silero VAD and transcripts so completed stages are never repeated.
- **Clear Done / Reset Queue / Open Output:** Clean up finished rows, reset all items back to `queued` (with confirmation), or open the output folder directly in Windows Explorer.

### Selection-Aware File Inspector, Quick Audition & Mini Cut-Map
Click any row in the queue to inspect it in the bottom **File Inspector** (click the chevron in its header to collapse/expand for maximum queue height; when multiple rows are selected, it switches to a compact **Selection Summary** showing combined duration, estimated savings, cached transcripts/cost, and VAD/status counts):
- **Quick Audition (`Space`):** Press `Space` or click **Audition** to listen to the selected queue file directly without opening the full editor.
- **Cut Map (`MiniTimelineCanvas`):** Visualizes kept speech (green), cut silence/regions (red), and cut filler words (amber) across the full file duration once VAD finishes.
- **Generated Outputs:** Click any output filename chip to reveal that file directly in Windows Explorer.
- **Pipeline Log & Diagnostics:** Displays probing details, VAD clip counts, savings percentages, `0s` speech warnings (files with zero speech detected log a warning and skip cleanly without stopping the batch), or full error messages.

---

## 7. Using the Integrated Interactive File Editor

**Double-click** any row in the queue (or click **Edit** / **Open in Editor**) to open the full single-file interactive editor without leaving Transcript Trimmer Batch. Cached Silero VAD, waveforms, and transcripts load immediately; if a file hasn't been analyzed yet, Silero VAD runs once and caches back into the batch queue.

### Editor Navigation, File Rename & Auto-Sync
- **Back to Queue** returns to the batch table; **Prev / Next (`<` / `>`)** steps through the queue in your current sort order.
- Click the **pen icon** next to the filename (or press `Shift+F2`, or `F2` with no word selected) to rename the file safely on disk via the wide Rename File modal while preserving all cached VAD, transcript, and playback state. Press `Ctrl+Shift+E` (or click the folder icon) to reveal the file in Windows Explorer.
- Every edit automatically syncs back to the batch queue (`350 ms` debounce + immediate flush on navigation), marks the file **Edited**, and queues it for your next **Run Batch** export (undoing or resetting back to baseline clears the **Edited** badge automatically).
- You can also click **Save `.ttrim` (`Ctrl+S`)** or **Export (`Ctrl+E`)** directly from the editor top bar for immediate single-file output. In the Export dialog, toggle between **Audio + Transcripts** and **Transcripts Only** (supporting both **Edited & Re-timed** and **Original Timeline** timestamps without running FFmpeg). Single-file export remembers your preferences and includes a **Close dialog automatically when export finishes** toggle (on by default; uncheck to keep the dialog open with exported file paths and **Show in Explorer**).

### Interactive Waveform & Playback
- **Visual Legend:** Green bars & boundary handles = kept segments; rose/red shading = cuts; blue curve (toggleable via `V`) = Silero VAD probability; dashed green/amber lines = Start/End thresholds.
- **Drag Cut Edges:** Hover any green segment edge (`↔`) and drag left/right with millisecond precision (live delta tooltip). Expanding creates a `keep` override; shrinking creates a `cut` override.
- **Select a Custom Range:** Hold **`Shift` + Drag** on the waveform, then click **Cut Range** (`Delete`), **Keep Range** (`R`), **Copy Range** (`Ctrl+C`), or **Export Range** (`Ctrl+Alt+E`, respecting current cuts inside the range).
- **Zoom & Pan:** Scroll mouse wheel over the waveform (up to `80x`), use `+` / `-` / `0`, or drag the minimap bar below the waveform.
- **Preview Edited vs. Play Original (`P`):** *Preview Edited* skips seamlessly over every cut region at 60 fps so you hear the exact final edit. Includes dual **Orig / Trim** timecodes, speed control (`0.5x`–`2.5x`), volume, and mute.

### Interactive Transcript Editing
- **Three Switchable Views:**
  - **Inline / Markup (`Ctrl+1`):** Struck-through cut words in place + clickable silence chips (`1.8s cut` / `0.5s kept`).
  - **Clean Edited (`Ctrl+2`):** Surviving edited text, with a **Show cuts / Hide cuts (`D`)** toggle in the header.
  - **Side-by-Side (`Ctrl+3`):** Full Original Transcript on the left vs. Trimmed Result on the right.
- **Cut, Restore, Copy, Export & Fix Typos:**
  - Click any word to seek; drag or `Shift+Click` to select a range; press `Delete`/`Backspace` to cut (adjacent selected words within `350 ms` group into one clean cut).
  - Press `R` or **`Alt+Click`** any cut word to restore it. Click any pause chip to toggle Cut/Kept.
  - Click **Copy** (`Ctrl+C`) to copy the selected transcript text to the clipboard, or click **Export** (`Ctrl+Alt+E`) to export just the selected span's audio and re-timed transcripts (respecting current cuts).
  - **Double-click** (or press `F2` on a selected word) to fix spelling inline (`Enter` save, `Esc` cancel) without affecting audio timing.
  - **Search & Bulk Cut (`Ctrl+F`):** Highlight every occurrence of a word or phrase and click **Cut Matches (N)**.
  - **Filler Words Drawer (`F`):** Customize per-file filler words, toggle **Highlight**, and click **Cut All Fillers (N)**.
  - **Undo / Redo (`Ctrl+Z` / `Ctrl+Y`):** Up to **60** edit snapshots per editing session.
  - **Context-Aware Right-Click Menu:** Right-click any transcript word (or multi-word selection), pause chip, waveform segment/cut/range, or editor workspace to access contextual actions (**Play from Here**, **Cut / Restore**, **Clear Manual Overrides** scoped to selected text, **Edit Word Spelling**, **Revert Typo**, **Add to Filler Words**, **Cut All Filler Words**, **Select All Words / Select Entire Timeline (`Ctrl+A`)**, **Copy Word / Segment / Edited Transcript / Original (Uncut) Transcript (`Ctrl+C`)**, **Set Range Start / Set Range End**, **Zoom to Selection / Segment**, **Export Selection / Export File / Export Transcripts Only**, **Cut All Occurrences**, **Toggle VAD Curve / Zoom**, **Undo/Redo**, and file actions). Native right-click stays active inside text inputs.

---

## 8. Per-File VAD Inheritance & Custom Overrides

Transcript Trimmer Batch makes it safe to mix global batch tuning with file-specific rescue edits:
- **Inheriting Batch VAD (default):** Every raw audio/video file stays linked to the Batch sidebar's VAD configuration. Adjusting the Batch sidebar updates cut-map previews for all inheriting files automatically.
- **Pinning a Custom VAD Override:** As soon as you adjust any VAD slider or preset inside a file's Interactive Editor (or import a `.ttrim` project), that file switches to **Custom VAD Override** (`Custom VAD` badge in the queue) and is **protected** from later Batch sidebar changes.
- **Reset to Batch:** Click **Reset to Batch** in the editor's VAD banner (or **Reset VAD to Batch** in the File Inspector) to discard the custom override and re-attach the file to the Batch sidebar.
- **Apply to Batch:** Click **Apply to Batch** in the editor's VAD banner to push the current file's tuned VAD settings out to the Batch sidebar default, updating all inheriting files in one click.

---

## 9. Saving Batch Projects (`.tbatch`), `.ttrim` Compatibility & Session Recovery

### Portable Batch Projects (`.tbatch`)
Save your entire working set at any time via **Save (`Ctrl+S`)** or **Save As… (`Ctrl+Shift+S`)** in the top bar (**File → Save Project / Save Batch Project As**):
- Stores the full queue list, Batch workflow/VAD/STT/output configuration, and every file's cached Silero VAD analysis, waveform peaks, OpenRouter transcript, custom VAD override, manual cuts/keeps, and inline typo fixes in a single gzip-compressed `.tbatch` file.
- Reopen anytime via **Open (`Ctrl+Alt+O`)**, the **Recent** dropdown next to **Open** (tracks up to 15 recently opened or saved `.tbatch` projects with paths, file counts, timestamps, and one-click stale entry removal), dragging and dropping the `.tbatch` file onto the window, or dragging it onto `Transcript Trimmer Batch.exe` — zero re-analysis or re-transcription required.
- Click **New (`Ctrl+N`)** to clear the queue and start a fresh batch project.

### `.ttrim` Compatibility with Single-File Transcript Trimmer
Every `.ttrim` file created by **Prep `.ttrim` Projects Only**, **Also save companion `.ttrim`**, or the editor's **Save `.ttrim`** uses the exact same `.ttrim` v1 schema as **[Transcript Trimmer](https://github.com/Hypercub3/Transcript-Trimmer)** — and `.ttrim` files saved in single-file Transcript Trimmer can be dropped directly into Transcript Trimmer Batch for bulk export.

### Automatic Previous-Session Recovery
While working, Transcript Trimmer Batch automatically checkpoints your active queue, settings, and per-file edits (debounced every `1.2s` and flushed on window close).
- On the next launch (when **On Startup** is set to **Show "Restore Previous Session" when opening**), a Restore card summarizes your previous queue (file count, sample filenames, last active time, total audio duration, done/edited/custom VAD/transcribed counts, and any missing source files).
- Click **Restore Previous Session** to pick up exactly where you left off, **Clean Queue** to start empty while keeping the snapshot available under **File → Restore Previous Session**, or **Dismiss & Clear** to erase the saved session.

---

## 10. Headless CLI Mode (`--batch`) & Automation

Click **CLI Command (`Ctrl+Shift+C`)** in the top bar to generate and copy a PowerShell command matching your current GUI configuration.

Run headless jobs from PowerShell or Windows Task Scheduler with no GUI window — automatically reusing bundled FFmpeg, Silero VAD v5, your saved custom presets, and your DPAPI-encrypted OpenRouter API key:

```powershell
& ".\Transcript Trimmer Batch.exe" --batch `
  --input "C:\Recordings\Season-04" `
  --output "C:\Recordings\Season-04\Trimmed" `
  --mode trim-export `
  --vad-preset natural `
  --transcribe --model "openai/whisper-large-v3-turbo" --cut-fillers `
  --format mp3 --bitrate 192 --lufs -16 `
  --transcripts txt,srt `
  --on-exists skip --workers 2
```

### Supported CLI Flags

| Flag | Values / Default | Description |
| --- | --- | --- |
| `--batch` | *(required)* | Enables headless CLI mode (no GUI window). |
| `--input`, `-i <path>` | *(repeatable)* | Input audio/video file, `.ttrim` project, or folder (scanned recursively). |
| `--output`, `-o <dir>` | *(blank = beside source)* | Output directory. |
| `--mode <mode>` | `trim-export` \| `prep-ttrim` \| `export-ttrim` | Workflow mode (default: `trim-export`). |
| `--vad-preset <id-or-name>` | `natural` \| `tight` \| `podcast` \| `aggressive` \| `<custom>` | Built-in or saved custom VAD preset name/ID. |
| `--start-threshold <val>` | `0.05` – `0.95` | Override Silero speech start probability threshold. |
| `--end-threshold <val>` | `0.05` – `0.95` | Override Silero speech end (hysteresis) probability threshold. |
| `--min-silence <ms>` | `50` – `4000` | Override minimum silence duration before trimming. |
| `--min-speech <ms>` | `30` – `1500` | Override minimum continuous speech burst to keep. |
| `--pre-pad <ms>` | `0` – `800` | Override pre-speech padding duration. |
| `--post-pad <ms>` | `0` – `800` | Override post-speech padding duration. |
| `--merge-gap <ms>` | `0` – `1500` | Override merge gap threshold between kept segments. |
| `--transcribe` | *(flag)* | Enable OpenRouter STT transcription. |
| `--model <model-id>` | `openai/whisper-large-v3-turbo` | OpenRouter STT model ID. |
| `--language <code>` | `auto` | Language code hint (e.g., `en`, `es`, `fr`). |
| `--diarize` | *(flag)* | Enable speaker diarization. |
| `--trim-before-transcribe` | *(flag)* | Skip VAD-cut silence before uploading audio to STT (packs speech with 250 ms spacers and remaps timestamps). |
| `--cut-fillers` / `--no-cut-fillers` | *(on by default when transcribing)* | Enable or disable automatic filler-word cutting. |
| `--fillers <csv>` | *(default filler list)* | Comma-separated filler words or multi-word phrases (e.g. `"um,uh,you know"`). |
| `--trim-word-gaps` | *(flag)* | Also trim inter-word transcript gaps exceeding Min Silence. |
| `--format <fmt>` | `mp3` \| `wav` \| `m4a` \| `flac` \| `ogg` | Output audio format (default: `mp3`). |
| `--bitrate <kbps>` | `32` – `512` (default: `192`) | Lossy audio bitrate. |
| `--crossfade <ms>` | `0` – `500` (default: preset value) | Splice crossfade duration in milliseconds. |
| `--lufs <target>` | `-40` to `-5` (e.g., `-16`, `-14`, `-19`) | Enable EBU R128 loudness normalization at target LUFS. |
| `--transcripts-only` / `--no-audio` | *(flag)* | Skip FFmpeg audio rendering and write only the selected transcript files. |
| `--transcript-timing <mode>` | `retimed` \| `original` (default: `retimed`) | Timestamp/content mode for transcript-only exports (`retimed` = cuts removed & timestamps shifted; `original` = all words kept with original timestamps). |
| `--transcripts <list>` | Comma-separated `txt,srt,vtt,json` | Transcript formats to write (default: `txt,srt`). |
| `--save-ttrim` | *(flag)* | Also write a companion `.ttrim` project per file. |
| `--pattern <tpl>` | `{name}_trimmed` | Output filename template (`{name}` = source base name). |
| `--on-exists <policy>` | `skip` \| `overwrite` \| `suffix` | Collision policy (default: `skip`). |
| `--flat` | *(flag)* | Do not mirror input subfolder structure in `--output`. |
| `--workers <1-4>` | `2` | Parallel local VAD/FFmpeg worker count. |
| `--retries <0-8>` | `3` | OpenRouter HTTP retry attempts with exponential backoff. |
| `--api-key <key>` | *(optional)* | Override OpenRouter API key (otherwise uses DPAPI stored key or `OPENROUTER_API_KEY`). |
| `--portable` | *(flag)* | Force Portable Mode (`./data/` next to executable). |
| `--help`, `-h` | *(flag)* | Print CLI usage help and exit with code `0`. |

**Exit Codes:** Returns `0` when all files succeed, skip, or finish with warnings; returns `1` if invalid arguments are supplied, no supported inputs are found, or any file fails.

---

## 11. Settings & Appearance

Open **Settings (`Ctrl+,`)** to configure:
- **OpenRouter API Key:** View current status (DPAPI-encrypted stored key, `OPENROUTER_API_KEY` env var, or not configured), save/clear your key, or test connectivity against the live catalog.
- **Default Filler Words:** Comma-separated default list (supports single words and multi-word phrases like `you know`) used for batch auto-cut fillers and new editor sessions.
- **On Startup:** Choose between **Show "Restore Previous Session" when opening (Default)** and **Always start with a clean queue**.
- **Appearance:** Switch between **Dark Studio** (default) and **Light Theme** (also toggleable via the Sun/Moon button or `Ctrl+Shift+L`).
- **Local Media Engines:** Displays detected paths for `FFmpeg`, `FFprobe`, `Silero VAD v5 ONNX (reusable CPU worker pool)`, and the active storage mode (Standard vs. Portable) and data directory path.

---

## 12. Keyboard Shortcuts & Mouse Gestures

### Batch Queue Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` | New Batch Project (clear queue) |
| `Ctrl+O` | Add Audio / Video Files |
| `Ctrl+Shift+O` | Add Folder (Recursive) |
| `Ctrl+Alt+O` | Open saved Batch Project (`.tbatch`) |
| `Ctrl+S` | Save Batch Project (`.tbatch`) |
| `Ctrl+Shift+S` | Save Batch Project As (`.tbatch`) |
| `Ctrl+Enter` | Start / Resume Batch |
| `↑` / `↓` | Move selection up / down in the Queue Table (`Shift+↑/↓` extends multi-select) |
| `Ctrl+A` | Select all visible rows in the Queue Table |
| `Enter` | Open the selected queue row in the Interactive Editor |
| `Space` | Quick audio audition of the selected queue row |
| `F2` | Rename the selected queue file on disk |
| `Delete` | Remove selected rows from the queue (does not delete files on disk) |
| `Ctrl+Shift+C` | Show Headless CLI Equivalent modal |
| `Ctrl+,` | Open Settings |
| `Ctrl+Shift+L` | Toggle Light / Dark theme |
| `?` or `Ctrl+/` | Open searchable Keyboard Shortcuts reference |

### Interactive File Editor Shortcuts

Press **`?`** or **`Ctrl+/`** (or click the **Keyboard** icon) in either the Queue or Interactive Editor to open the **searchable Keyboard Shortcuts reference**.

#### Navigation (Back & Forward)
| Shortcut | Action |
| --- | --- |
| `←` / `→` or `J` / `L` | Move backward / forward 5 seconds |
| `Shift+←` / `Shift+→` | Jump backward / forward 15 seconds |
| `Alt+←` / `Alt+→` | Fine nudge backward / forward 0.5 seconds |
| `[` / `]` | Jump to previous / next kept speech segment |
| `Home` / `End` | Jump to start / end of recording |
| `Alt+PageUp` / `Alt+PageDown` | Save edits and jump to previous / next file in queue |

#### Playback
| Shortcut | Action |
| --- | --- |
| `Space` or `K` | Play / Pause audio |
| `P` | Toggle **Preview Edited** vs. **Play Original** |
| `,` / `.` *(or `<` / `>`)* | Decrease / increase playback speed (`0.5x`–`2.5x`) |
| `M` | Mute / Unmute audio |
| `↑` / `↓` | Volume up / down (±10%) |

#### Transcript, Waveform & Editor Workflow
| Shortcut | Action |
| --- | --- |
| `Delete` / `Backspace` | Cut selected transcript words or Shift-dragged waveform range |
| `R` | Restore / Keep selected transcript words or waveform range |
| `Ctrl+A` | Select all visible transcript words (or entire waveform timeline if untranscribed) |
| `Ctrl+C` | Copy selected transcript words (or transcript text / time range in a waveform range) to clipboard |
| `Ctrl+Alt+E` | Export selected transcript words or waveform range (respecting current cuts) |
| `F2` | Edit typo inline on the currently selected word (or rename file if no word is selected) |
| `Shift+F2` | Rename active file on disk (always opens Rename File modal in Editor) |
| `Ctrl+Shift+E` | Show active file in Windows Explorer |
| `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) | Undo / Redo (up to 60 snapshots) |
| `Ctrl+F` | Focus transcript search box |
| `D` | Show / Hide all cut words and filler words in Clean & Side-by-Side views |
| `F` | Toggle **Filler Words** drawer |
| `+` (`=`) / `-` / `0` | Waveform Zoom In / Zoom Out / Reset Zoom (`1x`) |
| `V` | Toggle **Silero VAD curve** overlay |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | Switch to **Inline / Markup**, **Clean Edited**, or **Side-by-Side Diff** view |
| `Ctrl+S` / `Ctrl+T` / `Ctrl+E` | Save `.ttrim` project / Transcribe active file / Export active file |
| `Esc` | Close open modal, clear selection, blur search, or close Fillers drawer |

### Mouse Gestures

| Where | Gesture | Action |
| --- | --- | --- |
| **Queue Row** | Click | Select item in the bottom File Inspector |
| **Queue Row** | Double-click | Open file in the full Interactive Editor |
| **Queue Header** | Click | Cycle sort (Ascending → Descending → Default queue order) |
| **Queue Header Divider** | Drag / Double-click / `Shift`+Double-click | Resize column / auto-fit column to content / reset all columns |
| **Waveform** | Click | Seek playhead to clicked time |
| **Waveform** | Drag green segment edge | Fine-tune cut boundary (millisecond precision) |
| **Waveform** | `Shift` + Drag | Select custom time range to Cut or Keep |
| **Waveform** | Mouse Wheel | Zoom in / out around cursor (up to 80x) |
| **Waveform / Transcript / Editor** | Right-click | Open context-aware menu for the clicked word, pause chip, segment/range, or file |
| **Minimap** | Click or Drag | Pan the zoomed waveform viewport |
| **Transcript Word** | Click / Drag / `Shift`+Click | Seek or select contiguous range of words |
| **Transcript Word** | `Alt` + Click *(cut word)* | Immediately restore (keep) that cut word |
| **Transcript Word** | Double-click | Edit word spelling inline (`Enter` save, `Esc` cancel) |
| **Silence Chip** | Click | Toggle pause between Cut and Kept |

---

## 13. Troubleshooting

### "ffmpeg not found" or "ffprobe not found"
- Open **Settings (`Ctrl+,`)** and inspect **Local Media Engines** at the bottom.
- If running from a source checkout, run `npm run prepare:ffmpeg` to stage static Windows binaries into `resources/bin/`, or install FFmpeg on `PATH` (`winget install Gyan.FFmpeg`, `choco install ffmpeg`, or `scoop install ffmpeg`) and restart.

### "No OpenRouter API key found" or HTTP 401/402 errors
- Verify your OpenRouter API key in **Settings** and click **Test** (or confirm `OPENROUTER_API_KEY` / `--api-key` for CLI jobs).
- Make sure your OpenRouter account has available credits for the selected STT model.

### Rate limits (`429`) or temporary timeouts during large batches
- OpenRouter requests automatically retry (`3×` by default, configurable up to `8×` via `--retries`) with exponential backoff and `Retry-After` handling.
- If any item still fails after retries, click **Retry Failed** — cached Silero VAD results are preserved so failed files resume immediately from the OpenRouter stage. Lowering **Local VAD / FFmpeg Workers** from `4` to `1–2` also reduces concurrent API pressure.

### A file finishes with `warning` ("Skipped · 0s speech")
- Silero VAD detected no speech frames above your **Start Threshold** (check the peak probability reported in the File Inspector log).
- Double-click the file to open it in the Interactive Editor, inspect the blue VAD probability curve, lower **Speech Start/End Threshold** (which pins a **Custom VAD** override for that file only), and return to the queue to export.

### Restoring a previous session or `.tbatch` / `.ttrim` reports missing source files
- `.tbatch` and `.ttrim` files reference original audio/video files by path (`sourceFilePath`) rather than embedding raw media. Ensure the original media files have not been moved, renamed, or disconnected from an external/network drive.
