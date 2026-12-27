/** Browser counterpart of the native Canvas surface: one muted looping video. */
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import type { CanvasVideoProps } from './CanvasVideo';
import { CENTERED } from '../../services/canvas/canvasChoices';
import { barShare, placeVideo } from './canvasFrame';

export function canvasViewAvailable(): boolean {
  return true;
}

/** `…#t=80,92` repeats only that part of a longer video. */
function partOf(uri: string): { src: string; start: number; end: number | null } {
  const part = /^(.*)#t=([\d.]+),([\d.]+)$/.exec(uri);
  if (!part) return { src: uri, start: 0, end: null };
  return { src: `${part[1]}#t=${part[2]}`, start: Number(part[2]), end: Number(part[3]) };
}

/** A slow connection shows what it has rather than nothing. */
const MAX_LOADING_MS = 6000;

/** The whole loop has arrived, or the browser expects no pause until its end. */
function loadedThrough(video: HTMLVideoElement, end: number | null): boolean {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return false;
  if (video.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA) return true;
  const until = Math.min(end ?? video.duration, video.duration) - 0.3;
  for (let index = 0; index < video.buffered.length; index += 1) {
    const from = video.buffered.start(index);
    if (from <= video.currentTime && video.buffered.end(index) >= until) return true;
  }
  return false;
}

const SAMPLE = { width: 32, height: 36 };

/** The black bars of the picture that is on, or none when it cannot be read. */
function barsOf(video: HTMLVideoElement): number {
  try {
    const canvas = Object.assign(document.createElement('canvas'), SAMPLE);
    const context = canvas.getContext('2d');
    if (!context) return 0;
    context.drawImage(video, 0, 0, SAMPLE.width, SAMPLE.height);
    const { data } = context.getImageData(0, 0, SAMPLE.width, SAMPLE.height);
    const rowBytes = SAMPLE.width * 4;
    return barShare(
      Array.from({ length: SAMPLE.height }, (_, row) => {
        let sum = 0;
        for (let at = row * rowBytes; at < (row + 1) * rowBytes; at += 4) {
          sum += ((data[at] ?? 0) + (data[at + 1] ?? 0) + (data[at + 2] ?? 0)) / 3;
        }
        return sum / SAMPLE.width;
      })
    );
  } catch {
    // Another site's video does not let us look.
    return 0;
  }
}

const LOADING_EVENTS = ['loadeddata', 'progress', 'canplaythrough'] as const;
const MAX_RESTING = 4;
/**
 * Videos no page shows right now. They keep what they have loaded, so the next
 * page carries on with the picture instead of downloading it again.
 */
const resting = new Map<string, HTMLVideoElement>();

function takeVideo(uri: string): HTMLVideoElement {
  const kept = resting.get(uri);
  if (kept) {
    resting.delete(uri);
    return kept;
  }
  const video = document.createElement('video');
  const { src, start, end } = partOf(uri);
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  Object.assign(video.style, {
    position: 'absolute',
    width: '100%',
    height: '100%',
    objectFit: 'cover',
  });
  if (end !== null) {
    video.addEventListener('timeupdate', () => {
      if (video.currentTime >= end) video.currentTime = start;
    });
  }
  video.src = src;
  return video;
}

function restVideo(uri: string, video: HTMLVideoElement): void {
  video.pause();
  video.remove();
  if (video.error) return;
  resting.set(uri, video);
  const oldest = resting.keys().next().value;
  if (resting.size <= MAX_RESTING || oldest === undefined) return;
  const dropped = resting.get(oldest);
  resting.delete(oldest);
  dropped?.removeAttribute('src');
  dropped?.load();
}

export function CanvasVideo({
  uri,
  active,
  framing = CENTERED,
  style,
  onReady,
  onError,
}: CanvasVideoProps) {
  const box = useRef<View>(null);
  const shown = useRef<HTMLVideoElement | null>(null);
  const playing = useRef(active);
  const part = useRef(framing);
  const refit = useRef<() => void>(() => undefined);
  useEffect(() => {
    part.current = framing;
    refit.current();
  }, [framing]);
  const report = useRef({ onReady, onError });
  useEffect(() => {
    report.current = { onReady, onError };
  }, [onReady, onError]);

  useEffect(() => {
    // A View is a plain element in the browser.
    const parent = box.current as unknown as HTMLElement | null;
    if (!uri || !parent) return;
    const video = takeVideo(uri);
    const { end } = partOf(uri);
    let done = false;
    let late = false;
    let resized: ResizeObserver | null = null;
    const show = () => {
      if (done || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      done = true;
      const size = { width: video.videoWidth, height: video.videoHeight };
      const bar = size.width && size.height ? barsOf(video) : 0;
      const fit = () => {
        const box = { width: parent.clientWidth, height: parent.clientHeight };
        if (!size.width || !size.height || !box.width || !box.height) return;
        const placed = placeVideo(box, size, bar, part.current);
        for (const side of ['left', 'top', 'width', 'height'] as const) {
          video.style[side] = `${placed[side]}px`;
        }
      };
      refit.current = fit;
      parent.style.overflow = 'hidden';
      resized = new ResizeObserver(fit);
      resized.observe(parent);
      report.current.onReady?.(size.width && size.height ? size : null);
    };
    const check = () => {
      if (late || loadedThrough(video, end)) show();
    };
    const patience = setTimeout(() => {
      late = true;
      show();
    }, MAX_LOADING_MS);
    let reloaded = false;
    let reloading: ReturnType<typeof setTimeout> | undefined;
    const failed = () => {
      if (reloaded) {
        report.current.onError?.('Canvas playback failed');
        return;
      }
      // The video server refuses a request now and then and takes the next one.
      reloaded = true;
      reloading = setTimeout(() => {
        video.load();
        if (playing.current) void video.play().catch(() => undefined);
      }, 250);
    };
    for (const event of LOADING_EVENTS) video.addEventListener(event, check);
    video.addEventListener('error', failed);
    parent.appendChild(video);
    shown.current = video;
    check();
    return () => {
      clearTimeout(patience);
      clearTimeout(reloading);
      resized?.disconnect();
      for (const event of LOADING_EVENTS) video.removeEventListener(event, check);
      video.removeEventListener('error', failed);
      shown.current = null;
      refit.current = () => undefined;
      restVideo(uri, video);
    };
  }, [uri]);

  useEffect(() => {
    playing.current = active;
    if (active) void shown.current?.play().catch(() => undefined);
    else shown.current?.pause();
  }, [active, uri]);

  return uri ? <View ref={box} style={style} pointerEvents="none" /> : null;
}
