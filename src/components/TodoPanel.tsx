import { useMemo, useState } from 'react';

import { useApp } from '../state/store';
import type { Todo } from '../types';
import { colorHex } from '../lib/defaults';
import { remainingMinutes } from '../lib/scheduler';
import { formatDay, formatDuration, formatTime, fromLocalInputValue, MINUTE } from '../lib/time';

type Filter = 'open' | 'done' | 'all';

export function TodoPanel({ onOpenTodo }: { onOpenTodo(todoId: string): void }) {
  const { todos, events, planResult, createTodo, setTodoStatus, settings } = useApp();

  const [title, setTitle] = useState('');
  const [estimate, setEstimate] = useState(String(settings.defaultEstimateMinutes));
  const [due, setDue] = useState('');
  const [filter, setFilter] = useState<Filter>('open');

  const unplacedById = useMemo(
    () => new Map(planResult.unplaced.map((u) => [u.todoId, u])),
    [planResult.unplaced],
  );
  const atRiskById = useMemo(
    () => new Map(planResult.atRisk.map((r) => [r.todoId, r])),
    [planResult.atRisk],
  );

  /** Committed calendar span for each todo, derived from the event store. */
  const scheduleByTodo = useMemo(() => {
    const map = new Map<string, { start: number; end: number; minutes: number; chunks: number }>();
    for (const ev of events) {
      if (!ev.todoId) continue;
      const s = new Date(ev.start).getTime();
      const e = new Date(ev.end).getTime();
      const cur = map.get(ev.todoId);
      if (!cur) {
        map.set(ev.todoId, { start: s, end: e, minutes: (e - s) / MINUTE, chunks: 1 });
      } else {
        cur.start = Math.min(cur.start, s);
        cur.end = Math.max(cur.end, e);
        cur.minutes += (e - s) / MINUTE;
        cur.chunks += 1;
      }
    }
    return map;
  }, [events]);

  const visible = useMemo(() => {
    const list = todos.filter((t) =>
      filter === 'all' ? true : filter === 'done' ? t.status === 'done' : t.status !== 'done',
    );
    // Mirror the planner's ordering so the list reads in the order work happens.
    return list.sort((a, b) => {
      const sa = scheduleByTodo.get(a.id)?.start ?? Number.POSITIVE_INFINITY;
      const sb = scheduleByTodo.get(b.id)?.start ?? Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }, [todos, filter, scheduleByTodo]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    const minutes = Math.max(5, Number(estimate) || settings.defaultEstimateMinutes);
    createTodo({
      title: trimmed,
      estimateMinutes: minutes,
      dueAt: fromLocalInputValue(due),
    });
    setTitle('');
    setDue('');
    setEstimate(String(settings.defaultEstimateMinutes));
  }

  return (
    <div className="pane pane--left">
      <form className="todo-form" onSubmit={submit}>
        <div className="todo-quick">
          <input
            className="input"
            placeholder="What needs doing?"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="Todo title"
          />
          <button className="btn btn--primary" type="submit" disabled={!title.trim()}>
            Add
          </button>
        </div>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="quick-estimate">Estimate (min)</label>
            <input
              id="quick-estimate"
              className="input"
              type="number"
              min={5}
              step={5}
              value={estimate}
              onChange={(e) => setEstimate(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="quick-due">Due</label>
            <input
              id="quick-due"
              className="input"
              type="datetime-local"
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </div>
        </div>
      </form>

      <div className="pane-header">
        <span className="pane-title">Todos</span>
        <div style={{ flex: 1 }} />
        <select
          className="select"
          style={{ width: 100 }}
          value={filter}
          onChange={(e) => setFilter(e.target.value as Filter)}
          aria-label="Filter todos"
        >
          <option value="open">Open</option>
          <option value="done">Done</option>
          <option value="all">All</option>
        </select>
      </div>

      <div className="pane-body">
        {visible.length === 0 ? (
          <div className="empty">
            {filter === 'done' ? 'Nothing completed yet.' : 'No todos. Add one above and it will book itself onto your calendar.'}
          </div>
        ) : (
          visible.map((todo) => (
            <TodoRow
              key={todo.id}
              todo={todo}
              schedule={scheduleByTodo.get(todo.id)}
              unplaced={unplacedById.get(todo.id)}
              atRisk={Boolean(atRiskById.get(todo.id))}
              onToggle={() => setTodoStatus(todo.id, todo.status === 'done' ? 'todo' : 'done')}
              onOpen={() => onOpenTodo(todo.id)}
            />
          ))
        )}
      </div>
    </div>
  );
}

function TodoRow({
  todo,
  schedule,
  unplaced,
  atRisk,
  onToggle,
  onOpen,
}: {
  todo: Todo;
  schedule?: { start: number; end: number; minutes: number; chunks: number };
  unplaced?: { remainingMinutes: number };
  atRisk: boolean;
  onToggle(): void;
  onOpen(): void;
}) {
  const remaining = remainingMinutes(todo);

  return (
    <div
      className={`todo${todo.status === 'done' ? ' todo--done' : ''}`}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
      }}
    >
      <input
        className="todo-check"
        type="checkbox"
        checked={todo.status === 'done'}
        onChange={onToggle}
        onClick={(e) => e.stopPropagation()}
        aria-label={`Mark ${todo.title} done`}
      />
      <div className="todo-body">
        <div className="todo-title">
          <span className="todo-swatch" style={{ background: colorHex(todo.colorId) }} />
          <span>{todo.title || '(untitled)'}</span>
        </div>

        <div className="todo-meta">
          <span className="chip">{formatDuration(remaining)} left</span>

          {todo.priority !== 'normal' && (
            <span className={`chip chip--${todo.priority}`}>{todo.priority}</span>
          )}

          {todo.dueAt && (
            <span className="chip">due {formatDay(new Date(todo.dueAt).getTime())}</span>
          )}

          {todo.pinned && <span className="chip">pinned</span>}

          {todo.tags.map((tag) => (
            <span key={tag} className="chip">
              #{tag}
            </span>
          ))}
        </div>

        {todo.status !== 'done' && (
          <div className="todo-meta">
            {schedule ? (
              <span style={{ color: 'var(--text-dim)' }}>
                {formatDay(schedule.start)} {formatTime(schedule.start)} →{' '}
                {formatDay(schedule.end) === formatDay(schedule.start)
                  ? formatTime(schedule.end)
                  : `${formatDay(schedule.end)} ${formatTime(schedule.end)}`}
                {schedule.chunks > 1 ? ` · ${schedule.chunks} blocks` : ''}
              </span>
            ) : (
              <span style={{ color: 'var(--text-faint)' }}>Not on the calendar</span>
            )}

            {atRisk && <span className="chip chip--risk">finishes after due date</span>}
            {unplaced && (
              <span className="chip chip--unplanned">
                {formatDuration(unplaced.remainingMinutes)} unscheduled
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
