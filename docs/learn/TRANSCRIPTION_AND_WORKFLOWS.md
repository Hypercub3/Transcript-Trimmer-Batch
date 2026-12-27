# Transcription Models, Batch Workflows & Privacy Guide

This educational guide explains how **OpenRouter Speech-to-Text** works inside **Transcript Trimmer Batch**, how to choose the best model and estimate batch costs up front, step-by-step workflow recipes for real-world batch pipelines (GUI, hybrid interactive polish, and headless CLI), and exactly what stays local on your computer versus what goes to the cloud.

*(For a quick reference of UI controls, shortcuts, and CLI flags, see the functional [User Guide](../USER_GUIDE.md).)*

---

## Table of Contents

1. [How Speech-to-Text Timestamps Work (`[Words]` vs. `[Segment-only]`)](#1-how-speech-to-text-timestamps-work-words-vs-segment-only)
2. [Choosing an OpenRouter STT Model](#2-choosing-an-openrouter-stt-model)
3. [Language Hints, Diarization, Chunking & Retry Resilience](#3-language-hints-diarization-chunking--retry-resilience)
4. [Real-World Batch Workflow Cookbook](#4-real-world-batch-workflow-cookbook)
5. [Privacy, Security & Cost Transparency](#5-privacy-security--cost-transparency)

---

## 1. How Speech-to-Text Timestamps Work (`[Words]` vs. `[Segment-only]`)

When Transcript Trimmer Batch automatically cuts filler words (`um`, `uh`, `you know`), trims transcript word gaps, or lets you delete sentences in the integrated Interactive Editor, it relies on accurate start and end timestamps (in seconds) for every spoken word.

OpenRouter STT models return timestamps in one of two ways:

1. **Word-Level Timestamps (`[Words]` badge — Recommended):**
   - The transcription model aligns **every individual word** to the audio (`"hello": 1.12s–1.44s`, `"world": 1.48s–1.90s`).
   - Automatic batch filler-word removal (`Auto-cut filler words` / `--cut-fillers`), **Transcript Word-Gap Trimming**, karaoke follow-along, and single-word cuts in the Interactive Editor are all frame-accurate.
2. **Segment-Level Timestamps (`[Seg]` / `[Segment-only]` badge — Fallback):**
   - Some models only return sentence/phrase timestamps (`"Hello world, welcome back": 1.12s–3.40s`).
   - Rather than failing, Transcript Trimmer Batch **proportionally estimates** each word's duration across the segment by character length (and displays a notice banner inside the Interactive Editor).
   - This works for plain transcripts or whole-sentence edits, but **avoid `[Segment-only]` models when using unattended batch `Auto-cut filler words` or `Also trim transcript word gaps`**, because estimated word boundaries can clip neighboring words.

---

## 2. Choosing an OpenRouter STT Model

Transcript Trimmer Batch pulls the live catalog from OpenRouter (`GET /api/v1/audio/transcriptions/models`) and sorts `[Words]`-capable models to the top, showing per-minute pricing so the top bar can calculate your estimated batch cost before you click **Run Batch** or **Transcribe All**.

| Model Family | Strengths | Best For |
| --- | --- | --- |
| **OpenAI Whisper Large v3 Turbo** *(default)* | Very fast, strong accuracy, reliable word-level timestamps, low cost (~`$0.0025/min`). | High-volume batches, course libraries, YouTube videos, voice memos. |
| **OpenAI Whisper Large v3** | Higher accuracy on heavy accents, technical jargon, and non-English languages (slightly slower than Turbo). | Multilingual batches, technical lectures, accented speech. |
| **Deepgram Nova 3 / Nova 2** | Ultra-low latency, crisp word timestamps, native **Speaker Diarization** (`[Diarize]`). | Multi-speaker podcast seasons, interviews, and meeting folders needing speaker labels. |
| **Mistral Voxtral Mini** | Fast, low-cost transcription with timestamps and diarization support. | Lightweight alternative for conversational batches and multi-speaker clips. |

> **Tip:** Check both the `[Words]` / `[Diarize]` tags in the model dropdown and the live `Est. OpenRouter: ~$X.XX` pill in the top bar before starting a large batch.

---

## 3. Language Hints, Diarization, Chunking & Retry Resilience

### Why Setting a Language Hint Helps
By default, **Language** is set to `Auto-detect`. While convenient for mixed-language folders, auto-detection can occasionally misclassify short clips, heavy accents, or noisy files. If an entire batch is in one language (e.g., English), selecting that language explicitly improves accuracy and consistency across every file.

### How Speaker Diarization Works (and Its Limits)
Checking **Diarize** (or `--diarize` in CLI) asks the STT provider to label who is speaking (`Speaker 1`, `Speaker 2`, etc.). When returned by a `[Diarize]` model:
- Speaker labels appear as paragraph breaks in the Interactive Editor.
- Exported `.txt` files prefix paragraphs with `Speaker 1: ...`.
- Exported `.srt` files prefix cues with `[Speaker 1] ...`, and `.vtt` files use standard `<v Speaker 1>...</v>` voice tags.

**Practical limits of diarization:**
- **Overlapping speech (crosstalk):** When two speakers talk simultaneously on a single mixed track, diarization models may assign both voices to one speaker.
- **Chunk boundaries on long files:** On multi-chunk recordings (> ~7 minutes), speaker IDs are assigned independently per chunk by the provider, so `Speaker 1` and `Speaker 2` can occasionally swap labels across a chunk boundary on very long files.

### Smart Silence-Boundary Chunking & Automatic Retries
Cloud STT APIs enforce upload size limits (~25 MB), request timeouts (~60–90 seconds), and per-minute rate limits (`HTTP 429`). Transcript Trimmer Batch handles long files and large queues automatically:
1. **VAD-Guided Chunking:** Files longer than ~7 minutes split every ~6 minutes (`360s`) by scanning a `±45s` window in the already-computed Silero VAD curve to pick the quietest ~220 ms pause — avoiding mid-word splits. Each chunk encodes to compact `16 kHz` mono `64 kbps` MP3 (~2.8 MB per 6 minutes).
2. **Exponential-Backoff Retries:** If OpenRouter returns HTTP `408`, `429`, `5xx`, a timeout, or a transient socket error, the chunk automatically retries (up to `3×` in GUI; `0–8×` via `--retries` in CLI) using exponential backoff (or the server's `Retry-After` header).
3. **Stage Checkpoints:** If a file still fails after retries, its local Silero VAD result stays cached in memory — clicking **Retry Failed** skips VAD and resumes directly at transcription.

---

## 4. Real-World Batch Workflow Cookbook

### Recipe 1: End-to-End Podcast Season Cleanup (Trim + Fillers + LUFS + Captions)
*Goal: Process 15 podcast episodes into consistent `-16 LUFS` MP3s with filler words removed and show-notes transcripts.*
1. Drag your podcast season folder onto Transcript Trimmer Batch (subfolders scan recursively).
2. Set Workflow Mode to **1. Trim & Export**.
3. Pick **Podcast / Relaxed** preset (`Min Silence: 900 ms`, `Pre/Post Pad: 200/250 ms`, `Crossfade: 20 ms`).
4. Enable **OpenRouter STT**, pick `deepgram/nova-3` (with **Diarize** checked) or `openai/whisper-large-v3-turbo`, set **Language**, and keep **Auto-cut filler words** enabled.
5. Check the top-bar preflight estimate (`Est. OpenRouter: ~$X.XX`).
6. Under **Output & Execution**, choose **MP3 192 kbps**, **Loudness Normalization → `-16 LUFS`** (or `-19 LUFS` for mono), check **TXT** and **SRT** (or **VTT**), optionally check **Also save companion `.ttrim` project per file**, choose an Output Folder, and leave **If File Exists** on **Skip (Resume)**.
7. Click **Run Batch**. Inspect the mini cut-maps in the File Inspector; double-click any episode that needs manual tweaks, edit it, and click **Run Batch** again (only edited files re-export).

### Recipe 2: Overnight Prep + Interactive Human Polish (Best for High-Stakes Videos & Courses)
*Goal: Eliminate waiting during interactive editing by pre-computing Silero VAD and OpenRouter transcripts overnight, then polishing every file by hand in the morning.*
1. Add your entire course or YouTube folder to the queue.
2. **Option A (In-App Working Set):** Click **Transcribe All** to run Silero VAD + OpenRouter STT across all selected files without exporting audio yet, then save a `.tbatch` project (`Ctrl+S`).
   **Option B (Standalone `.ttrim` Projects):** Choose **2. Prep `.ttrim` Projects Only**, enable OpenRouter STT, and click **Run Batch** to write a `.ttrim` project next to each recording (openable later in either **Transcript Trimmer Batch** or single-file **Transcript Trimmer**).
3. Next morning, double-click the first file to enter the Interactive Editor — waveform, VAD curve, and transcript load immediately.
4. Cut bad takes, review highlighted fillers, fix brand/technical typos inline (`F2` or double-click), and use **Prev / Next** in the editor header to step rapidly through every file in the queue.
5. Return to the queue (or switch to **3. Batch Export `.ttrim` Files** if you used Option B), pick your export format (`WAV` for NLEs or `MP3`/`M4A` + `.srt` + `-14 LUFS` for YouTube), and click **Run Batch**.

### Recipe 3: Calibrating One Sample File for a Heterogeneous Folder
*Goal: Dial in perfect VAD settings on one recording, apply them to the whole batch, while rescuing one unusually noisy outlier.*
1. Drop the folder into the queue and double-click a typical file to open the Interactive Editor.
2. Turn on **Preview Edited** and adjust **Start/End Threshold**, **Min Silence**, and **Pre/Post Pad** while listening until pacing feels natural.
3. Click **Apply to Batch** in the editor's VAD banner — every inheriting file in the queue adopts those settings immediately.
4. Use **Prev / Next** to spot-check any file that logged a `0s speech` warning or came from a noisier mic; adjust its sliders (which pins a protected **Custom VAD** override for that file only).
5. Click **Back to Queue** and **Run Batch**.

### Recipe 4: 100% Offline, Free Bulk Silence Removal (No API Key)
*Goal: Strip dead air from dozens of lectures, meetings, or voice notes with zero cloud calls or API cost.*
1. Leave **OpenRouter STT** unchecked (top bar confirms `100% Offline ($0.00)`).
2. Select a built-in or custom preset (*Natural Conversation*, *Tight / Jump-Cut*, or *Aggressive Noise Rejection*) and set **Local VAD / FFmpeg Workers** to `2–4`.
3. Set your output format, optional LUFS normalization, and Output Folder, then click **Run Batch**.

### Recipe 5: Automated Nightly Headless CLI Pipeline (PowerShell / Task Scheduler)
*Goal: Process newly recorded files automatically every night without opening a GUI window.*
1. Configure your desired workflow, preset, format, and output path in the GUI once, then click **CLI Command (`Ctrl+Shift+C`)** to copy the exact PowerShell command.
2. Schedule it in Windows Task Scheduler using `--on-exists skip` so previously processed recordings are skipped cleanly while new ones are trimmed:

```powershell
& "C:\Tools\Transcript Trimmer Batch\Transcript Trimmer Batch.exe" --batch `
  --input "D:\Recordings\Inbox" `
  --output "D:\Recordings\Processed" `
  --mode trim-export `
  --vad-preset natural `
  --format mp3 --bitrate 192 --lufs -16 `
  --on-exists skip --workers 2
```

---

## 5. Privacy, Security & Cost Transparency

### What Stays Local vs. What Goes to OpenRouter

| Operation | Where It Runs | Network / Data Sent |
| --- | --- | --- |
| Recursive folder scanning & `ffprobe` inspection | **100% Local** | None |
| Silero VAD v5 neural worker pool (ONNX CPU) | **100% Local** | None |
| Waveform peaks, cut-map previews & `ttrim-media://` editor playback | **100% Local** | None |
| Batch/editor sliders, manual edits, `.ttrim` & `.tbatch` saves, session autosave | **100% Local** | None |
| Final FFmpeg batch/single audio export & subtitle generation | **100% Local** | None |
| OpenRouter API key storage | **100% Local** (encrypted via Windows DPAPI) | Sent only as `Authorization: Bearer` header to `openrouter.ai` |
| Fetching STT model catalog & pricing | Cloud (`openrouter.ai`) | `GET /api/v1/audio/transcriptions/models` (no audio sent) |
| Running **Transcribe All**, **Run Batch** (with STT enabled), or Editor **Transcribe** | Cloud (`openrouter.ai` → selected STT provider) | Compressed `16 kHz` mono `64 kbps` MP3 chunks + model/language/diarize options |

### Managing Batch Transcription Costs
- **Preview cost before running:** The top bar calculates `Est. OpenRouter: ~$X.XX` from the selected files' probed durations before any network call is made.
- **No accidental re-transcription:** Cached transcripts are reused across **Retry Failed**, interactive editing, subsequent **Run Batch** exports, restored sessions, reopened `.tbatch` projects, and `.ttrim` imports.
- **Use `--on-exists skip` (Skip / Resume):** When re-running a folder that already has exported outputs, skipped items never trigger OpenRouter STT or FFmpeg.
- **Offline mode is completely free:** Leaving **OpenRouter STT** disabled runs 100% locally on your CPU at `$0.00`.
