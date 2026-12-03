import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  getFixtureMatch,
  type FixtureMatchView,
  type SeasonFixture,
  type SpatialEventView,
} from '@/features/football-dynasty/api';

type EventFilter = 'all' | 'movement' | 'pass' | 'tackle';

interface MatchAnalysisPanelProps {
  campaignId: string;
  gameDate: string;
  fixtures: SeasonFixture[];
  busy: boolean;
  onAdvanceToFixture: (days: number) => void;
}

function daysBetween(start: string, end: string): number {
  const startTime = Date.parse(start + 'T00:00:00.000Z');
  const endTime = Date.parse(end + 'T00:00:00.000Z');
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) return 0;
  return Math.max(0, Math.round((endTime - startTime) / 86_400_000));
}

function eventLabel(event: SpatialEventView, ru: boolean): string {
  if (event.event_type === 'movement') return ru ? 'Перемещение' : 'Movement';
  if (event.event_type === 'pass') return ru ? 'Передача' : 'Pass';
  return ru ? 'Отбор' : 'Tackle';
}

function shortName(value: string | null | undefined, fallback: string): string {
  return value?.trim() || fallback.slice(0, 8);
}

function matchEventLabel(eventType: string, ru: boolean): string {
  const labels: Record<string, [string, string]> = {
    shot: ['Удар', 'Shot'],
    goal: ['Гол', 'Goal'],
    save: ['Сейв', 'Save'],
    miss: ['Мимо', 'Miss'],
    substitution: ['Замена', 'Substitution'],
    half_time: ['Перерыв', 'Half-time'],
    full_time: ['Финальный свисток', 'Full-time'],
  };
  return labels[eventType]?.[ru ? 0 : 1] ?? eventType;
}

