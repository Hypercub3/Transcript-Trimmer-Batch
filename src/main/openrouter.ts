import fs from 'node:fs';
import path from 'node:path';
import {
  OpenRouterSttModel,
  TimeInterval,
  TranscribeOptions,
  TranscribeProgress,
  TranscriptData,
  TranscriptSegment,
  VadAnalysisData,
  WordToken,
} from '../shared/types';
import { getCacheDir, sliceAudioChunkForStt, sliceTrimmedAudioChunkForStt } from './ffmpeg';

export const STT_STITCH_GAP_SEC = 0.25;

export interface TrimmedChunkSegment {
  sourceStart: number;
  sourceEnd: number;
  chunkStart: number;
  chunkEnd: number;
}

export interface TrimmedAudioChunkPlan {
  segments: TrimmedChunkSegment[];
  chunkDuration: number;
}

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

const FALLBACK_STT_MODELS: OpenRouterSttModel[] = [
  {
    id: 'openai/whisper-large-v3-turbo',
    name: 'OpenAI Whisper Large v3 Turbo',
    description: 'Fast, accurate transcription with word-level timestamps.',
    supportsWordTimestamps: true,
    supportsDiarization: false,
    pricingLabel: '$0.0025/min',
    pricingPerMinuteUsd: 0.0025,
    provider: 'openai',
  },
  {
    id: 'openai/whisper-1',
    name: 'OpenAI Whisper-1',
    description: 'Standard Whisper transcription with word and segment timestamps.',
    supportsWordTimestamps: true,
    supportsDiarization: false,
    pricingLabel: '$0.0060/min',
    pricingPerMinuteUsd: 0.006,
    provider: 'openai',
  },
  {
    id: 'openai/whisper-large-v3',
    name: 'OpenAI Whisper Large v3',
    description: 'High-accuracy multilingual transcription with word timestamps.',
    supportsWordTimestamps: true,
    supportsDiarization: false,
    pricingLabel: '$0.0060/min',
    pricingPerMinuteUsd: 0.006,
    provider: 'openai',
  },
  {
    id: 'deepgram/nova-3',
    name: 'Deepgram Nova 3',
    description: 'Low-latency speech recognition with word timestamps and diarization.',
    supportsWordTimestamps: true,
    supportsDiarization: true,
    pricingLabel: '$0.0043/min',
    pricingPerMinuteUsd: 0.0043,
    provider: 'deepgram',
  },
  {
    id: 'deepgram/nova-2',
    name: 'Deepgram Nova 2',
    description: 'Speech-to-text with word-level timing and speaker diarization.',
    supportsWordTimestamps: true,
    supportsDiarization: true,
    pricingLabel: '$0.0043/min',
    pricingPerMinuteUsd: 0.0043,
    provider: 'deepgram',
  },
  {
    id: 'mistralai/voxtral-mini-latest',
    name: 'Mistral Voxtral Mini',
    description: 'Mistral transcription model with timestamps and diarization support.',
    supportsWordTimestamps: true,
    supportsDiarization: true,
    pricingLabel: '$0.0020/min',
    pricingPerMinuteUsd: 0.002,
    provider: 'mistralai',
  },
];

