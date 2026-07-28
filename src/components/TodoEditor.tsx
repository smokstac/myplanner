import { useEffect, useMemo, useState } from 'react';

import { useApp } from '../state/store';
import type { Priority, Todo } from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { GOOGLE_COLORS } from '../lib/defaults';
import { formatDay, formatDuration, formatTime, fromLocalInputValue, toLocalInputValue } from '../lib/time';

const PRIORITIES: Priority[] = ['low', 'normal', 'high', 'urgent'];

export function TodoEditor({ todoId, onClose }: { todoId: string; onClose(): void }) {
  const { todos, events, updateTodo, deleteTodo, unlockBlock, google, settings } = useApp();
  const todo = todos.find((t) => t.id === todoId);

  const [draft, setDraft] = useState<Todo | undefined>(todo);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  useEffect(() => setDraft(todo), [todo?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocks = useMemo(
    () =>
      events
        .filter((e) => e.todoId === todoId)
        .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()),
    [events, todoId],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!todo || !draft) return null;

  const set = <K extends keyof Todo>(key: K, value: Todo[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  function save() {
    if (!draft) return;
    updateTodo(todoId, {
      ...draft,
      title: draft.title.trim() || 'Untitled',
      estimateMinutes: Math.max(5, Number(draft.estimateMinutes) || 5),
      loggedMinutes: Math.max(0, Number(draft.loggedMinutes) || 0),
      minChunkMinutes: Math.max(5, Number(draft.minChunkMinutes) || 5),
      maxChunkMinutes: draft.maxChunkMinutes ? Math.max(5, Number(draft.maxChunkMinutes)) : undefined,
      bufferMinutes: Math.max(0, Number(draft.bufferMinutes) || 0),
    });
    onClose();
  }

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Edit todo">
        <div className="modal-head">
          <h2>Edit todo</h2>
          <div style={{ flex: 1 }} />
          <button className="btn btn--ghost btn--sm" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="field">
            <label htmlFor="ed-title">Title</label>
            <input
              id="ed-title"
              className="input"
              value={draft.title}
              onChange={(e) => set('title', e.target.value)}
              autoFocus
            />
          </div>

          <div className="field">
            <label htmlFor="ed-notes">Notes</label>
            <textarea
              id="ed-notes"
              className="textarea"
              value={draft.notes}
              onChange={(e) => set('notes', e.target.value)}
              placeholder="Copied into the calendar event description."
            />
          </div>

          <div className="grid-3">
            <div className="field">
              <label htmlFor="ed-priority">Priority</label>
              <select
                id="ed-priority"
                className="select"
                value={draft.priority}
                onChange={(e) => set('priority', e.target.value as Priority)}
              >
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ed-status">Status</label>
              <select
                id="ed-status"
                className="select"
                value={draft.status}
                onChange={(e) => set('status', e.target.value as Todo['status'])}
              >
                <option value="todo">todo</option>
                <option value="in_progress">in progress</option>
                <option value="done">done</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="ed-tags">Tags</label>
              <input
                id="ed-tags"
                className="input"
                value={draft.tags.join(', ')}
                onChange={(e) =>
                  set(
                    'tags',
                    e.target.value
                      .split(',')
                      .map((t) => t.trim())
                      .filter(Boolean),
                  )
                }
                placeholder="deep-work, admin"
              />
            </div>
          </div>

          <div className="section">
            <h3>Time</h3>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="ed-estimate">Estimated duration (min)</label>
                <input
                  id="ed-estimate"
                  className="input"
                  type="number"
                  min={5}
                  step={5}
                  value={draft.estimateMinutes}
                  onChange={(e) => set('estimateMinutes', Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label htmlFor="ed-logged">Already done (min)</label>
                <input
                  id="ed-logged"
                  className="input"
                  type="number"
                  min={0}
                  step={5}
                  value={draft.loggedMinutes}
                  onChange={(e) => set('loggedMinutes', Number(e.target.value))}
                />
                <span className="field-hint">Only the remainder gets scheduled.</span>
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="ed-due">Due by</label>
                <input
                  id="ed-due"
                  className="input"
                  type="datetime-local"
                  value={toLocalInputValue(draft.dueAt)}
                  onChange={(e) => set('dueAt', fromLocalInputValue(e.target.value))}
                />
              </div>
              <div className="field">
                <label htmlFor="ed-earliest">Not before</label>
                <input
                  id="ed-earliest"
                  className="input"
                  type="datetime-local"
                  value={toLocalInputValue(draft.earliestStartAt)}
                  onChange={(e) => set('earliestStartAt', fromLocalInputValue(e.target.value))}
                />
              </div>
            </div>
          </div>

          <div className="section">
            <h3>How it gets blocked out</h3>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={draft.splittable}
                onChange={(e) => set('splittable', e.target.checked)}
              />
              Can be split across multiple blocks
            </label>

            <div className="grid-3">
              <div className="field">
                <label htmlFor="ed-min">Min block (min)</label>
                <input
                  id="ed-min"
                  className="input"
                  type="number"
                  min={5}
                  step={5}
                  disabled={!draft.splittable}
                  value={draft.minChunkMinutes}
                  onChange={(e) => set('minChunkMinutes', Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label htmlFor="ed-max">Max block (min)</label>
                <input
                  id="ed-max"
                  className="input"
                  type="number"
                  min={5}
                  step={5}
                  placeholder="none"
                  disabled={!draft.splittable}
                  value={draft.maxChunkMinutes ?? ''}
                  onChange={(e) =>
                    set('maxChunkMinutes', e.target.value ? Number(e.target.value) : undefined)
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="ed-buffer">Buffer after (min)</label>
                <input
                  id="ed-buffer"
                  className="input"
                  type="number"
                  min={0}
                  step={5}
                  value={draft.bufferMinutes}
                  onChange={(e) => set('bufferMinutes', Number(e.target.value))}
                />
              </div>
            </div>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={draft.pinned}
                onChange={(e) => set('pinned', e.target.checked)}
              />
              Pin current blocks — replanning will not move them
            </label>

            <div className="field">
              <label>Colour</label>
              <div className="swatches">
                {GOOGLE_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    title={c.name}
                    aria-label={c.name}
                    className={`swatch${draft.colorId === c.id ? ' swatch--active' : ''}`}
                    style={{ background: c.hex }}
                    onClick={() => set('colorId', draft.colorId === c.id ? undefined : c.id)}
                  />
                ))}
              </div>
            </div>

            {google.connected && google.calendars.length > 0 && (
              <div className="field">
                <label htmlFor="ed-cal">Write blocks to</label>
                <select
                  id="ed-cal"
                  className="select"
                  value={draft.calendarId ?? ''}
                  onChange={(e) => set('calendarId', e.target.value || undefined)}
                >
                  <option value="">
                    Default ({settings.googleTargetCalendarId || 'primary'})
                  </option>
                  {google.calendars
                    .filter((c) => c.writable)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
          </div>

          <div className="section">
            <h3>Scheduled blocks ({blocks.length})</h3>
            {blocks.length === 0 ? (
              <span className="field-hint">Nothing booked yet.</span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {blocks.map((b) => {
                  const start = new Date(b.start).getTime();
                  const end = new Date(b.end).getTime();
                  return (
                    <div key={b.id} className="row">
                      <span className="mono" style={{ color: 'var(--text-dim)', flex: 1 }}>
                        {b.locked ? '🔒 ' : ''}
                        {formatDay(start)} {formatTime(start)}–{formatTime(end)} ·{' '}
                        {formatDuration(Math.round((end - start) / 60000))}
                        {b.source === 'google' && b.externalId ? ' · synced' : ''}
                      </span>
                      {b.locked && (
                        <button
                          className="btn btn--ghost btn--sm"
                          title="Let the planner move this block again"
                          onClick={() => unlockBlock(b.id)}
                        >
                          Unlock
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {blocks.some((b) => b.locked) && (
              <span className="field-hint">
                Locked blocks stay where you dropped them. The rest of this todo is planned around
                them.
              </span>
            )}
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn btn--danger" onClick={() => setConfirmingDelete(true)}>
            Delete
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn--primary" onClick={save}>
            Save
          </button>
        </div>
      </div>

      {confirmingDelete && (
        <ConfirmDialog
          title="Delete this todo?"
          message={`"${todo.title}" and its ${blocks.length} calendar ${
            blocks.length === 1 ? 'block' : 'blocks'
          } will be removed. This cannot be undone.`}
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            deleteTodo(todoId);
            onClose();
          }}
        />
      )}
    </div>
  );
}
