# Glossary of Audio, VAD, Batch & AI Terms

A plain-English reference for the technical terms you will encounter while using and personalizing **Transcript Trimmer Batch**.

---

## Audio & Signal Processing

**Bitrate (`kbps`)**
: The amount of data stored per second of compressed (lossy) audio, measured in kilobits per second. Higher bitrates preserve more detail at the cost of larger files. For spoken word, `128–192 kbps` is generally transparent (and `96 kbps` works well for compact voice archives).

**Crossfade (`Splice Crossfade`)**
: A brief, smooth volume transition where the outgoing clip fades out while the incoming clip fades in simultaneously. Transcript Trimmer Batch uses a triangular crossfade (default `15 ms`, capped at 40% of each neighboring clip) to prevent harsh clicks or pops at cut boundaries.

**dBFS / dBTP (Decibels Full Scale / True Peak)**
: Measures digital audio amplitude relative to the maximum possible level (`0 dBFS`). Exceeding `0 dBTP` (True Peak) causes digital clipping/distortion, especially after MP3/AAC encoding — which is why the built-in loudness normalizer enforces a `-1.5 dBTP` safety ceiling.

**FFmpeg / FFprobe**
: Open-source command-line media engines bundled locally with Transcript Trimmer Batch. `ffprobe` inspects file metadata (duration, codec, sample rate) when scanning your queue; `ffmpeg` decodes audio for Silero VAD, extracts audio from video files, slices chunks for transcription, and renders final exported audio with crossfades and loudness normalization.

**Lossless vs. Lossy Audio**
: **Lossless** formats (`WAV`, `FLAC`) preserve 100% of the original audio waveform without throwing away data (ideal for editing or archiving). **Lossy** formats (`MP3`, `M4A/AAC`, `OGG`) remove subtle frequencies humans barely hear to create much smaller files (ideal for publishing and sharing).

**LUFS & EBU R128 (`Loudness Normalization`)**
: *Loudness Units relative to Full Scale* — a broadcast standard (EBU R128) for measuring **perceived human loudness** rather than raw peak volume. Common targets: `-14 LUFS` (YouTube/streaming), `-16 LUFS` (podcasts), `-19 LUFS` (mono speech), and `-23 LUFS` (broadcast TV/radio).

**Non-Destructive Editing**
: Editing that never alters your original source files. Transcript Trimmer Batch stores your VAD parameters and manual Cut/Keep overrides as lightweight metadata and computes the trimmed result live, so you can undo, restore, or adjust anything before exporting.

**PCM (`Pulse-Code Modulation`)**
: Uncompressed raw digital audio samples representing the exact waveform amplitude over time. Transcript Trimmer Batch decodes files to `16 kHz` mono 32-bit float PCM in memory to feed the Silero VAD worker pool and compute waveform peaks.

**Sample Rate (`Hz` / `kHz`)**
: How many times per second an audio wave is measured. Music/video typically uses `44.1 kHz` or `48 kHz`; neural speech models like Silero VAD and Whisper operate at `16 kHz`, which captures all frequencies needed for human speech intelligibility.

**Zero-Crossing Discontinuity**
: An abrupt vertical jump in waveform amplitude created when two audio clips are joined without matching levels — heard by the human ear as an audible click or pop. Eliminated by applying a short **Crossfade**.

---

## Voice Activity Detection (VAD) & Worker Pool

**Hysteresis**
: Using two thresholds — a higher **Speech Start Threshold** to turn speech detection *on*, and a lower **Speech End Threshold** to turn it *off*. Hysteresis prevents rapid chattering on/off during brief volume dips between syllables and protects soft word endings.

**ONNX (`Open Neural Network Exchange`)**
: An open, cross-platform format for running trained AI models locally. Transcript Trimmer Batch bundles `silero_vad.onnx` (~2.2 MB) and executes it offline via `onnxruntime-node`.

**Per-File VAD Inheritance & Custom VAD Override**
: By default, every audio/video file in your batch queue inherits the Batch sidebar's VAD configuration. Adjusting any VAD slider inside a file's Interactive Editor pins a protected **Custom VAD** override to that file only so subsequent Batch sidebar tweaks will not overwrite it.