function inferCapabilities(raw: Record<string, unknown>, id: string): {
  wordTimestamps: boolean;
  diarization: boolean;
} {
  const lowerId = id.toLowerCase();
  let explicitWordSupport: boolean | null = null;
  let explicitDiarizeSupport = false;

  if (Array.isArray(raw.output_modalities)) {
    for (const mod of raw.output_modalities) {
      if (!mod || typeof mod !== 'object') continue;
      const m = mod as Record<string, unknown>;
      const sp = m.supported_parameters;
      if (sp && typeof sp === 'object' && !Array.isArray(sp)) {
        const spObj = sp as Record<string, unknown>;
        const tg = spObj.timestamp_granularities as
          | { items?: { values?: unknown[] }; values?: unknown[] }
          | undefined;
        const vals = tg?.items?.values ?? tg?.values;
        if (Array.isArray(vals)) {
          explicitWordSupport = vals.map((v) => String(v).toLowerCase()).includes('word');
        }
        if ('diarize' in spObj || 'diarization' in spObj || 'speaker_labels' in spObj) {
          explicitDiarizeSupport = true;
        }
      }
    }
  }

  const desc = typeof raw.description === 'string' ? raw.description.toLowerCase() : '';
  const wordTimestamps =
    explicitWordSupport !== null
      ? explicitWordSupport
      : desc.includes('word-level timestamp') ||
        desc.includes('word timestamp') ||
        lowerId.includes('whisper') ||
        lowerId.includes('deepgram') ||
        lowerId.includes('nova') ||
        lowerId.includes('voxtral') ||
        lowerId.includes('scribe') ||
        lowerId.includes('assembly');

  const diarization =
    explicitDiarizeSupport ||
    desc.includes('diariz') ||
    lowerId.includes('diarize') ||
    lowerId.includes('deepgram') ||
    lowerId.includes('nova') ||
    lowerId.includes('scribe') ||
    lowerId.includes('voxtral');

  return { wordTimestamps, diarization };
}

function parsePricing(pricing: unknown): { label?: string; perMinuteUsd?: number } {
  if (!pricing || typeof pricing !== 'object') return {};
  const p = pricing as Record<string, unknown>;
  const perMin = Number(p.audio_minute ?? p.per_minute ?? p.minute);
  if (Number.isFinite(perMin) && perMin > 0) {
    return { label: `$${perMin.toFixed(4)}/min`, perMinuteUsd: perMin };
  }
  const perSec = Number(p.audio_second ?? p.second ?? p.audio);
  if (Number.isFinite(perSec) && perSec > 0) {
    const pm = perSec * 60;
    return { label: `$${pm.toFixed(4)}/min`, perMinuteUsd: pm };
  }
  return {};
}

export async function listOpenRouterSttModels(apiKey?: string | null): Promise<{
  models: OpenRouterSttModel[];
  fromLiveCatalog: boolean;
  warning?: string;
}> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'HTTP-Referer': 'https://transcript-trimmer-batch.local',
    'X-Title': 'Transcript Trimmer Batch',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const res = await fetch(`${OPENROUTER_BASE}/audio/transcriptions/models`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      return {
        models: FALLBACK_STT_MODELS,
        fromLiveCatalog: false,
        warning: `OpenRouter STT catalog returned HTTP ${res.status}; showing built-in STT models.`,
      };
    }

    const json = (await res.json()) as Record<string, unknown> | unknown[];
    const rawList: unknown[] = Array.isArray(json)
      ? json
      : Array.isArray((json as Record<string, unknown>).data)
        ? ((json as Record<string, unknown>).data as unknown[])
        : Array.isArray((json as Record<string, unknown>).models)
          ? ((json as Record<string, unknown>).models as unknown[])
          : [];

    if (rawList.length === 0) {
      return {
        models: FALLBACK_STT_MODELS,
        fromLiveCatalog: false,
        warning: 'OpenRouter returned an empty STT model list; showing built-in defaults.',
      };
    }

    const models: OpenRouterSttModel[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = String(obj.id ?? obj.slug ?? '').trim();
      if (!id) continue;
      const name = String(obj.name ?? id);
      const description = typeof obj.description === 'string' ? obj.description : undefined;
      const caps = inferCapabilities(obj, id);
      const pricing = parsePricing(obj.pricing);
      models.push({
        id,
        name,
        description,
        supportsWordTimestamps: caps.wordTimestamps,
        supportsDiarization: caps.diarization,
        pricingLabel: pricing.label,
        pricingPerMinuteUsd: pricing.perMinuteUsd,
        provider: id.includes('/') ? id.split('/')[0] : undefined,
      });
    }

    models.sort((a, b) => {
      if (a.supportsWordTimestamps !== b.supportsWordTimestamps) {
        return a.supportsWordTimestamps ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    return { models, fromLiveCatalog: true };
  } catch (err) {
    return {
      models: FALLBACK_STT_MODELS,
      fromLiveCatalog: false,
      warning: `Could not reach OpenRouter STT catalog (${err instanceof Error ? err.message : String(err)}); showing built-in defaults.`,
    };
  }
}

export function planAudioChunks(
  totalDuration: number,
  vad: VadAnalysisData | null,
  targetChunkSec = 360,
  searchRadiusSec = 45
): TimeInterval[] {
  if (totalDuration <= targetChunkSec + 60) {
    return [{ start: 0, end: totalDuration }];
  }

  const chunks: TimeInterval[] = [];
  let cursor = 0;

  while (cursor < totalDuration - 0.1) {
    const remaining = totalDuration - cursor;
    if (remaining <= targetChunkSec + 60) {
      chunks.push({ start: cursor, end: totalDuration });
      break;
    }

    const idealSplit = cursor + targetChunkSec;
    let bestSplit = idealSplit;

    if (vad && vad.probabilities.length > 0 && vad.hopSec > 0) {
      const minT = Math.max(cursor + 60, idealSplit - searchRadiusSec);
      const maxT = Math.min(totalDuration - 30, idealSplit + searchRadiusSec);
      const minIdx = Math.max(0, Math.floor(minT / vad.hopSec));
      const maxIdx = Math.min(vad.probabilities.length - 1, Math.floor(maxT / vad.hopSec));

      const halfWin = 3;
      let bestScore = Number.POSITIVE_INFINITY;

      for (let i = minIdx; i <= maxIdx; i++) {
        let sum = 0;
        let count = 0;
        for (
          let k = Math.max(0, i - halfWin);
          k <= Math.min(vad.probabilities.length - 1, i + halfWin);
          k++
        ) {
          sum += vad.probabilities[k];
          count++;
        }
        const avgProb = sum / Math.max(1, count);
        const distPenalty = (Math.abs(i * vad.hopSec - idealSplit) / searchRadiusSec) * 0.02;
        const score = avgProb + distPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestSplit = (i + 0.5) * vad.hopSec;
        }
      }
    }

    chunks.push({ start: cursor, end: bestSplit });
    cursor = bestSplit;
  }

  return chunks;
}

