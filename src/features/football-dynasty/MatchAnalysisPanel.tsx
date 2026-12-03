import { useEffect, useMemo, useState } from 'react';
import {
  getFixtureMatch,
  type FixtureMatchView,
  type SeasonFixture,
  type SpatialEventType,
} from '@/features/football-dynasty/api';

type AnalysisView = 'flow' | 'heatmap';
type EventFilter = 'all' | SpatialEventType;

interface MatchAnalysisPanelProps {
  campaignId: string;
  fixture: SeasonFixture;
  language: string;
}

const eventLabels = (ru: boolean): Record<SpatialEventType, string> => ({
  movement: ru ? 'Перемещения' : 'Movement',
  pass: ru ? 'Передачи' : 'Passes',
  tackle: ru ? 'Отборы' : 'Tackles',
});

const pitchX = (value: number) => 20 + (Math.max(0, Math.min(10_000, value)) / 10_000) * 960;
const pitchY = (value: number) => 20 + (Math.max(0, Math.min(10_000, value)) / 10_000) * 600;

export function MatchAnalysisPanel({ campaignId, fixture, language }: MatchAnalysisPanelProps) {
  const ru = language.startsWith('ru');
  const [report, setReport] = useState<FixtureMatchView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<AnalysisView>('flow');
  const [filter, setFilter] = useState<EventFilter>('all');
  const [selectedPlayerId, setSelectedPlayerId] = useState('');

  useEffect(() => {
    let current = true;
    setLoading(true);
    setLoadError(false);
    setReport(null);
    getFixtureMatch(campaignId, fixture.id)
      .then((result) => {
        if (current) setReport(result);
      })
      .catch(() => {
        if (current) setLoadError(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [campaignId, fixture.id, retry]);

  useEffect(() => {
    setSelectedPlayerId(report?.heatmaps[0]?.player_id ?? '');
  }, [report]);

  const counts = useMemo(() => {
    const events = report?.spatial_events ?? [];
    return {
      movement: events.filter((event) => event.event_type === 'movement').length,
      pass: events.filter((event) => event.event_type === 'pass').length,
      tackle: events.filter((event) => event.event_type === 'tackle').length,
    };
  }, [report]);

  const filteredEvents = useMemo(() => (report?.spatial_events ?? []).filter((event) =>
    filter === 'all' || event.event_type === filter,
  ), [filter, report]);

  const visibleMovement = filteredEvents
    .filter((event) => event.event_type === 'movement')
    .filter((_, index) => index % 4 === 0);
  const visibleActions = filteredEvents.filter((event) => event.event_type !== 'movement');
  const pitchEvents = [...visibleMovement, ...visibleActions];
  const timelineSource = filter === 'movement' ? filteredEvents : visibleActions;
  const timelineEvents = timelineSource.slice(0, 32);
  const selectedHeatmap = report?.heatmaps.find((item) => item.player_id === selectedPlayerId) ?? null;
  const bins = Array.from({ length: 10 }, (_, y) =>
    Array.from({ length: 10 }, (_, x) => {
      const row = selectedHeatmap?.bins?.[y];
      const value = Number(row?.[x] ?? 0);
      return Number.isFinite(value) && value > 0 ? value : 0;
    }),
  );
  const maxBin = Math.max(1, ...bins.flat());

  const teamLabel = (event: (typeof filteredEvents)[number]) =>
    event.team_name || (ru ? 'Команда' : 'Team');
  const actionPlayerLabel = (event: (typeof filteredEvents)[number]) =>
    event.player_name || (ru ? 'Игрок' : 'Player');
  const relatedPlayerLabel = (event: (typeof filteredEvents)[number]) =>
    event.related_player_name || (ru ? 'партнёр / соперник' : 'teammate / opponent');

  return (
    <section className="rounded-2xl border border-brand-accent/30 bg-brand-surface p-4 sm:p-6" aria-label={ru ? 'Разбор матча' : 'Match analysis'}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs uppercase tracking-[0.16em] text-brand-accent">{ru ? 'Аналитика матча' : 'Match intelligence'}</div>
          <h3 className="mt-1 text-lg font-semibold">{fixture.home_team} {fixture.home_goals ?? 0} : {fixture.away_goals ?? 0} {fixture.away_team}</h3>
          <p className="mt-1 text-xs text-brand-muted">{ru ? 'Пространственные события, передачи, отборы и зоны активности игроков' : 'Spatial events, passes, tackles and player activity zones'}</p>
        </div>
        <button type="button" onClick={() => setRetry((value) => value + 1)} disabled={loading} className="rounded-lg border border-brand-border px-3 py-2 text-xs text-brand-muted transition hover:border-brand-accent disabled:opacity-50">
          {ru ? 'Обновить отчёт' : 'Refresh report'}
        </button>
      </div>

      {loading && <div className="rounded-xl bg-brand-bg p-6 text-center text-sm text-brand-muted">{ru ? 'Загружаем данные матча…' : 'Loading match data…'}</div>}

      {!loading && loadError && (
        <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm">
          <p>{ru ? 'Не удалось загрузить отчёт матча. Данные не подменяются демонстрационными.' : 'The match report could not be loaded. No demo data is substituted.'}</p>
          <button type="button" className="mt-3 rounded-lg border border-brand-border px-3 py-2 text-xs" onClick={() => setRetry((value) => value + 1)}>
            {ru ? 'Повторить' : 'Retry'}
          </button>
        </div>
      )}

      {!loading && report && (
        <>
          <div className="mb-5 grid grid-cols-3 gap-2">
            {([
              ['movement', counts.movement, ru ? 'Траектории' : 'Trajectories'],
              ['pass', counts.pass, ru ? 'Передачи' : 'Passes'],
              ['tackle', counts.tackle, ru ? 'Отборы' : 'Tackles'],
            ] as const).map(([key, count, label]) => (
              <div key={key} className="rounded-xl bg-brand-bg p-3">
                <div className="text-[11px] text-brand-muted">{label}</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">{count.toLocaleString(language)}</div>
              </div>
            ))}
          </div>

          <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label={ru ? 'Вид анализа' : 'Analysis view'}>
            <button type="button" role="tab" aria-selected={view === 'flow'} onClick={() => setView('flow')}
              className={`rounded-lg border px-3 py-2 text-xs font-medium ${view === 'flow' ? 'border-brand-accent bg-brand-accent/10 text-white' : 'border-brand-border text-brand-muted'}`}>
              {ru ? 'Карта матча' : 'Match map'}
            </button>
            <button type="button" role="tab" aria-selected={view === 'heatmap'} onClick={() => setView('heatmap')}
              className={`rounded-lg border px-3 py-2 text-xs font-medium ${view === 'heatmap' ? 'border-brand-accent bg-brand-accent/10 text-white' : 'border-brand-border text-brand-muted'}`}>
              {ru ? 'Тепловые карты' : 'Heatmaps'}
            </button>
          </div>

          {view === 'flow' && (
            <>
              <div className="mb-3 flex flex-wrap gap-2" aria-label={ru ? 'Фильтр событий' : 'Event filter'}>
                {([
                  ['all', ru ? 'Все события' : 'All events'],
                  ['movement', ru ? 'Перемещения' : 'Movement'],
                  ['pass', ru ? 'Передачи' : 'Passes'],
                  ['tackle', ru ? 'Отборы' : 'Tackles'],
                ] as const).map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
                    className={`rounded-full border px-3 py-1.5 text-[11px] ${filter === key ? 'border-brand-accent text-white' : 'border-brand-border text-brand-muted'}`}>
                    {label}
                  </button>
                ))}
              </div>

              <div className="overflow-hidden rounded-xl border border-brand-border bg-[#0b5138]">
                <svg viewBox="0 0 1000 640" className="block h-auto w-full" role="img" aria-label={ru ? 'Карта перемещений и игровых действий на поле' : 'Map of player movement and match actions'}>
                  <rect x="20" y="20" width="960" height="600" fill="#0b5138" stroke="#e5f5ec" strokeOpacity="0.85" strokeWidth="3" />
                  <line x1="500" y1="20" x2="500" y2="620" stroke="#e5f5ec" strokeOpacity="0.55" strokeWidth="2" />
                  <circle cx="500" cy="320" r="82" fill="none" stroke="#e5f5ec" strokeOpacity="0.55" strokeWidth="2" />
                  <rect x="20" y="190" width="150" height="260" fill="none" stroke="#e5f5ec" strokeOpacity="0.55" strokeWidth="2" />
                  <rect x="830" y="190" width="150" height="260" fill="none" stroke="#e5f5ec" strokeOpacity="0.55" strokeWidth="2" />
                  <rect x="20" y="260" width="55" height="120" fill="none" stroke="#e5f5ec" strokeOpacity="0.55" strokeWidth="2" />
                  <rect x="925" y="260" width="55" height="120" fill="none" stroke="#e5f5ec" strokeOpacity="0.55" strokeWidth="2" />
                  <defs>
                    <marker id="match-analysis-arrow" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto">
                      <path d="M0,0 L6,3 L0,6" fill="none" stroke="#f8fafc" strokeWidth="1.2" />
                    </marker>
                  </defs>
                  {pitchEvents.map((event) => {
                    const stroke = event.event_type === 'movement' ? '#93c5fd' : event.event_type === 'pass' ? '#facc15' : '#fb7185';
                    const width = event.event_type === 'movement' ? 2 : 4;
                    return (
                      <g key={event.sequence}>
                        <line x1={pitchX(event.from_x)} y1={pitchY(event.from_y)} x2={pitchX(event.to_x)} y2={pitchY(event.to_y)}
                          stroke={stroke} strokeWidth={width} strokeOpacity={event.event_type === 'movement' ? 0.38 : 0.95}
                          strokeLinecap="round" markerEnd={event.event_type === 'movement' ? undefined : 'url(#match-analysis-arrow)'} />
                        {event.event_type !== 'movement' && <circle cx={pitchX(event.to_x)} cy={pitchY(event.to_y)} r="5" fill={stroke} stroke="#082f24" strokeWidth="2" />}
                      </g>
                    );
                  })}
                </svg>
              </div>

              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[11px] text-brand-muted">
                <span className="inline-flex items-center gap-2"><i className="h-2 w-5 rounded bg-sky-300" />{ru ? 'Перемещения игроков' : 'Player movement'}</span>
                <span className="inline-flex items-center gap-2"><i className="h-2 w-5 rounded bg-amber-300" />{ru ? 'Передачи' : 'Passes'}</span>
                <span className="inline-flex items-center gap-2"><i className="h-2 w-5 rounded bg-rose-400" />{ru ? 'Отборы' : 'Tackles'}</span>
                {(filter === 'all' || filter === 'movement') && counts.movement > visibleMovement.length && (
                  <span>{ru ? 'Для читаемости показана каждая четвёртая траектория.' : 'Every fourth movement trace is drawn for readability.'}</span>
                )}
              </div>

              <div className="mt-5">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <h4 className="text-sm font-semibold">{ru ? 'Ключевые игровые действия' : 'Key match actions'}</h4>
                  <span className="text-[11px] text-brand-muted">{timelineEvents.length} / {timelineSource.length}</span>
                </div>
                {timelineEvents.length === 0 ? (
                  <p className="rounded-lg bg-brand-bg p-3 text-xs text-brand-muted">{ru ? 'Для выбранного фильтра событий нет.' : 'There are no events for this filter.'}</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {timelineEvents.map((event) => (
                      <div key={event.sequence} className="rounded-lg bg-brand-bg p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{eventLabels(ru)[event.event_type]}</span>
                          <span className="tabular-nums text-brand-muted">{event.minute}{ru ? '′' : "'"}</span>
                        </div>
                        <div className="mt-1 text-brand-muted">{teamLabel(event)}</div>
                        <div className="mt-1">{actionPlayerLabel(event)}{event.event_type !== 'movement' ? ` → ${relatedPlayerLabel(event)}` : ''}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {view === 'heatmap' && (
            <div className="space-y-3">
              {report.heatmaps.length === 0 ? (
                <p className="rounded-xl bg-brand-bg p-4 text-sm text-brand-muted">
                  {ru ? 'Тепловые карты ещё не записаны для этого матча. Они создаются после симуляции матча с составами.' : 'No heatmaps have been stored for this fixture. They are generated when a match is simulated with player lineups.'}
                </p>
              ) : (
                <>
                  <label className="block text-xs text-brand-muted">
                    {ru ? 'Игрок' : 'Player'}
                    <select value={selectedPlayerId} onChange={(event) => setSelectedPlayerId(event.target.value)}
                      className="mt-2 w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2.5 text-sm text-white">
                      {report.heatmaps.map((item) => (
                        <option key={item.player_id} value={item.player_id}>
                          {item.player_name || item.player_id.slice(0, 8)} · {item.team_name || (ru ? 'Команда' : 'Team')}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedHeatmap && (
                    <>
                      <div className="overflow-hidden rounded-xl border border-brand-border bg-[#0b5138]">
                        <svg viewBox="0 0 1000 640" className="block h-auto w-full" role="img" aria-label={ru ? `Тепловая карта игрока ${selectedHeatmap.player_name ?? ''}` : `Player heatmap for ${selectedHeatmap.player_name ?? ''}`}>
                          <rect x="20" y="20" width="960" height="600" fill="#0b5138" stroke="#e5f5ec" strokeOpacity="0.85" strokeWidth="3" />
                          <line x1="500" y1="20" x2="500" y2="620" stroke="#e5f5ec" strokeOpacity="0.5" strokeWidth="2" />
                          <circle cx="500" cy="320" r="82" fill="none" stroke="#e5f5ec" strokeOpacity="0.5" strokeWidth="2" />
                          {bins.flatMap((row, y) => row.map((value, x) => (
                            <rect key={`${y}-${x}`} x={20 + x * 96} y={20 + y * 60} width="96" height="60"
                              fill="#fb923c" fillOpacity={value > 0 ? 0.12 + (value / maxBin) * 0.78 : 0.015} />
                          )))}
                          <rect x="20" y="20" width="960" height="600" fill="none" stroke="#e5f5ec" strokeOpacity="0.85" strokeWidth="3" />
                        </svg>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-brand-muted">
                        <span>{selectedHeatmap.player_name || (ru ? 'Игрок' : 'Player')} · {selectedHeatmap.team_name || (ru ? 'Команда' : 'Team')}</span>
                        <span>{ru ? 'Отсчётов активности' : 'Activity samples'}: {selectedHeatmap.samples.toLocaleString(language)}</span>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {report.spatial_events.length === 0 && report.heatmaps.length === 0 && (
            <p className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-amber-200">
              {ru ? 'Для этого матча пространственная телеметрия не найдена. Старые или неполные матчи не заполняются вымышленными данными.' : 'No spatial telemetry was found for this match. Older or incomplete fixtures are not filled with invented data.'}
            </p>
          )}
        </>
      )}
    </section>
  );
}
