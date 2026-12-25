import React, { useEffect, useRef } from 'react';
import { TimelinePreviewData } from '@shared/types';

interface MiniTimelineCanvasProps {
  preview: TimelinePreviewData | null;
  progressPercent: number;
  status: string;
  theme: 'dark' | 'light';
}

export const MiniTimelineCanvas: React.FC<MiniTimelineCanvasProps> = ({
  preview,
  progressPercent,
  status,
  theme,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(200, Math.floor(rect.width));
      const h = Math.max(44, Math.floor(rect.height));
      canvas.width = w * dpr;
      canvas.height = h * dpr;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);

      const cs = getComputedStyle(document.documentElement);
      const bg = cs.getPropertyValue('--canvas-bg').trim() || '#0a0d13';
      const keptCol = cs.getPropertyValue('--kept').trim() || '#10b981';
      const cutCol = cs.getPropertyValue('--cut').trim() || '#f43f5e';
      const warnCol = cs.getPropertyValue('--warn').trim() || '#f59e0b';
      const mutedCol = cs.getPropertyValue('--text-muted').trim() || '#6c7991';
      const accentCol = cs.getPropertyValue('--accent').trim() || '#6366f1';

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      if (!preview || preview.duration <= 0) {
        // Show simple progress stripe before VAD completes
        ctx.fillStyle = mutedCol;
        ctx.globalAlpha = 0.16;
        ctx.fillRect(0, h / 2 - 4, w, 8);
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = status === 'failed' ? cutCol : accentCol;
        ctx.fillRect(0, h / 2 - 4, (Math.max(0, Math.min(100, progressPercent)) / 100) * w, 8);
        ctx.globalAlpha = 1;
        return;
      }

      const dur = preview.duration;

      // Base cut backdrop
      ctx.fillStyle = cutCol;
      ctx.globalAlpha = 0.2;
      ctx.fillRect(0, 0, w, h);

      // Centerline
      ctx.fillStyle = cutCol;
      ctx.globalAlpha = 0.45;
      ctx.fillRect(0, h / 2 - 1, w, 2);

      // Draw kept speech intervals
      ctx.fillStyle = keptCol;
      for (const iv of preview.keptIntervals) {
        const x1 = (iv.start / dur) * w;
        const x2 = (iv.end / dur) * w;
        const segW = Math.max(1.5, x2 - x1);
        ctx.globalAlpha = 0.22;
        ctx.fillRect(x1, 0, segW, h);
        ctx.globalAlpha = 0.9;
        ctx.fillRect(x1, 8, segW, h - 16);
      }

      // Overlay filler cuts in amber
      ctx.fillStyle = warnCol;
      for (const fv of preview.fillerIntervals) {
        const x1 = (fv.start / dur) * w;
        const x2 = (fv.end / dur) * w;
        const segW = Math.max(2, x2 - x1);
        ctx.globalAlpha = 0.95;
        ctx.fillRect(x1, 5, segW, h - 10);
      }

      ctx.globalAlpha = 1;
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [preview, progressPercent, status, theme]);

  return <canvas ref={canvasRef} className="mini-timeline-canvas" />;
};