function splitLongKeptInterval(
  iv: TimeInterval,
  vad: VadAnalysisData | null,
  targetChunkSec: number,
  searchRadiusSec: number
): TimeInterval[] {
  if (iv.end - iv.start <= targetChunkSec + 60) {
    return [iv];
  }

  const out: TimeInterval[] = [];
  let cursor = iv.start;

  while (cursor < iv.end - 0.1) {
    const remaining = iv.end - cursor;
    if (remaining <= targetChunkSec + 60) {
      out.push({ start: cursor, end: iv.end });
      break;
    }

    const idealSplit = cursor + targetChunkSec;
    let bestSplit = idealSplit;

    if (vad && vad.probabilities.length > 0 && vad.hopSec > 0) {
      const minT = Math.max(cursor + 60, idealSplit - searchRadiusSec);
      const maxT = Math.min(iv.end - 30, idealSplit + searchRadiusSec);
      const minIdx = Math.max(0, Math.floor(minT / vad.hopSec));
      const maxIdx = Math.min(vad.probabilities.length - 1, Math.floor(maxT / vad.hopSec));

      const halfWin = 3;
      let bestScore = Number.POSITIVE_INFINITY;

      for (let i = minIdx; i <= maxIdx; i++) {
        let sum = 0;
        let count = 0;
        for (
          let k = Math.max(0, i - halfWin);
          k <= Math.min(vad.probabilities.length - 1, i + halfWin);
          k++
        ) {
          sum += vad.probabilities[k];
          count++;
        }
        const avgProb = sum / Math.max(1, count);
        const distPenalty = (Math.abs(i * vad.hopSec - idealSplit) / searchRadiusSec) * 0.02;
        const score = avgProb + distPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestSplit = (i + 0.5) * vad.hopSec;
        }
      }
    }

    out.push({ start: cursor, end: bestSplit });
    cursor = bestSplit;
  }

  return out;
}

