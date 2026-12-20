import { useEffect, useRef, useState } from 'react';

import { useApp } from '../state/store';
import { ConfirmDialog } from './ConfirmDialog';
import type { DaySchedule, Settings } from '../types';
import { exportAll, importAll } from '../lib/storage';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function SettingsPanel({ onClose }: { onClose(): void }) {
  const { settings, updateSettings, google, replaceAll, resetAll } = useApp();
  const fileRef = useRef<HTMLInputElement>(null);
  const [importError, setImportError] = useState('');
  const [confirmingReset, setConfirmingReset] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function setDay(dow: number, patch: Partial<DaySchedule>) {
    updateSettings({
      week: { ...settings.week, [dow]: { ...settings.week[dow], ...patch } },
    });
  }

  function set<K extends keyof Settings>(key: K, value: Settings[K]) {
    updateSettings({ [key]: value } as Partial<Settings>);
  }

  function download() {
    const blob = new Blob([exportAll()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `timeblock-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      replaceAll(importAll(await file.text()));
      setImportError('');
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not read that file.');
    } finally {
      e.target.value = '';
    }
  }

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Settings">
        <div className="modal-head">
          <h2>Settings</h2>
          <div style={{ flex: 1 }} />
          <button className="btn btn--ghost btn--sm" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="section">
            <h3>Working hours</h3>
            <span className="field-hint">
              Blocks are only ever placed inside these windows. Add a second window to carve out
              lunch.
            </span>
            {DAY_NAMES.map((name, dow) => {
              const day = settings.week[dow];
              return (
                <div key={dow} className="daysched">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={day.enabled}
                      onChange={(e) => setDay(dow, { enabled: e.target.checked })}
                    />
                    {name.slice(0, 3)}
                  </label>
                  <div>
                    {day.windows.map((w, i) => (
                      <div key={i} className="window-row">
                        <input
                          className="input"
                          type="time"
                          value={w.start}
                          disabled={!day.enabled}
                          onChange={(e) => {
                            const windows = [...day.windows];
                            windows[i] = { ...w, start: e.target.value };
                            setDay(dow, { windows });
                          }}
                        />
                        <span style={{ color: 'var(--text-faint)' }}>–</span>
                        <input
                          className="input"
                          type="time"
                          value={w.end}
                          disabled={!day.enabled}
                          onChange={(e) => {
                            const windows = [...day.windows];
                            windows[i] = { ...w, end: e.target.value };
                            setDay(dow, { windows });
                          }}
                        />
                        <button
                          className="btn btn--ghost btn--sm"
                          disabled={day.windows.length === 1}
                          onClick={() =>
                            setDay(dow, { windows: day.windows.filter((_, j) => j !== i) })
                          }
                          aria-label="Remove window"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                    <button
                      className="btn btn--ghost btn--sm"
                      disabled={!day.enabled}
                      onClick={() =>
                        setDay(dow, { windows: [...day.windows, { start: '18:00', end: '20:00' }] })
                      }
                    >
                      + window
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="section">
            <h3>Planner</h3>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="st-sort">Who gets time first</label>
                <select
                  id="st-sort"
                  className="select"
                  value={settings.sortStrategy}
                  onChange={(e) => set('sortStrategy', e.target.value as Settings['sortStrategy'])}
                >
                  <option value="deadline">Earliest deadline</option>
                  <option value="priority">Highest priority</option>
                  <option value="manual">Order created</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="st-granularity">Snap blocks to (min)</label>
                <select
                  id="st-granularity"
                  className="select"
                  value={settings.granularityMinutes}
                  onChange={(e) => set('granularityMinutes', Number(e.target.value))}
                >
                  {[5, 10, 15, 30, 60].map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="st-horizon">Plan ahead (days)</label>
                {/* Work that does not fit is still booked, just after this. */}
                <input
                  id="st-horizon"
                  className="input"
                  type="number"
                  min={1}
                  max={120}
                  value={settings.horizonDays}
                  onChange={(e) => set('horizonDays', Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
              <div className="field">
                <label htmlFor="st-lead">Start no sooner than (min from now)</label>
                <input
                  id="st-lead"
                  className="input"
                  type="number"
                  min={0}
                  step={5}
                  value={settings.leadTimeMinutes}
                  onChange={(e) => set('leadTimeMinutes', Math.max(0, Number(e.target.value) || 0))}
                />
              </div>
            </div>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.overflowEnabled}
                onChange={(e) => set('overflowEnabled', e.target.checked)}
              />
              Use evenings and days off when a deadline needs it
            </label>
            {settings.overflowEnabled && (
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="st-ov-start">Overflow work from</label>
                  <input
                    id="st-ov-start"
                    className="input"
                    type="time"
                    value={settings.overflowWindow.start}
                    onChange={(e) =>
                      set('overflowWindow', { ...settings.overflowWindow, start: e.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor="st-ov-end">Overflow work until</label>
                  <input
                    id="st-ov-end"
                    className="input"
                    type="time"
                    value={settings.overflowWindow.end}
                    onChange={(e) =>
                      set('overflowWindow', { ...settings.overflowWindow, end: e.target.value })
                    }
                  />
                </div>
              </div>
            )}

            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.allDayEventsBlock}
                onChange={(e) => set('allDayEventsBlock', e.target.checked)}
              />
              All-day events block the whole day
            </label>
          </div>

          <div className="section">
            <h3>Defaults for new todos</h3>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="st-est">Estimate (min)</label>
                <input
                  id="st-est"
                  className="input"
                  type="number"
                  min={5}
                  step={5}
                  value={settings.defaultEstimateMinutes}
                  onChange={(e) => set('defaultEstimateMinutes', Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label htmlFor="st-minchunk">Min block (min)</label>
                <input
                  id="st-minchunk"
                  className="input"
                  type="number"
                  min={5}
                  step={5}
                  value={settings.defaultMinChunkMinutes}
                  onChange={(e) => set('defaultMinChunkMinutes', Number(e.target.value))}
                />
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="st-maxchunk">Max block (min)</label>
                <input
                  id="st-maxchunk"
                  className="input"
                  type="number"
                  min={5}
                  step={5}
                  placeholder="none"
                  value={settings.defaultMaxChunkMinutes ?? ''}
                  onChange={(e) =>
                    set(
                      'defaultMaxChunkMinutes',
                      e.target.value ? Number(e.target.value) : undefined,
                    )
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="st-buffer">Buffer after (min)</label>
                <input
                  id="st-buffer"
                  className="input"
                  type="number"
                  min={0}
                  step={5}
                  value={settings.defaultBufferMinutes}
                  onChange={(e) => set('defaultBufferMinutes', Number(e.target.value))}
                />
              </div>
            </div>
          </div>

          <div className="section">
            <h3>Google Calendar</h3>
            <div className="field">
              <label htmlFor="st-clientid">OAuth client ID</label>
              <input
                id="st-clientid"
                className="input mono"
                placeholder="1234-abcd.apps.googleusercontent.com"
                value={settings.googleClientId}
                onChange={(e) => set('googleClientId', e.target.value.trim())}
              />
              <span className="field-hint">
                See README.md for the five-minute Google Cloud setup. Stored only in this browser.
              </span>
            </div>

            {google.connected ? (
              <>
                <div className="row">
                  <span className="dot dot--on" />
                  <span style={{ fontSize: 13 }}>Connected as {google.email ?? 'unknown'}</span>
                  <div style={{ flex: 1 }} />
                  <button className="btn btn--sm" onClick={() => void google.refreshCalendars()}>
                    Refresh calendars
                  </button>
                  <button className="btn btn--sm btn--danger" onClick={() => void google.disconnect()}>
                    Disconnect
                  </button>
                </div>

                <div className="field">
                  <label htmlFor="st-target">Write blocks to</label>
                  <select
                    id="st-target"
                    className="select"
                    value={settings.googleTargetCalendarId}
                    onChange={(e) => set('googleTargetCalendarId', e.target.value)}
                  >
                    {google.calendars
                      .filter((c) => c.writable)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="st-interval">Background sync</label>
                  <select
                    id="st-interval"
                    className="select"
                    value={settings.syncIntervalMinutes}
                    onChange={(e) => set('syncIntervalMinutes', Number(e.target.value))}
                  >
                    <option value={0}>Off — sync only when I click</option>
                    <option value={5}>Every 5 minutes</option>
                    <option value={15}>Every 15 minutes</option>
                    <option value={30}>Every 30 minutes</option>
                    <option value={60}>Every hour</option>
                  </select>
                  <span className="field-hint">
                    Pauses while the tab is in the background, and catches up when you return.
                  </span>
                </div>

                {settings.syncIntervalMinutes > 0 && (
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={settings.backgroundSyncPush}
                      onChange={(e) => set('backgroundSyncPush', e.target.checked)}
                    />
                    Background syncs also write blocks to Google (off = pull only)
                  </label>
                )}

                <div className="field">
                  <label>Treat as busy when planning</label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {google.calendars.map((c) => (
                      <label key={c.id} className="checkbox">
                        <input
                          type="checkbox"
                          checked={settings.googleBusyCalendarIds.includes(c.id)}
                          onChange={(e) =>
                            set(
                              'googleBusyCalendarIds',
                              e.target.checked
                                ? [...settings.googleBusyCalendarIds, c.id]
                                : settings.googleBusyCalendarIds.filter((id) => id !== c.id),
                            )
                          }
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="row">
                <span className="dot dot--off" />
                <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>Not connected</span>
                <div style={{ flex: 1 }} />
                <button
                  className="btn btn--primary btn--sm"
                  disabled={!settings.googleClientId || google.busy}
                  onClick={() => void google.connect()}
                >
                  Connect
                </button>
              </div>
            )}
          </div>

          <div className="section">
            <h3>Data</h3>
            <div className="row">
              <button className="btn btn--sm" onClick={download}>
                Export backup
              </button>
              <button className="btn btn--sm" onClick={() => fileRef.current?.click()}>
                Import backup
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json"
                style={{ display: 'none' }}
                onChange={onFile}
              />
              <div style={{ flex: 1 }} />
              <button className="btn btn--sm btn--danger" onClick={() => setConfirmingReset(true)}>
                Reset everything
              </button>
            </div>
            {importError && <span style={{ color: 'var(--danger)', fontSize: 12 }}>{importError}</span>}
            <span className="field-hint">
              Resetting clears local data only; events already written to Google stay there.
            </span>
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn btn--primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>

      {confirmingReset && (
        <ConfirmDialog
          title="Reset everything?"
          message="All local todos, calendar entries and settings will be deleted. Events already written to Google stay there. This cannot be undone."
          confirmLabel="Delete everything"
          danger
          onCancel={() => setConfirmingReset(false)}
          onConfirm={() => {
            setConfirmingReset(false);
            resetAll();
            onClose();
          }}
        />
      )}
    </div>
  );
}
