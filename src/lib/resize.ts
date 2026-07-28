/**
 * Resizing a block by dragging one of its edges.
 *
 * A block's length *is* the work it represents, so stretching one grows the
 * todo's estimate by the same amount and shrinking one reduces it. The two
 * stay in step: after a resize, the todo's blocks still add up to its estimate.
 */

import { MINUTE, snapNearest } from './time';

export type ResizeEdge = 'start' | 'end';

export interface ResizeInput {
  /** Current block bounds, epoch ms. */
  start: number;
  end: number;
  /** Which edge the pointer grabbed. */
  edge: ResizeEdge;
  /** Where that edge is being dragged to, epoch ms, before snapping. */
  pointerMs: number;
  granularityMinutes: number;
  /** Smallest block the user is allowed to shrink to. */
  minMinutes: number;
  /** Optional hard limits, e.g. the containing day. */
  bounds?: { min: number; max: number };
}

export interface ResizeResult {
  start: number;
  end: number;
  minutes: number;
}

/**
 * Place the dragged edge: snapped to the grid, kept inside `bounds`, and never
 * allowed past the opposite edge (a block cannot invert or vanish).
 */
export function computeResize(input: ResizeInput): ResizeResult {
  const { start, end, edge, pointerMs, granularityMinutes, minMinutes, bounds } = input;

  const minMs = Math.max(1, minMinutes) * MINUTE;
  let edgeMs = snapNearest(pointerMs, granularityMinutes);

  if (bounds) edgeMs = Math.min(Math.max(edgeMs, bounds.min), bounds.max);

  const next =
    edge === 'end'
      ? { start, end: Math.max(edgeMs, start + minMs) }
      : { start: Math.min(edgeMs, end - minMs), end };

  return { ...next, minutes: Math.round((next.end - next.start) / MINUTE) };
}

/**
 * The todo's new estimate after one of its blocks changed length.
 *
 * Applies the delta rather than overwriting, so a todo split across several
 * blocks keeps the time held by all the others.
 */
export function estimateAfterResize(
  estimateMinutes: number,
  previousBlockMinutes: number,
  nextBlockMinutes: number,
  floorMinutes = 5,
): number {
  const delta = nextBlockMinutes - previousBlockMinutes;
  return Math.max(floorMinutes, Math.round(estimateMinutes + delta));
}