/**
 * Pack VAD-kept intervals into compressed STT chunks separated by a fixed synthetic
 * silence spacer (`gapSec`), recording the exact source<->chunk time mapping for each segment.
 */
export function planTrimmedAudioChunks(
  keptIntervals: TimeInterval[],
  totalDuration: number,
  vad: VadAnalysisData | null,
  targetChunkSec = 360,
  searchRadiusSec = 45,
  gapSec = STT_STITCH_GAP_SEC
): TrimmedAudioChunkPlan[] {
  const valid = keptIntervals
    .map((iv) => ({
      start: Math.max(0, Math.min(totalDuration, iv.start)),
      end: Math.max(0, Math.min(totalDuration, iv.end)),
    }))
    .filter((iv) => iv.end - iv.start > 0.005)
    .sort((a, b) => a.start - b.start);

  if (valid.length === 0) return [];

  const expanded: TimeInterval[] = [];
  for (const iv of valid) {
    expanded.push(...splitLongKeptInterval(iv, vad, targetChunkSec, searchRadiusSec));
  }

  const chunks: TrimmedAudioChunkPlan[] = [];
  let currentSegments: TrimmedChunkSegment[] = [];
  let cursor = 0;

  for (const iv of expanded) {
    const dur = iv.end - iv.start;
    const added = currentSegments.length === 0 ? dur : gapSec + dur;
    if (currentSegments.length > 0 && cursor + added > targetChunkSec) {
      chunks.push({ segments: currentSegments, chunkDuration: cursor });
      currentSegments = [];
      cursor = 0;
    }

    if (currentSegments.length > 0) {
      cursor += gapSec;
    }

    currentSegments.push({
      sourceStart: iv.start,
      sourceEnd: iv.end,
      chunkStart: cursor,
      chunkEnd: cursor + dur,
    });
    cursor += dur;
  }

  if (currentSegments.length > 0) {
    chunks.push({ segments: currentSegments, chunkDuration: cursor });
  }

  return chunks;
}

export function remapTrimmedPoint(
  t: number,
  segments: TrimmedChunkSegment[],
  edge: 'start' | 'end'
): number {
  if (segments.length === 0) return Math.max(0, t);
  if (t <= segments[0].chunkStart) return segments[0].sourceStart;
  const last = segments[segments.length - 1];
  if (t >= last.chunkEnd) return last.sourceEnd;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (t >= seg.chunkStart && t <= seg.chunkEnd) {
      return seg.sourceStart + (t - seg.chunkStart);
    }
    if (i < segments.length - 1 && t > seg.chunkEnd && t < segments[i + 1].chunkStart) {
      return edge === 'start' ? segments[i + 1].sourceStart : seg.sourceEnd;
    }
  }
  return last.sourceEnd;
}

export function remapTrimmedSpan(
  start: number,
  end: number,
  segments: TrimmedChunkSegment[],
  totalDuration: number
): { start: number; end: number } {
  if (segments.length === 0) {
    const s = Math.max(0, Math.min(totalDuration, start));
    return { start: s, end: Math.max(s + 0.02, Math.min(totalDuration, end)) };
  }

  const mid = (start + end) / 2;
  let owner = segments[segments.length - 1];

  if (mid <= segments[0].chunkEnd) {
    owner = segments[0];
  } else {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (mid >= seg.chunkStart && mid <= seg.chunkEnd) {
        owner = seg;
        break;
      }
      if (i < segments.length - 1 && mid > seg.chunkEnd && mid < segments[i + 1].chunkStart) {
        const distPrev = mid - seg.chunkEnd;
        const distNext = segments[i + 1].chunkStart - mid;
        owner = distPrev <= distNext ? seg : segments[i + 1];
        break;
      }
    }
  }

  const segDur = owner.sourceEnd - owner.sourceStart;
  const sOff = Math.max(0, Math.min(segDur, start - owner.chunkStart));
  const eOff = Math.max(sOff, Math.min(segDur, end - owner.chunkStart));
  const mappedStart = Number(Math.max(0, Math.min(totalDuration, owner.sourceStart + sOff)).toFixed(3));
  const mappedEnd = Number(
    Math.max(mappedStart + 0.02, Math.min(totalDuration, owner.sourceStart + eOff)).toFixed(3)
  );
  return { start: mappedStart, end: mappedEnd };
}