**Pre-Speech Pad / Post-Speech Pad**
: Milliseconds of audio intentionally preserved immediately before a detected speech segment starts (protecting quiet opening consonants like *p, t, k, s*) and immediately after it ends (preserving natural syllable decay and room tone).

**Silero VAD (Voice Activity Detection)**
: A neural network specifically trained to distinguish human speech from silence, background hum, clicks, music, and non-speech noises. Unlike a simple volume gate, it outputs a speech probability (`0%–100%`) for every `32 ms` frame.

**VAD Worker Pool (`1–4` Parallel Workers)**
: A pool of persistent background CPU threads in Transcript Trimmer Batch that load the Silero ONNX session once and reuse it across all queued files, dramatically accelerating multi-file batches while capping RAM usage.

---

## Transcription & Subtitles

**Exponential Backoff & Retries**
: When a cloud STT API returns a rate limit (`HTTP 429`) or temporary server/network error (`408`/`5xx`), Transcript Trimmer Batch waits progressively longer between retries (honoring `Retry-After` headers when provided) instead of failing the file immediately.

**Forced / Word-Level Alignment (`[Words]`)**
: Timestamps attached to every single spoken word (`start` and `end` in seconds), enabling accurate automatic filler-word cutting, text-selection cuts, karaoke highlighting, and word-gap pause trimming.

**Segment-Level Estimation (`[Segment-only]`)**
: A fallback used when an STT provider only returns timestamps for whole sentences/phrases. Transcript Trimmer Batch proportionally estimates each word's timestamps by character length so interactive editing still works.

**Speaker Diarization (`Diarize`)**
: The process of identifying *"who spoke when"* in an audio recording and tagging words/segments with speaker labels (`Speaker 1`, `Speaker 2`, etc.).

**SRT (SubRip) vs. VTT (WebVTT)**
: The two most widely used plain-text subtitle formats. **SRT** uses comma-separated milliseconds (`00:01:02,500`) and `[Speaker]` text prefixes; **WebVTT** starts with `WEBVTT`, uses period-separated milliseconds (`00:01:02.500`), and supports native `<v Speaker>...</v>` voice tags for web players.

**STT (`Speech-to-Text`)**
: AI models that convert spoken audio into written text and timestamps (e.g., OpenAI Whisper, Deepgram Nova, Mistral Voxtral), accessed in Transcript Trimmer Batch via OpenRouter.

---

## Batch Processing, Projects & Security

**Collision Policy (`Skip` / `Overwrite` / `Auto-suffix`)**
: Controls what happens when a batch output file already exists on disk. `Skip (Resume)` skips finished outputs so interrupted jobs resume cleanly; `Overwrite` replaces existing files; `Auto-suffix` appends `_1`, `_2`, etc.

**DPAPI (`Windows Data Protection API`)**
: Windows' built-in OS-level encryption tied to your Windows user account. Transcript Trimmer Batch uses Electron's `safeStorage` (backed by DPAPI) to encrypt your OpenRouter API key before saving it locally, and shares that encrypted key between the GUI and headless `--batch` CLI.

**Headless CLI (`--batch`)**
: Running `Transcript Trimmer Batch.exe --batch ...` from PowerShell or Windows Task Scheduler without opening a GUI window — ideal for overnight folders, watch scripts, or repeatable automation pipelines.

**Portable Mode**
: Self-contained execution (triggered by the portable `.exe`, a sibling `portable.flag`, `--portable`, or `TRANSCRIPT_TRIMMER_BATCH_PORTABLE=1`) that keeps all settings, encrypted secrets, previous-session snapshots, logs, and temp caches inside a local folder beside the executable rather than host `%APPDATA%` / `%TEMP%`.

**`.tbatch` Batch Project File**
: Transcript Trimmer Batch's gzip-compressed JSON archive for an entire batch working set. It saves the queue list, batch/export settings, and every file's cached Silero VAD probabilities, waveform peaks, transcripts, custom VAD overrides, manual cuts/keeps, and inline typo edits.

**`.ttrim` Single-File Project File**
: The gzip-compressed JSON single-file project format shared with **[Transcript Trimmer](https://github.com/Hypercub3/Transcript-Trimmer)**. It saves a link to one source media file plus its VAD settings, manual overrides, cached Silero VAD probabilities, waveform peaks, transcript, and typo edits — letting you prep files in batch and review them later with zero re-analysis or re-transcription.
