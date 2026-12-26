import { expect, it } from 'vitest';
import {
  canvasSeen,
  forgetCanvas,
  foundCanvas,
  markCanvasSeen,
  onCanvasChanged,
  rememberCanvas,
} from './canvasMemory';

it('gives a Canvas back at once, until it stops working', () => {
  rememberCanvas('a', { uri: 'https://v.test/a' });
  markCanvasSeen('https://v.test/a');
  expect(foundCanvas('a', true)?.uri).toBe('https://v.test/a');
  expect(canvasSeen('https://v.test/a')).toBe(true);
  forgetCanvas('a');
  expect(foundCanvas('a', true)).toBeNull();
  expect(canvasSeen('https://v.test/a')).toBe(false);
});

it('streams nothing when online Canvas is off, but still plays files', () => {
  rememberCanvas('web', { uri: 'https://v.test/b' });
  rememberCanvas('file', { uri: 'file:///clip.mp4' });
  expect(foundCanvas('web', false)).toBeNull();
  expect(foundCanvas('file', false)).not.toBeNull();
});

it('tells every page once when a Canvas comes or goes', () => {
  const heard: string[] = [];
  const stop = onCanvasChanged((key) => heard.push(key));
  rememberCanvas('shared', { uri: 'https://v.test/c' });
  rememberCanvas('shared', { uri: 'https://v.test/c' });
  forgetCanvas('shared');
  forgetCanvas('shared');
  stop();
  rememberCanvas('shared', { uri: 'https://v.test/d' });
  expect(heard).toEqual(['shared', 'shared']);
});

it('keeps the latest ones only', () => {
  for (let index = 0; index < 80; index += 1)
    rememberCanvas(`k${index}`, { uri: `file:///${index}` });
  expect(foundCanvas('k0', true)).toBeNull();
  expect(foundCanvas('k79', true)).not.toBeNull();
});