export function remapTrimmedChunkTranscript(
  chunkTranscript: RawChunkTranscript,
  segments: TrimmedChunkSegment[],
  totalDuration: number
): RawChunkTranscript {
  const words = chunkTranscript.words.map((w) => {
    const mapped = remapTrimmedSpan(w.start, w.end, segments, totalDuration);
    return {
      ...w,
      start: mapped.start,
      end: mapped.end,
    };
  });

  const remappedSegments = chunkTranscript.segments.map((seg) => {
    const s = remapTrimmedPoint(seg.start, segments, 'start');
    const e = remapTrimmedPoint(seg.end, segments, 'end');
    if (e < s) {
      const fallback = remapTrimmedSpan(seg.start, seg.end, segments, totalDuration);
      return { ...seg, start: fallback.start, end: fallback.end };
    }
    const clampedStart = Number(Math.max(0, Math.min(totalDuration, s)).toFixed(3));
    const clampedEnd = Number(
      Math.max(clampedStart + 0.02, Math.min(totalDuration, e)).toFixed(3)
    );
    return {
      ...seg,
      start: clampedStart,
      end: clampedEnd,
    };
  });

  return {
    ...chunkTranscript,
    words,
    segments: remappedSegments,
  };
}

interface RawChunkTranscript {
  words: WordToken[];
  segments: TranscriptSegment[];
  estimatedWordTimings: boolean;
  detectedLanguage?: string;
}

