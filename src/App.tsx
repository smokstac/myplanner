import { useState } from 'react';

import { AppProvider, useApp } from './state/store';
import { BusyEventDialog } from './components/BusyEventDialog';
import { CalendarView } from './components/CalendarView';
import { SettingsPanel } from './components/SettingsPanel';
import { TodoEditor } from './components/TodoEditor';
import { TodoPanel } from './components/TodoPanel';
import { formatDuration } from './lib/time';

function PlanIssues() {
  const { planResult, todos } = useApp();
  const title = (id: string) => todos.find((t) => t.id === id)?.title ?? 'Unknown todo';

  const { unplaced, atRisk, adjusted } = planResult;
  if (unplaced.length === 0 && atRisk.length === 0 && adjusted.length === 0) return null;

  const notes = adjusted.length > 0 && (
    <div className="banner banner--info">
      <span>ℹ</span>
      <div>
        <strong>Booked outside your usual limits, so nothing is left off the calendar.</strong>
        <ul>
          {adjusted.map((a) => (
            <li key={`${a.todoId}-${a.kind}`}>
              <strong>{title(a.todoId)}</strong> — {formatDuration(a.minutes)}. {a.message}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );

  if (unplaced.length === 0 && atRisk.length === 0) return notes || null;

  return (
    <>
      {notes}
      <div className="banner banner--warn">
        <span>⚠</span>
        <div>
          <strong>The plan does not fully fit.</strong>
          <ul>
            {planResult.unplaced.map((u) => (
              <li key={u.todoId}>
                <strong>{title(u.todoId)}</strong> — {formatDuration(u.remainingMinutes)} could not
                be placed. {u.reason}
              </li>
            ))}
            {planResult.atRisk.map((r) => (
              <li key={r.todoId}>
                <strong>{title(r.todoId)}</strong> finishes{' '}
                {new Date(r.finishesAt).toLocaleString()}, after its{' '}
                {new Date(r.dueAt).toLocaleString()} deadline.
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}

function Toasts() {
  const { toasts, dismissToast } = useApp();
  if (!toasts.length) return null;
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast--${t.kind}`}>
          <span style={{ flex: 1 }}>{t.message}</span>
          <button className="btn btn--ghost btn--sm" onClick={() => dismissToast(t.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

function Header({ onOpenSettings }: { onOpenSettings(): void }) {
  const { google, replan, autoPlan, setAutoPlan, settings } = useApp();

  return (
    <header className="header">
      <h1>Timeblock</h1>

      <label className="checkbox" title="Re-plan automatically whenever anything changes">
        <input type="checkbox" checked={autoPlan} onChange={(e) => setAutoPlan(e.target.checked)} />
        Auto-plan
      </label>

      <button className="btn btn--sm" onClick={replan}>
        Re-plan now
      </button>

      <div className="spacer" />

      {google.connected ? (
        <>
          <span className="dot dot--on" title={`Connected as ${google.email ?? 'Google'}`} />
          <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>
            {google.lastSyncAt
              ? `synced ${new Date(google.lastSyncAt).toLocaleTimeString()}`
              : 'not synced yet'}
          </span>
          <button
            className="btn btn--sm"
            disabled={google.busy}
            onClick={() => void google.sync(false)}
            title="Pull events from Google without writing anything"
          >
            Pull
          </button>
          <button
            className="btn btn--sm btn--primary"
            disabled={google.busy}
            onClick={() => void google.sync(true)}
            title="Pull, then write the current plan to Google"
          >
            {google.busy ? 'Syncing…' : 'Sync'}
          </button>
        </>
      ) : (
        <button
          className="btn btn--sm"
          disabled={google.busy}
          onClick={() => (settings.googleClientId ? void google.connect() : onOpenSettings())}
        >
          Connect Google Calendar
        </button>
      )}

      <button className="btn btn--sm btn--ghost" onClick={onOpenSettings} aria-label="Settings">
        ⚙
      </button>
    </header>
  );
}

function Shell() {
  const [editing, setEditing] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showBusy, setShowBusy] = useState(false);

  return (
    <div className="app">
      <Header onOpenSettings={() => setShowSettings(true)} />
      <PlanIssues />
      <div className="main">
        <TodoPanel onOpenTodo={setEditing} />
        <div className="pane">
          <CalendarView onOpenTodo={setEditing} onAddBusy={() => setShowBusy(true)} />
        </div>
      </div>

      {editing && <TodoEditor todoId={editing} onClose={() => setEditing(null)} />}
      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} />}
      {showBusy && <BusyEventDialog onClose={() => setShowBusy(false)} />}
      <Toasts />
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