export function MatchAnalysisPanel({
  campaignId,
  gameDate,
  fixtures,
  busy,
  onAdvanceToFixture,
}: MatchAnalysisPanelProps) {
  const { i18n } = useTranslation();
  const ru = i18n.language.toLowerCase().startsWith('ru');
  const playedFixtures = fixtures.filter((fixture) => fixture.status === 'played');
  const initialFixtureId = playedFixtures[playedFixtures.length - 1]?.id ?? fixtures[0]?.id ?? '';
  const [selectedFixtureId, setSelectedFixtureId] = useState(initialFixtureId);
  const [report, setReport] = useState<FixtureMatchView | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [reportRetry, setReportRetry] = useState(0);
  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const [selectedHeatmapKey, setSelectedHeatmapKey] = useState('');

  const nextFixture = useMemo(() => fixtures
    .filter((fixture) => fixture.status !== 'played')
    .sort((a, b) => a.match_date.localeCompare(b.match_date))[0], [fixtures]);
  const daysToNextFixture = nextFixture ? daysBetween(gameDate, nextFixture.match_date) : 0;
  const selectedFixture = fixtures.find((fixture) => fixture.id === selectedFixtureId) ?? null;

  useEffect(() => {
    if (!fixtures.some((fixture) => fixture.id === selectedFixtureId)) {
      const latestPlayed = fixtures.filter((fixture) => fixture.status === 'played').slice(-1)[0];
      setSelectedFixtureId(latestPlayed?.id ?? fixtures[0]?.id ?? '');
    }
  }, [fixtures, selectedFixtureId]);

  useEffect(() => {
    let active = true;
    setReport(null);
    setReportError('');
    setSelectedHeatmapKey('');
    if (!selectedFixture || selectedFixture.status !== 'played') {
      setReportLoading(false);
      return () => { active = false; };
    }
    setReportLoading(true);
    getFixtureMatch(campaignId, selectedFixture.id)
      .then((value) => { if (active) setReport(value); })
      .catch(() => { if (active) setReportError(ru ? 'Не удалось загрузить отчёт матча.' : 'The match report could not be loaded.'); })
      .finally(() => { if (active) setReportLoading(false); });
    return () => { active = false; };
  }, [campaignId, selectedFixture?.id, selectedFixture?.status, ru, i18n.language, reportRetry]);

  const counts = useMemo(() => {
    const events = report?.spatial_events ?? [];
    return {
      movement: events.filter((event) => event.event_type === 'movement').length,
      pass: events.filter((event) => event.event_type === 'pass').length,
      tackle: events.filter((event) => event.event_type === 'tackle').length,
      goals: (report?.events ?? []).filter((event) => event.event_type === 'goal').length,
    };
  }, [report]);

  const heatmap = useMemo(() => {
    const rows = report?.heatmaps ?? [];
    return rows.find((row) => row.player_id === selectedHeatmapKey) ?? rows[0] ?? null;
  }, [report, selectedHeatmapKey]);
  const maxIntensity = heatmap ? Math.max(1, ...heatmap.bins.flat().map((value) => Number.isFinite(value) ? value : 0)) : 1;
  const visibleEvents = useMemo(() => {
    const events = report?.spatial_events ?? [];
    const filtered = eventFilter === 'all' ? events : events.filter((event) => event.event_type === eventFilter);
    return filtered.slice(-40).reverse();
  }, [report, eventFilter]);

  return (
    <section className="space-y-4">
      <div className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold">{ru ? 'Матчи и разбор' : 'Matches & analysis'}</div>
            <p className="mt-1 text-xs text-brand-muted">{ru ? 'Откройте сыгранный матч для просмотра движений, передач, отборов и тепловых карт.' : 'Open a played match to inspect movement, passes, tackles and player heatmaps.'}</p>
          </div>
          {nextFixture && daysToNextFixture > 0 && (
            <button type="button" className="inline-flex items-center gap-2 rounded-xl bg-brand-accent px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
              disabled={busy} onClick={() => {
                if (nextFixture) setSelectedFixtureId(nextFixture.id);
                onAdvanceToFixture(Math.max(1, daysToNextFixture));
              }}>
              {ru ? `Дойти до матча · ${Math.max(1, daysToNextFixture)} дн.` : `Advance to match · ${Math.max(1, daysToNextFixture)} days`}
            </button>
          )}
        </div>
        <div className="space-y-2">
          {fixtures.map((fixture) => {
            const selected = fixture.id === selectedFixtureId;
            const played = fixture.status === 'played';
            return (
              <button key={fixture.id} type="button" onClick={() => setSelectedFixtureId(fixture.id)}
                aria-pressed={selected}
                className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-3 text-left transition ${selected ? 'border-brand-accent bg-brand-accent/10' : 'border-brand-border bg-brand-bg hover:border-brand-accent/50'}`}>
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] text-brand-muted">{ru ? 'Тур' : 'Matchday'} {fixture.matchday} · {new Date(fixture.match_date + 'T00:00:00Z').toLocaleDateString(ru ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
                  <span className="mt-1 block text-sm font-semibold">{fixture.home_team} <span className="mx-1 text-brand-muted">{played ? `${fixture.home_goals ?? 0} : ${fixture.away_goals ?? 0}` : '—'}</span> {fixture.away_team}</span>
                </span>
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-medium ${played ? 'bg-emerald-500/10 text-emerald-300' : 'bg-white/5 text-brand-muted'}`}>
                  {played ? (ru ? 'Отчёт доступен' : 'Report available') : (ru ? 'Ожидается' : 'Upcoming')}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {selectedFixture && selectedFixture.status !== 'played' && (
        <div className="rounded-2xl border border-brand-border bg-brand-surface p-5">
          <div className="text-sm font-semibold">{ru ? 'Матч ещё не сыгран' : 'This fixture has not been played yet'}</div>
          <p className="mt-1 text-sm text-brand-muted">
            {ru ? `Отчёт появится после наступления ${selectedFixture.match_date} по игровому календарю и обработки матча симулятором.` : `The report will be available after the in-game date reaches ${selectedFixture.match_date} and the simulator processes the fixture.`}
          </p>
        </div>
      )}

      {reportLoading && <div className="rounded-2xl border border-brand-border bg-brand-surface p-5 text-sm text-brand-muted">{ru ? 'Загружаем сохранённые события матча…' : 'Loading persisted match events…'}</div>}
      {reportError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
          <span>{reportError}</span>
          <button type="button" className="rounded-lg border border-red-200/30 px-3 py-1.5 text-xs" onClick={() => setReportRetry((value) => value + 1)}>
            {ru ? 'Повторить' : 'Retry'}
          </button>
        </div>
      )}

      {report && (
        <>
          <div className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-5">
            <div className="text-xs text-brand-muted">{ru ? 'Матч' : 'Fixture'} {report.fixture.matchday} · {report.fixture.match_date}</div>
            <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
              <div className="text-sm font-semibold">{report.fixture.home_team}</div>
              <div className="rounded-xl bg-brand-bg px-4 py-2 text-2xl font-bold tabular-nums">
                {report.fixture.home_goals ?? 0} : {report.fixture.away_goals ?? 0}
              </div>
              <div className="text-right text-sm font-semibold">{report.fixture.away_team}</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {([
              ['movement', ru ? 'Перемещения' : 'Movements', counts.movement],
              ['pass', ru ? 'Передачи' : 'Passes', counts.pass],
              ['tackle', ru ? 'Отборы' : 'Tackles', counts.tackle],
              ['goals', ru ? 'Голы' : 'Goals', counts.goals],
            ] as const).map(([key, label, value]) => (
              <div key={key} className="rounded-xl border border-brand-border bg-brand-surface p-4">
                <div className="text-xs text-brand-muted">{label}</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
              </div>
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.05fr_0.95fr]">
            <section className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold">{ru ? 'Тепловая карта игрока' : 'Player heatmap'}</div>
                  <p className="mt-1 text-xs text-brand-muted">{ru ? 'Частота пребывания по 100 зонам поля · из сохранённых координат симуляции' : 'Presence across 100 pitch zones · derived from persisted simulator coordinates'}</p>
                </div>
                {heatmap && (
                  <select className="max-w-full rounded-xl border border-brand-border bg-brand-bg px-3 py-2 text-xs text-white"
                    aria-label={ru ? 'Игрок для heatmap' : 'Heatmap player'}
                    value={heatmap.player_id}
                    onChange={(event) => setSelectedHeatmapKey(event.target.value)}>
                    {(report.heatmaps ?? []).map((row) => (
                      <option key={row.player_id} value={row.player_id}>
                        {shortName(row.team_name, row.team_id)} · {shortName(row.player_name, row.player_id)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {heatmap ? (
                <>
                  <div className="relative mx-auto aspect-[16/10] w-full overflow-hidden rounded-xl border border-emerald-200/30 bg-[#174737]">
                    <div className="pointer-events-none absolute inset-2 rounded-sm border border-white/35">
                      <div className="absolute bottom-0 left-1/2 top-0 border-l border-white/25" />
                      <div className="absolute left-1/2 top-1/2 h-1/3 aspect-square -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/25" />
                      <div className="absolute left-1/2 top-0 h-[17%] w-[38%] -translate-x-1/2 border-x border-b border-white/25" />
                      <div className="absolute bottom-0 left-1/2 h-[17%] w-[38%] -translate-x-1/2 border-x border-t border-white/25" />
                    </div>
                    <div className="absolute inset-2 grid grid-cols-10 grid-rows-10">
                      {heatmap.bins.flatMap((row, y) => row.map((value, x) => (
                        <div key={`${y}-${x}`} title={`Zone ${x + 1}, ${y + 1}: ${value}`}
                          className="border border-white/5"
                          style={{ backgroundColor: `rgba(249, 115, 22, ${Math.max(0.03, Math.min(0.82, Number(value || 0) / maxIntensity * 0.82))})` }} />
                      )))}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-col items-center gap-1 text-[11px] text-brand-muted">
                    <span>{ru ? 'Ворота хозяев поля' : 'Home goal line'}</span>
                    <span>{ru ? `Замеров: ${heatmap.samples}` : `Samples: ${heatmap.samples}`}</span>
                    <span>{ru ? 'Ворота гостей' : 'Away goal line'}</span>
                  </div>
                </>
              ) : (
                <div className="rounded-xl bg-brand-bg p-5 text-sm text-brand-muted">
                  {ru ? 'Для этого матча нет сохранённых данных heatmap.' : 'No persisted heatmap data is available for this fixture.'}
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold">{ru ? 'Хронология действий' : 'Action timeline'}</div>
                  <p className="mt-1 text-xs text-brand-muted">{ru ? 'Координаты взяты из событий матча, последние 40 записей' : 'Coordinates from match events, latest 40 records'}</p>
                </div>
                <select aria-label={ru ? 'Фильтр событий' : 'Event filter'} className="rounded-xl border border-brand-border bg-brand-bg px-3 py-2 text-xs text-white"
                  value={eventFilter} onChange={(event) => setEventFilter(event.target.value as EventFilter)}>
                  <option value="all">{ru ? 'Все' : 'All'}</option>
                  <option value="movement">{ru ? 'Движения' : 'Movement'}</option>
                  <option value="pass">{ru ? 'Передачи' : 'Passes'}</option>
                  <option value="tackle">{ru ? 'Отборы' : 'Tackles'}</option>
                </select>
              </div>
              {visibleEvents.length ? (
                <div className="max-h-[440px] space-y-2 overflow-y-auto pr-1">
                  {visibleEvents.map((event) => {
                    const fromX = 2 + event.from_x / 10000 * 96;
                    const fromY = 2 + event.from_y / 10000 * 56;
                    const toX = 2 + event.to_x / 10000 * 96;
                    const toY = 2 + event.to_y / 10000 * 56;
                    return (
                      <div key={event.sequence} className="flex items-center gap-3 rounded-xl bg-brand-bg p-3">
                        <div className="w-10 shrink-0 text-xs font-semibold tabular-nums text-brand-muted">{event.minute}'</div>
                        <svg viewBox="0 0 100 60" className="h-10 w-16 shrink-0 rounded border border-emerald-100/20 bg-[#174737]" role="img" aria-label={eventLabel(event, ru)}>
                          <line x1="50" y1="0" x2="50" y2="60" stroke="rgba(255,255,255,.18)" />
                          <line x1={fromX} y1={fromY} x2={toX} y2={toY} stroke="#fbbf24" strokeWidth="2.5" />
                          <circle cx={fromX} cy={fromY} r="3" fill="#fff" />
                          <circle cx={toX} cy={toY} r="3" fill="#fbbf24" />
                        </svg>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold">{eventLabel(event, ru)} · {shortName(event.team_name, event.team_id)}</div>
                          <div className="mt-0.5 truncate text-xs text-brand-muted">
                            {shortName(event.player_name, event.player_id)}
                            {event.related_player_id ? ` → ${shortName(event.related_player_name, event.related_player_id)}` : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl bg-brand-bg p-5 text-sm text-brand-muted">
                  {ru ? 'Нет событий для выбранного фильтра.' : 'No events match this filter.'}
                </div>
              )}
            </section>
          </div>

          <section className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-5">
            <div className="mb-3 text-sm font-semibold">{ru ? 'Протокол матча' : 'Match event log'}</div>
            {report.events.length ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {report.events.map((event) => (
                  <div key={event.sequence} className="rounded-xl bg-brand-bg px-3 py-2.5 text-xs">
                    <span className="font-semibold tabular-nums">{event.minute}'</span>
                    <span className="mx-2 text-brand-muted">{matchEventLabel(event.event_type, ru)}</span>
                    <span>{event.player_name ?? (ru ? 'Игрок не указан' : 'Player unavailable')}</span>
                    {event.related_player_name && <span className="text-brand-muted"> · {event.related_player_name}</span>}
                    {event.team_name && <span className="ml-1 text-brand-muted">({event.team_name})</span>}
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl bg-brand-bg p-4 text-sm text-brand-muted">{ru ? 'В протоколе нет записей.' : 'No match events were recorded.'}</div>
            )}
          </section>
        </>
      )}

      {report && !report.spatial_events.length && (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-4 text-sm text-amber-200">
          {ru ? 'Для этого матча нет сохранённых пространственных событий. Интерфейс не подменяет их демонстрационными данными.' : 'No spatial events were persisted for this match. The interface does not substitute demo data.'}
        </div>
      )}
    </section>
  );
}