function interpolateWordsFromSegment(
  text: string,
  segStart: number,
  segEnd: number,
  idPrefix: string,
  speaker?: string
): WordToken[] {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [];

  const totalDur = Math.max(0.05, segEnd - segStart);
  const weights = parts.map((p) => Math.max(1, p.replace(/[^a-z0-9]/gi, '').length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  let cursor = segStart;
  return parts.map((wordText, idx) => {
    const dur = (weights[idx] / totalWeight) * totalDur;
    const start = cursor;
    const end = idx === parts.length - 1 ? segEnd : cursor + dur;
    cursor = end;
    return {
      id: `${idPrefix}-ew-${idx}`,
      text: wordText,
      start: Number(start.toFixed(3)),
      end: Number(Math.max(start + 0.02, end).toFixed(3)),
      speaker,
      estimated: true,
    };
  });
}

function parseOpenRouterSttResponse(
  payload: Record<string, unknown>,
  offsetSec: number,
  chunkIndex: number,
  chunkDuration: number
): RawChunkTranscript {
  const detectedLanguage =
    typeof payload.language === 'string' ? payload.language : undefined;

  const rawSegments = Array.isArray(payload.segments)
    ? (payload.segments as Record<string, unknown>[])
    : [];

  const segments: TranscriptSegment[] = rawSegments.map((seg, idx) => {
    const s = Number(seg.start ?? 0) + offsetSec;
    const e = Number(seg.end ?? seg.start ?? 0) + offsetSec;
    const speaker =
      seg.speaker !== undefined && seg.speaker !== null ? String(seg.speaker) : undefined;
    return {
      id: `c${chunkIndex}-seg-${idx}`,
      start: Number(s.toFixed(3)),
      end: Number(Math.max(s + 0.02, e).toFixed(3)),
      text: String(seg.text ?? '').trim(),
      speaker,
    };
  });

  const rawWords: Array<Record<string, unknown>> = [];
  if (Array.isArray(payload.words) && payload.words.length > 0) {
    for (const w of payload.words) {
      if (w && typeof w === 'object') rawWords.push(w as Record<string, unknown>);
    }
  } else {
    for (const seg of rawSegments) {
      if (Array.isArray(seg.words)) {
        for (const w of seg.words) {
          if (w && typeof w === 'object') {
            rawWords.push({
              ...(w as Record<string, unknown>),
              speaker: (w as Record<string, unknown>).speaker ?? seg.speaker,
            });
          }
        }
      }
    }
  }

  let words: WordToken[] = [];
  let estimatedWordTimings = false;

  if (rawWords.length > 0) {
    words = rawWords
      .map((w, idx) => {
        const text = String(w.word ?? w.text ?? '').trim();
        if (!text) return null;
        const start = Number(w.start ?? 0) + offsetSec;
        const end = Number(w.end ?? start + 0.08) + offsetSec;
        let speaker =
          w.speaker !== undefined && w.speaker !== null ? String(w.speaker) : undefined;

        if (!speaker && segments.length > 0) {
          const mid = (start + end) / 2;
          const seg = segments.find((sg) => mid >= sg.start - 0.05 && mid <= sg.end + 0.05);
          if (seg?.speaker) speaker = seg.speaker;
        }

        const conf =
          typeof w.confidence === 'number'
            ? w.confidence
            : typeof w.probability === 'number'
              ? w.probability
              : undefined;

        return {
          id: `c${chunkIndex}-w-${idx}`,
          text,
          start: Number(start.toFixed(3)),
          end: Number(Math.max(start + 0.02, end).toFixed(3)),
          speaker,
          confidence: conf,
          estimated: false,
        } as WordToken;
      })
      .filter((w): w is WordToken => w !== null);
  } else if (segments.length > 0) {
    estimatedWordTimings = true;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      words.push(
        ...interpolateWordsFromSegment(
          seg.text,
          seg.start,
          seg.end,
          `c${chunkIndex}-s${i}`,
          seg.speaker
        )
      );
    }
  } else if (typeof payload.text === 'string' && payload.text.trim().length > 0) {
    estimatedWordTimings = true;
    words = interpolateWordsFromSegment(
      payload.text,
      offsetSec,
      offsetSec + chunkDuration,
      `c${chunkIndex}-plain`
    );
    segments.push({
      id: `c${chunkIndex}-seg-0`,
      start: Number(offsetSec.toFixed(3)),
      end: Number((offsetSec + chunkDuration).toFixed(3)),
      text: payload.text.trim(),
    });
  }

  return { words, segments, estimatedWordTimings, detectedLanguage };
}

class RetryableHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(60000, sec * 1000);
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) {
      return Math.min(60000, delta);
    }
  }
  return undefined;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    const err = new Error('Operation cancelled.');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Operation cancelled.');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function combinedSignal(timeoutMs: number, outer?: AbortSignal): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!outer) return timeoutSig;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([outer, timeoutSig]);
  }
  return outer;
}

async function sendChunkOnce(
  fileBuffer: Buffer,
  fileName: string,
  options: TranscribeOptions,
  apiKey: string,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const baseHeaders: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'HTTP-Referer': 'https://transcript-trimmer-batch.local',
    'X-Title': 'Transcript Trimmer Batch',
  };

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(fileBuffer)], { type: 'audio/mpeg' }), fileName);
  form.append('model', options.model);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  form.append('timestamp_granularities[]', 'segment');
  if (options.language && options.language !== 'auto') {
    form.append('language', options.language);
  }
  if (options.diarize) {
    form.append('diarize', 'true');
  }

  let res = await fetch(`${OPENROUTER_BASE}/audio/transcriptions`, {
    method: 'POST',
    headers: baseHeaders,
    body: form,
    signal: combinedSignal(90000, signal),
  });

  if (!res.ok && (res.status === 400 || res.status === 415 || res.status === 422)) {
    const firstErr = await res.text();
    const jsonBody: Record<string, unknown> = {
      model: options.model,
      input_audio: {
        data: fileBuffer.toString('base64'),
        format: 'mp3',
      },
      response_format: 'verbose_json',
      timestamp_granularities: ['word', 'segment'],
    };
    if (options.language && options.language !== 'auto') {
      jsonBody.language = options.language;
    }
    if (options.diarize) {
      jsonBody.diarize = true;
    }

    const res2 = await fetch(`${OPENROUTER_BASE}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(jsonBody),
      signal: combinedSignal(90000, signal),
    });

    if (!res2.ok) {
      const secondErr = await res2.text();
      if (isRetryableStatus(res2.status)) {
        throw new RetryableHttpError(
          res2.status,
          `OpenRouter HTTP ${res2.status}: ${secondErr || firstErr}`,
          parseRetryAfterMs(res2.headers.get('retry-after'))
        );
      }
      throw new Error(
        `OpenRouter transcription failed (HTTP ${res2.status}): ${secondErr || firstErr}`
      );
    }
    res = res2;
  } else if (!res.ok) {
    const errText = await res.text();
    if (isRetryableStatus(res.status)) {
      throw new RetryableHttpError(
        res.status,
        `OpenRouter HTTP ${res.status}: ${errText}`,
        parseRetryAfterMs(res.headers.get('retry-after'))
      );
    }
    throw new Error(`OpenRouter transcription failed (HTTP ${res.status}): ${errText}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as Record<string, unknown>;
  }
  const text = await res.text();
  return { text };
}

