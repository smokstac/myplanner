import { useEffect, useState } from 'react';

import { useApp } from '../state/store';
import { fromLocalInputValue, HOUR, toLocalInputValue } from '../lib/time';

/**
 * Manual entry for commitments that are not in a connected calendar. Without
 * this, a local-only setup has nothing for the planner to route around.
 */
export function BusyEventDialog({ onClose }: { onClose(): void }) {
  const { addManualEvent } = useApp();

  const [title, setTitle] = useState('');
  const [start, setStart] = useState(() => {
    const next = new Date(Math.ceil(Date.now() / HOUR) * HOUR);
    return toLocalInputValue(next.toISOString());
  });
  const [end, setEnd] = useState(() => {
    const next = new Date(Math.ceil(Date.now() / HOUR) * HOUR + HOUR);
    return toLocalInputValue(next.toISOString());
  });
  const [allDay, setAllDay] = useState(false);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const startIso = fromLocalInputValue(start);
  const endIso = fromLocalInputValue(end);
  const valid =
    Boolean(startIso) && Boolean(endIso) && new Date(endIso!).getTime() > new Date(startIso!).getTime();

  function save() {
    if (!valid) return;
    addManualEvent({
      title: title.trim() || 'Busy',
      start: startIso!,
      end: endIso!,
      allDay,
      busy,
    });
    onClose();
  }

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 460 }} role="dialog" aria-label="Add busy time">
        <div className="modal-head">
          <h2>Add existing commitment</h2>
          <div style={{ flex: 1 }} />
          <button className="btn btn--ghost btn--sm" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="field">
            <label htmlFor="be-title">What is it?</label>
            <input
              id="be-title"
              className="input"
              value={title}
              placeholder="Standup, dentist, school run…"
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
            />
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="be-start">Starts</label>
              <input
                id="be-start"
                className="input"
                type="datetime-local"
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="be-end">Ends</label>
              <input
                id="be-end"
                className="input"
                type="datetime-local"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </div>
          </div>

          <label className="checkbox">
            <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
            All day
          </label>

          <label className="checkbox">
            <input type="checkbox" checked={busy} onChange={(e) => setBusy(e.target.checked)} />
            Blocks scheduling (uncheck for "free" events you can work through)
          </label>

          {!valid && (
            <span style={{ color: 'var(--danger)', fontSize: 12 }}>End must be after start.</span>
          )}
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn--primary" onClick={save} disabled={!valid}>
            Add
          </button>
        </div>
      </div>
    </div>
  );
}
