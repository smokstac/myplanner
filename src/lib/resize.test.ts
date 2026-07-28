import { describe, expect, it } from 'vitest';

import { computeResize, estimateAfterResize } from './resize';
import { MINUTE } from './time';

/** 2026-07-28, local time, so the suite is timezone-independent. */
const at = (hour: number, minute = 0) => new Date(2026, 6, 28, hour, minute, 0, 0).getTime();

const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);

function resize(patch: Partial<Parameters<typeof computeResize>[0]> = {}) {
  return computeResize({
    start: at(9),
    end: at(10),
    edge: 'end',
    pointerMs: at(10),
    granularityMinutes: 15,
    minMinutes: 15,
    ...patch,
  });
}

describe('computeResize', () => {
  it('stretches the bottom edge, leaving the start alone', () => {
    const r = resize({ edge: 'end', pointerMs: at(11, 30) });
    expect([hm(r.start), hm(r.end)]).toEqual(['09:00', '11:30']);
    expect(r.minutes).toBe(150);
  });

  it('shrinks from the bottom edge', () => {
    const r = resize({ edge: 'end', pointerMs: at(9, 30) });
    expect([hm(r.start), hm(r.end)]).toEqual(['09:00', '09:30']);
    expect(r.minutes).toBe(30);
  });

  it('moves the top edge, leaving the end alone', () => {
    const r = resize({ edge: 'start', pointerMs: at(8, 15) });
    expect([hm(r.start), hm(r.end)]).toEqual(['08:15', '10:00']);
    expect(r.minutes).toBe(105);
  });

  it('snaps the dragged edge to the grid', () => {
    // 11:07 is closer to 11:00 than 11:15 on a 15-minute grid.
    expect(hm(resize({ pointerMs: at(11, 7) }).end)).toBe('11:00');
    expect(hm(resize({ pointerMs: at(11, 9) }).end)).toBe('11:15');
  });

  it('respects a finer grid', () => {
    expect(hm(resize({ pointerMs: at(11, 7), granularityMinutes: 5 }).end)).toBe('11:05');
  });

  it('never shrinks past the minimum', () => {
    const r = resize({ edge: 'end', pointerMs: at(9, 5), minMinutes: 15 });
    expect(hm(r.end)).toBe('09:15');
    expect(r.minutes).toBe(15);
  });

  it('never lets the bottom edge cross the top', () => {
    const r = resize({ edge: 'end', pointerMs: at(6) });
    expect(r.end).toBeGreaterThan(r.start);
    expect(r.minutes).toBe(15);
  });

  it('never lets the top edge cross the bottom', () => {
    const r = resize({ edge: 'start', pointerMs: at(23) });
    expect(r.start).toBeLessThan(r.end);
    expect([hm(r.start), hm(r.end)]).toEqual(['09:45', '10:00']);
  });

  it('clamps the dragged edge to the given bounds', () => {
    const bounds = { min: at(8), max: at(17) };
    expect(hm(resize({ edge: 'end', pointerMs: at(22), bounds }).end)).toBe('17:00');
    expect(hm(resize({ edge: 'start', pointerMs: at(2), bounds }).start)).toBe('08:00');
  });

  it('leaves an untouched block exactly as it was', () => {
    const r = resize({ pointerMs: at(10) });
    expect([hm(r.start), hm(r.end)]).toEqual(['09:00', '10:00']);
    expect(r.minutes).toBe(60);
  });

  it('reports minutes consistent with its own bounds', () => {
    const r = resize({ edge: 'end', pointerMs: at(12, 45) });
    expect(r.minutes).toBe((r.end - r.start) / MINUTE);
  });
});

describe('estimateAfterResize', () => {
  it('grows the estimate by the amount the block grew', () => {
    expect(estimateAfterResize(240, 60, 90)).toBe(270);
  });

  it('shrinks the estimate by the amount the block shrank', () => {
    expect(estimateAfterResize(240, 60, 30)).toBe(210);
  });

  it('applies a delta rather than overwriting, so sibling blocks survive', () => {
    // 240 split as 180 + 60; stretching the 60 to 120 must not clobber the 180.
    expect(estimateAfterResize(240, 60, 120)).toBe(300);
  });

  it('leaves the estimate alone when nothing changed', () => {
    expect(estimateAfterResize(90, 45, 45)).toBe(90);
  });

  it('never drops the estimate below the floor', () => {
    expect(estimateAfterResize(30, 60, 15)).toBe(5);
    expect(estimateAfterResize(30, 60, 15, 10)).toBe(10);
  });
});