async function sendChunkWithRetries(
  chunkPath: string,
  options: TranscribeOptions,
  apiKey: string,
  maxRetries: number,
  onRetry?: (attempt: number, waitMs: number, reason: string) => void,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const fileBuffer = await fs.promises.readFile(chunkPath);
  const fileName = path.basename(chunkPath);
  const retries = Math.max(0, Math.min(8, maxRetries));

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) {
      const err = new Error('Operation cancelled.');
      err.name = 'AbortError';
      throw err;
    }

    try {
      return await sendChunkOnce(fileBuffer, fileName, options, apiKey, signal);
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      const isRetryable =
        err instanceof RetryableHttpError ||
        (err instanceof Error &&
          (err.name === 'TimeoutError' ||
            /fetch failed|network|ECONNRESET|ETIMEDOUT|socket/i.test(err.message)));

      if (!isRetryable || attempt === retries) {
        throw err;
      }

      const baseDelay =
        err instanceof RetryableHttpError && err.retryAfterMs
          ? err.retryAfterMs
          : Math.min(30000, 1500 * Math.pow(2, attempt));
      const jitter = Math.round(Math.random() * 600);
      const waitMs = baseDelay + jitter;
      onRetry?.(attempt + 1, waitMs, err instanceof Error ? err.message : String(err));
      await sleepWithAbort(waitMs, signal);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function transcribeWithOpenRouter(
  filePath: string,
  totalDuration: number,
  vad: VadAnalysisData | null,
  options: TranscribeOptions,
  apiKey: string,
  onProgress?: (progress: TranscribeProgress) => void,
  opts?: { maxRetries?: number; signal?: AbortSignal; keptIntervals?: TimeInterval[] }
): Promise<TranscriptData> {
  if (!apiKey) {
    throw new Error(
      'OpenRouter API key is not configured. Add it in Settings or set OPENROUTER_API_KEY.'
    );
  }

  const maxRetries = opts?.maxRetries ?? 3;
  const signal = opts?.signal;

  const requestedTrim = Boolean(options.trimSilenceBeforeTranscribe && opts?.keptIntervals);
  const keptIntervals = opts?.keptIntervals ?? [];

  if (requestedTrim && keptIntervals.length === 0) {
    onProgress?.({
      stage: 'done',
      chunkIndex: 1,
      totalChunks: 1,
      percent: 100,
      message: 'No speech detected by VAD (0 words).',
    });
    return {
      model: options.model,
      language: options.language !== 'auto' ? options.language : undefined,
      diarized: false,
      estimatedWordTimings: false,
      createdAt: new Date().toISOString(),
      words: [],
      segments: [],
    };
  }

  const isWholeFileKept =
    keptIntervals.length === 1 &&
    keptIntervals[0].start <= 0.05 &&
    keptIntervals[0].end >= totalDuration - 0.05;

  const useTrimmedPath = requestedTrim && !isWholeFileKept;
  const trimmedChunks = useTrimmedPath
    ? planTrimmedAudioChunks(keptIntervals, totalDuration, vad)
    : [];
  const fullChunks = useTrimmedPath ? [] : planAudioChunks(totalDuration, vad);
  const totalChunks = useTrimmedPath ? trimmedChunks.length : fullChunks.length;

  const workDir = fs.mkdtempSync(path.join(getCacheDir(), 'stt-'));

  const allWords: WordToken[] = [];
  const allSegments: TranscriptSegment[] = [];
  let anyEstimated = false;
  let detectedLanguage: string | undefined;

  try {
    for (let i = 0; i < totalChunks; i++) {
      if (signal?.aborted) {
        const err = new Error('Operation cancelled.');
        err.name = 'AbortError';
        throw err;
      }
      const chunkPath = path.join(workDir, `chunk-${i}.mp3`);

      onProgress?.({
        stage: 'chunking',
        chunkIndex: i + 1,
        totalChunks,
        percent: Math.round((i / totalChunks) * 90),
        message: useTrimmedPath
          ? `Trimmed chunk ${i + 1}/${totalChunks} slicing...`
          : `Chunk ${i + 1}/${totalChunks} slicing...`,
      });

      if (useTrimmedPath) {
        const plan = trimmedChunks[i];
        await sliceTrimmedAudioChunkForStt(
          filePath,
          plan.segments.map((s) => ({ start: s.sourceStart, end: s.sourceEnd })),
          STT_STITCH_GAP_SEC,
          chunkPath,
          signal
        );
      } else {
        const chunk = fullChunks[i];
        await sliceAudioChunkForStt(filePath, chunk.start, chunk.end, chunkPath, signal);
      }

      onProgress?.({
        stage: 'uploading',
        chunkIndex: i + 1,
        totalChunks,
        percent: Math.round(((i + 0.35) / totalChunks) * 90),
        message: `OpenRouter STT (${i + 1}/${totalChunks})`,
      });

      const raw = await sendChunkWithRetries(
        chunkPath,
        options,
        apiKey,
        maxRetries,
        (attempt, waitMs) => {
          onProgress?.({
            stage: 'uploading',
            chunkIndex: i + 1,
            totalChunks,
            percent: Math.round(((i + 0.35) / totalChunks) * 90),
            message: `Retry ${attempt}/${maxRetries} in ${(waitMs / 1000).toFixed(1)}s (chunk ${i + 1}/${totalChunks})`,
          });
        },
        signal
      );

      let parsed: RawChunkTranscript;
      if (useTrimmedPath) {
        const plan = trimmedChunks[i];
        const rawParsed = parseOpenRouterSttResponse(raw, 0, i, plan.chunkDuration);
        parsed = remapTrimmedChunkTranscript(rawParsed, plan.segments, totalDuration);
      } else {
        const chunk = fullChunks[i];
        parsed = parseOpenRouterSttResponse(raw, chunk.start, i, chunk.end - chunk.start);
      }

      allWords.push(...parsed.words);
      allSegments.push(...parsed.segments);
      if (parsed.estimatedWordTimings) anyEstimated = true;
      if (!detectedLanguage && parsed.detectedLanguage) {
        detectedLanguage = parsed.detectedLanguage;
      }
    }

    onProgress?.({
      stage: 'stitching',
      chunkIndex: totalChunks,
      totalChunks,
      percent: 96,
      message: 'Aligning transcript timestamps...',
    });

    allWords.sort((a, b) => a.start - b.start);
    for (const w of allWords) {
      w.start = Math.max(0, Math.min(totalDuration, w.start));
      w.end = Math.max(w.start + 0.02, Math.min(totalDuration, w.end));
    }

    const hasSpeakers = allWords.some((w) => Boolean(w.speaker));

    onProgress?.({
      stage: 'done',
      chunkIndex: totalChunks,
      totalChunks,
      percent: 100,
      message: `Transcribed ${allWords.length} words.`,
    });

    return {
      model: options.model,
      language: detectedLanguage ?? (options.language !== 'auto' ? options.language : undefined),
      diarized: Boolean(options.diarize && hasSpeakers),
      estimatedWordTimings: anyEstimated,
      createdAt: new Date().toISOString(),
      words: allWords,
      segments: allSegments,
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
