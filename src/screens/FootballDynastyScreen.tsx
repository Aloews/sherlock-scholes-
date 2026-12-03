import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MatchAnalysisPanel } from '@/features/football-dynasty/MatchAnalysisPanel';
import { IconArrowLeft, IconCrown, IconBuildingStadium, IconUsers, IconCalendarEvent, IconCoins, IconPlus, IconHourglass } from '@tabler/icons-react';
import {
  advanceGameTime, createCampaign, createHeir, executeSuccession, getCampaign, getSeason, listGameEvents, resolveGameEvent,
  listWorldEvents, respondToWorldEvent, listCampaigns, previewSuccession, getSquad, saveLineup, setPlayerTraining,
  type CampaignSummary, type CampaignView, type CampaignSquadView, type Character, type GameEvent, type SeasonView, type WorldEvent, resolveLineupSelection, toggleLineupPlayer, canToggleLineupPlayer, canAssignGoalkeepingTraining, resolveSelectedCampaignId,
} from '@/features/football-dynasty/api';

const inputClass = 'w-full rounded-xl border border-brand-border bg-brand-bg px-3 py-2.5 text-sm text-white outline-none focus:border-brand-accent';
const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-xl bg-brand-accent px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50';
const quietButtonClass = 'inline-flex items-center justify-center gap-2 rounded-xl border border-brand-border bg-brand-surface px-4 py-2.5 text-sm text-white transition hover:border-brand-accent/60 disabled:opacity-50';

const SELECTED_CAMPAIGN_STORAGE_KEY = 'sherlock:football-dynasty:selected-campaign';

function readStoredCampaignId(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(SELECTED_CAMPAIGN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

async function loadCampaignPanels(campaignId: string, status: string) {
  let events: GameEvent[] = [];
  let worldEvents: WorldEvent[] = [];
  let worldEventsFailed = false;
  let season: SeasonView | null = null;
  let candidates: Character[] = [];
  let eventsFailed = false;
  let failed = false;

  try { events = await listGameEvents(campaignId); }
  catch { eventsFailed = true; failed = true; }

  try { worldEvents = await listWorldEvents(campaignId); }
  catch { worldEventsFailed = true; failed = true; }

  try { season = await getSeason(campaignId); }
  catch { failed = true; }

  if (status === 'succession_pending') {
    try { candidates = await previewSuccession(campaignId); }
    catch { failed = true; }
  }

  return { events, worldEvents, worldEventsFailed, season, candidates, eventsFailed, failed };
}

export function FootballDynastyScreen() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [campaign, setCampaign] = useState<CampaignView | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [campaignListLoaded, setCampaignListLoaded] = useState(false);
  const [candidates, setCandidates] = useState<Character[]>([]);
  const [events, setEvents] = useState<GameEvent[]>([]);
  const [worldEvents, setWorldEvents] = useState<WorldEvent[]>([]);
  const [worldEventsLoadFailed, setWorldEventsLoadFailed] = useState(false);
  const [eventsLoadFailed, setEventsLoadFailed] = useState(false);
  const [activeTab, setActiveTab] = useState<'club' | 'matches' | 'events' | 'dynasty' | 'squad'>('events');
  const [squad, setSquad] = useState<CampaignSquadView | null>(null);
  const [squadLoading, setSquadLoading] = useState(false);
  const [squadLoadFailed, setSquadLoadFailed] = useState(false);
  const [squadRetry, setSquadRetry] = useState(0);
  const [starterIds, setStarterIds] = useState<string[]>([]);
  const [substituteIds, setSubstituteIds] = useState<string[]>([]);
  const [lineupFormation, setLineupFormation] = useState('4-3-3');
  const [lineupSaved, setLineupSaved] = useState(false);
  const [trainingTarget, setTrainingTarget] = useState('team');
  const [trainingFocus, setTrainingFocus] = useState<'finishing' | 'passing' | 'defending' | 'physical' | 'goalkeeping' | 'balanced' | 'recovery'>('balanced');
  const [trainingIntensity, setTrainingIntensity] = useState(60);
  const [season, setSeason] = useState<SeasonView | null>(null);
  const [selectedFixtureId, setSelectedFixtureId] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [campaignName, setCampaignName] = useState('');
  const [founderName, setFounderName] = useState('');
  const [dynastyName, setDynastyName] = useState('');
  const [clubName, setClubName] = useState('');
  const [origin, setOrigin] = useState('entrepreneur');
  const [mode, setMode] = useState<'sandbox' | 'scenario'>('sandbox');
  const [heirName, setHeirName] = useState('');
  const [heirAge, setHeirAge] = useState(16);

  const refreshCampaigns = useCallback(async () => {
    const rows = await listCampaigns();
    setCampaigns(rows);
    setSelectedId((current) => resolveSelectedCampaignId(rows, current));
  }, []);

  const refreshSelected = useCallback(async (id: string, preferredTab?: 'club' | 'matches' | 'events' | 'dynasty' | 'squad') => {
    setEventsLoadFailed(false);
    setWorldEventsLoadFailed(false);
    try {
      const data = await getCampaign(id);
      setCampaign(data);
      const panels = await loadCampaignPanels(id, data.campaign.status);
      setCandidates(panels.candidates);
      setEvents(panels.events);
      setWorldEvents(panels.worldEvents);
      setWorldEventsLoadFailed(panels.worldEventsFailed);
      setEventsLoadFailed(panels.eventsFailed);
      setSeason(panels.season);
      setActiveTab(preferredTab ?? (panels.eventsFailed || panels.worldEventsFailed || panels.events.some((event) => event.status === 'pending') || panels.worldEvents.some((event) => event.state === 'known' && event.event_type === 'theft_near_club') ? 'events' : 'club'));
      if (panels.failed) setError(t('dynasty.error'));
    } catch (error) {
      setEventsLoadFailed(true);
      throw error;
    }
  }, [t]);

  useEffect(() => {
    let active = true;
    setBusy('loading');
    listCampaigns()
      .then((rows) => {
        if (!active) return;
        setCampaigns(rows);
        setSelectedId((current) => resolveSelectedCampaignId(rows, current || readStoredCampaignId()));
        setCampaignListLoaded(true);
      })
      .catch(() => { if (active) setError(t('dynasty.error')); })
      .finally(() => { if (active) setBusy(''); });
    return () => { active = false; };
  }, [t]);

  useEffect(() => {
    if (!campaignListLoaded || typeof window === 'undefined') return;
    try {
      if (selectedId) window.localStorage.setItem(SELECTED_CAMPAIGN_STORAGE_KEY, selectedId);
      else window.localStorage.removeItem(SELECTED_CAMPAIGN_STORAGE_KEY);
    } catch {
      // Campaign loading and switching must continue when browser storage is unavailable.
    }
  }, [campaignListLoaded, selectedId]);

  useEffect(() => {
    setSelectedFixtureId('');
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setCampaign(null);
      setSeason(null);
      setEvents([]);
      setWorldEvents([]);
      setWorldEventsLoadFailed(false);
      setEventsLoadFailed(false);
      return;
    }
    let active = true;
    setBusy('loading');
    setError('');
    setEventsLoadFailed(false);
    setWorldEventsLoadFailed(false);
    (async () => {
      try {
        const data = await getCampaign(selectedId);
        if (!active) return;
        setCampaign(data);
        const panels = await loadCampaignPanels(selectedId, data.campaign.status);
        if (!active) return;
        setCandidates(panels.candidates);
        setEvents(panels.events);
        setWorldEvents(panels.worldEvents);
        setWorldEventsLoadFailed(panels.worldEventsFailed);
        setEventsLoadFailed(panels.eventsFailed);
        setSeason(panels.season);
        setActiveTab(panels.eventsFailed || panels.worldEventsFailed || panels.events.some((event) => event.status === 'pending') || panels.worldEvents.some((event) => event.state === 'known' && event.event_type === 'theft_near_club') ? 'events' : 'club');
        if (panels.failed) setError(t('dynasty.error'));
      } catch {
        if (active) {
          setEventsLoadFailed(true);
          setError(t('dynasty.error'));
        }
      } finally {
        if (active) setBusy('');
      }
    })();
    return () => { active = false; };
  }, [selectedId, t]);

  useEffect(() => {
    if (activeTab !== 'squad' || !selectedId) return;
    let active = true;
    setSquad(null);
    setSquadLoadFailed(false);
    setSquadLoading(true);
    getSquad(selectedId)
      .then((data) => { if (active) { setSquad(data); setTrainingTarget('team'); } })
      .catch(() => { if (active) setSquadLoadFailed(true); })
      .finally(() => { if (active) setSquadLoading(false); });
    return () => { active = false; };
  }, [activeTab, selectedId, squadRetry]);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError('');
    try { await action(); }
    catch { setError(t('dynasty.error')); }
    finally { setBusy(''); }
  };

  const squadFixtureDate = squad?.next_fixture_id
    ? season?.fixtures.find((fixture) => fixture.id === squad.next_fixture_id)?.match_date
    : undefined;

  useEffect(() => {
    if (!squad) return;
    const selection = resolveLineupSelection(squad, squadFixtureDate ?? campaign?.campaign.game_date);
    setLineupFormation(selection.formation);
    setStarterIds(selection.starterIds);
    setSubstituteIds(selection.substituteIds);
    setLineupSaved(false);
  }, [squad, squadFixtureDate, campaign?.campaign.game_date]);

  const nextFixture = squad?.next_fixture_id ? season?.fixtures.find((fixture) => fixture.id === squad.next_fixture_id) : undefined;
  const selectedFixture = season?.fixtures.find((fixture) => fixture.id === selectedFixtureId && fixture.status === 'played') ?? null;
  const goalkeepingTrainingAllowed = squad ? canAssignGoalkeepingTraining(trainingTarget, squad.players) : trainingTarget === 'team';
  const toggleLineupRole = (playerId: string) => {
    const next = toggleLineupPlayer({ starterIds, substituteIds }, playerId);
    setLineupSaved(false);
    setStarterIds(next.starterIds);
    setSubstituteIds(next.substituteIds);
  };
  const persistTraining = () => {
    if (!campaign || !squad) return;
    if (trainingFocus === 'goalkeeping' && !canAssignGoalkeepingTraining(trainingTarget, squad.players)) return;
    const playerIds = trainingTarget === 'team'
      ? squad.players.filter((player) => trainingFocus !== 'goalkeeping' || player.position === 'goalkeeper').map((player) => player.id)
      : [trainingTarget];
    if (!playerIds.length) return;
    void run('save-training', async () => {
      await setPlayerTraining(campaign.campaign.id, {
        player_ids: playerIds,
        focus: trainingFocus,
        intensity: trainingFocus === 'recovery' ? 0 : trainingIntensity,
      });
      setSquad(await getSquad(campaign.campaign.id));
    });
  };

  const persistLineup = () => {
    if (!campaign || !nextFixture || starterIds.length !== 11 || substituteIds.length > 7) return;
    void run('save-lineup', async () => {
      await saveLineup(campaign.campaign.id, nextFixture.id, { formation: lineupFormation, starter_ids: starterIds, substitute_ids: substituteIds });
      setLineupSaved(true);
    });
  };

  const submitCampaign = () => run('create', async () => {
    const created = await createCampaign({
      name: campaignName, mode, origin, founder_name: founderName,
      dynasty_name: dynastyName, club_name: clubName,
    });
    await refreshCampaigns();
    setSelectedId(created.id);
    setShowCreate(false);
  });

  const submitHeir = () => {
    if (!campaign || !heirName.trim()) return;
    void run('heir', async () => {
      await createHeir(campaign.campaign.id, { name: heirName.trim(), age: heirAge });
      setHeirName('');
      await refreshSelected(campaign.campaign.id);
    });
  };

  const advance = (days: number) => {
    if (!campaign) return;
    void run('advance', async () => {
      const preserveSquadTab = activeTab === 'squad';
      await advanceGameTime(campaign.campaign.id, days);
      await refreshSelected(campaign.campaign.id, preserveSquadTab ? 'squad' : undefined);
      if (preserveSquadTab) setSquad(await getSquad(campaign.campaign.id));
      await refreshCampaigns();
    });
  };

  const chooseEvent = (event: GameEvent, choiceId: string) => {
    if (!campaign) return;
    void run('event-' + event.id, async () => {
      await resolveGameEvent(campaign.campaign.id, event.id, choiceId);
      await refreshSelected(campaign.campaign.id);
      await refreshCampaigns();
    });
  };

  const inherit = (heirId: string) => {
    if (!campaign) return;
    void run('succession', async () => {
      await executeSuccession(campaign.campaign.id, heirId);
      await refreshSelected(campaign.campaign.id);
      await refreshCampaigns();
    });
  };

  const respondToWorld = (event: WorldEvent, response: 'help' | 'report' | 'ignore') => {
    if (!campaign) return;
    void run('world-' + event.id, async () => {
      await respondToWorldEvent(campaign.campaign.id, event.id, response);
      await refreshSelected(campaign.campaign.id);
      setActiveTab('events');
    });
  };

  const formatMoney = useMemo(() => new Intl.NumberFormat(i18n.language, {
    style: 'currency', currency: 'EUR', maximumFractionDigits: 0,
  }), [i18n.language]);

  const statusLabel = (status: string) => {
    if (status === 'active') return t('dynasty.active');
    if (status === 'succession_pending') return t('dynasty.succession_pending');
    if (status === 'ended_no_heir') return t('dynasty.no_heirs');
    return status;
  };
  const currentPlayer = campaign?.characters.find((person) => person.id === campaign.player_character_id) ?? campaign?.founder;

  return (
    <main className="min-h-screen bg-brand-bg px-4 pb-12 pt-5 text-white sm:px-6">
      <div className="mx-auto max-w-5xl">
        <header className="mb-7 flex items-center justify-between gap-3">
          <button type="button" onClick={() => navigate('/')} className="inline-flex items-center gap-2 text-sm text-brand-muted hover:text-white">
            <IconArrowLeft size={18} /> {t('dynasty.back')}
          </button>
        </header>

        {error && <div role="alert" className="mb-5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</div>}

        <div className="mb-6 flex flex-wrap items-center justify-end gap-3">
          <button type="button" className={quietButtonClass} onClick={() => setShowCreate((value) => !value)}>
            <IconPlus size={16} /> {t('dynasty.new_campaign')}
          </button>
        </div>

        {showCreate && (
          <section className="mb-7 rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
            <div className="mb-4 grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-brand-muted">{t('dynasty.campaign_name')}
                <input className={inputClass} value={campaignName} onChange={(e) => setCampaignName(e.target.value)} maxLength={64} />
              </label>
              <label className="text-xs text-brand-muted">{t('dynasty.founder_name')}
                <input className={inputClass} value={founderName} onChange={(e) => setFounderName(e.target.value)} maxLength={80} />
              </label>
              <label className="text-xs text-brand-muted">{t('dynasty.dynasty_name')}
                <input className={inputClass} value={dynastyName} onChange={(e) => setDynastyName(e.target.value)} maxLength={64} />
              </label>
              <label className="text-xs text-brand-muted">{t('dynasty.club_name')}
                <input className={inputClass} value={clubName} onChange={(e) => setClubName(e.target.value)} maxLength={64} />
              </label>
              <label className="text-xs text-brand-muted">{t('dynasty.origin')}
                <select className={inputClass} value={origin} onChange={(e) => setOrigin(e.target.value)}>
                  <option value="football_family">{t('dynasty.origin_football_family')}</option>
                  <option value="entrepreneur">{t('dynasty.origin_entrepreneur')}</option>
                  <option value="former_player">{t('dynasty.origin_former_player')}</option>
                  <option value="agent">{t('dynasty.origin_agent')}</option>
                  <option value="executive">{t('dynasty.origin_executive')}</option>
                  <option value="newcomer">{t('dynasty.origin_newcomer')}</option>
                </select>
              </label>
              <label className="text-xs text-brand-muted">{t('dynasty.campaign_mode')}
                <select className={inputClass} value={mode} onChange={(e) => setMode(e.target.value as 'sandbox' | 'scenario')}>
                  <option value="sandbox">{t('dynasty.sandbox')}</option>
                  <option value="scenario">{t('dynasty.scenario')}</option>
                </select>
              </label>
            </div>
            <button type="button" className={buttonClass} onClick={submitCampaign} disabled={busy !== '' || !campaignName.trim() || !founderName.trim() || !dynastyName.trim() || !clubName.trim()}>
              {busy === 'create' ? t('dynasty.loading') : t('dynasty.create')}
            </button>
          </section>
        )}

        {campaigns.length > 0 && (
          <div className="mb-6 flex gap-2 overflow-x-auto pb-2">
            {campaigns.map((item) => (
              <button key={item.id} type="button" onClick={() => setSelectedId(item.id)}
                className={`shrink-0 rounded-xl border px-3 py-2 text-left text-sm transition ${selectedId === item.id ? 'border-brand-accent bg-brand-accent/10 text-white' : 'border-brand-border bg-brand-surface text-brand-muted'}`}>
                <span className="block font-medium">{item.name}</span>
                <span className="text-xs">{item.current_year} · {statusLabel(item.status)}</span>
              </button>
            ))}
          </div>
        )}

        {!campaign && !showCreate && campaigns.length === 0 && busy !== 'loading' && (
          <section className="rounded-2xl border border-dashed border-brand-border bg-brand-surface/50 p-8 text-center">
            <IconCrown size={34} className="mx-auto mb-3 text-brand-accent" />
            <h2 className="text-lg font-semibold">{t('dynasty.no_campaigns')}</h2>
            <button type="button" className={`${buttonClass} mt-4`} onClick={() => setShowCreate(true)}>{t('dynasty.create')}</button>
          </section>
        )}

        {busy === 'loading' && <p className="py-8 text-center text-sm text-brand-muted">{t('dynasty.loading')}</p>}

        {campaign && currentPlayer && (
          <>
            <section className="mb-6 rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
              <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-semibold">{campaign.dynasty.name}</h2>
                  <p className="mt-1 text-sm text-brand-muted">{campaign.campaign.name} · {new Date(campaign.campaign.game_date + 'T00:00:00Z').toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</p>
                </div>
                <span className="rounded-full border border-brand-accent/30 bg-brand-accent/10 px-3 py-1 text-xs text-brand-accent">{statusLabel(campaign.campaign.status)}</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl bg-brand-bg p-4">
                  <div className="mb-2 flex items-center gap-2 text-xs text-brand-muted"><IconUsers size={15} /> {t('dynasty.family')}</div>
                  <div className="font-semibold">{campaign.dynasty.name}</div>
                  <div className="mt-1 text-xs text-brand-muted">{currentPlayer.full_name} · {t('dynasty.age')}: {currentPlayer.age}</div>
                </div>
                <div className="rounded-xl bg-brand-bg p-4">
                  <div className="mb-2 flex items-center gap-2 text-xs text-brand-muted"><IconBuildingStadium size={15} /> {t('dynasty.club')}</div>
                  <div className="font-semibold">{campaign.clubs[0]?.name ?? '—'}</div>
                  <div className="mt-1 text-xs text-brand-muted">{campaign.clubs[0]?.city ?? ''}</div>
                </div>
                <div className="rounded-xl bg-brand-bg p-4">
                  <div className="mb-2 flex items-center gap-2 text-xs text-brand-muted"><IconCoins size={15} /> {t('dynasty.cash')}</div>
                  <div className="font-semibold">{formatMoney.format(campaign.cash_accounts.reduce((sum, account) => sum + account.balance_minor, 0) / 100)}</div>
                  <div className="mt-1 text-xs text-brand-muted">{campaign.cash_accounts.length} {t('dynasty.accounts')}</div>
                </div>
              </div>
            </section>


            <nav aria-label={i18n.language.startsWith('ru') ? 'Разделы игры' : 'Game sections'} className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-5">
              {([
                ['club', i18n.language.startsWith('ru') ? 'Клуб' : 'Club'],
                ['matches', i18n.language.startsWith('ru') ? 'Матчи' : 'Matches'],
                ['events', i18n.language.startsWith('ru') ? 'События' : 'Events'],
                ['dynasty', i18n.language.startsWith('ru') ? 'Династия' : 'Dynasty'],
                ['squad', i18n.language.startsWith('ru') ? 'Состав' : 'Squad'],
              ] as const).map(([tab, label]) => (
                <button key={tab} type="button" onClick={() => setActiveTab(tab)}
                  aria-current={activeTab === tab ? 'page' : undefined}
                  className={`rounded-xl border px-3 py-3 text-sm font-semibold transition ${activeTab === tab ? 'border-brand-accent bg-brand-accent/10 text-white' : 'border-brand-border bg-brand-surface text-brand-muted'}`}>
                  {label}
                  {tab === 'events' && events.some((event) => event.status === 'pending') && (
                    <span className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-brand-accent px-1.5 py-0.5 text-[10px] text-white">
                      {events.filter((event) => event.status === 'pending').length + worldEvents.filter((event) => event.state === 'known' && event.event_type === 'theft_near_club').length}
                    </span>
                  )}
                </button>
              ))}
            </nav>

            {activeTab === 'matches' && season && (
              <section className="space-y-5">
                <div className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
                  <div className="mb-4 flex items-center justify-between gap-3">
                    <span className="text-sm font-semibold">{i18n.language.startsWith('ru') ? 'Турнирная таблица' : 'League table'}</span>
                    <span className="text-xs text-brand-muted">{season.season_year}</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[420px] text-left text-sm">
                      <thead className="text-xs text-brand-muted">
                        <tr><th className="pb-3 pr-2">#</th><th className="pb-3">{i18n.language.startsWith('ru') ? 'Клуб' : 'Club'}</th><th className="pb-3 text-center">И</th><th className="pb-3 text-center">В</th><th className="pb-3 text-center">Н</th><th className="pb-3 text-center">П</th><th className="pb-3 text-center">М</th><th className="pb-3 text-right">О</th></tr>
                      </thead>
                      <tbody>
                        {season.standings.map((row, index) => (
                          <tr key={row.team} className="border-t border-brand-border/70">
                            <td className="py-3 pr-2 text-brand-muted">{index + 1}</td>
                            <td className="py-3 font-medium">{row.team}</td>
                            <td className="py-3 text-center tabular-nums">{row.played}</td>
                            <td className="py-3 text-center tabular-nums">{row.wins}</td>
                            <td className="py-3 text-center tabular-nums">{row.draws}</td>
                            <td className="py-3 text-center tabular-nums">{row.losses}</td>
                            <td className="py-3 text-center tabular-nums">{row.goals_for}:{row.goals_against}</td>
                            <td className="py-3 text-right font-semibold tabular-nums">{row.points}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
                <div className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
                  <div className="mb-4 text-sm font-semibold">{i18n.language.startsWith('ru') ? 'Календарь матчей' : 'Fixture calendar'}</div>
                  <p className="mb-3 text-xs leading-5 text-brand-muted">
                    {season.fixtures.some((fixture) => fixture.status === 'played')
                      ? (i18n.language.startsWith('ru') ? 'Выберите завершённый матч, чтобы открыть его карту перемещений, передач, отборов и тепловые карты игроков.' : 'Select a completed fixture to open its movement, pass and tackle map and player heatmaps.')
                      : (i18n.language.startsWith('ru') ? 'Сыгранных матчей пока нет. Аналитика и тепловые карты появятся после наступления даты первого матча и симуляции состава.' : 'No matches have been played yet. Match analysis and heatmaps will appear after the first fixture date is reached and the lineups are simulated.')}
                  </p>
                  <div className="space-y-2">
                    {season.fixtures.map((fixture) => (
                      <button key={fixture.id} type="button" disabled={fixture.status !== 'played'}
                        onClick={() => setSelectedFixtureId(fixture.id)}
                        aria-pressed={selectedFixtureId === fixture.id}
                        className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-3 text-left transition ${fixture.status === 'played' ? (selectedFixtureId === fixture.id ? 'border-brand-accent bg-brand-accent/10' : 'border-brand-border bg-brand-bg hover:border-brand-accent/60') : 'cursor-default border-transparent bg-brand-bg/70 opacity-75'}`}>
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] text-brand-muted">{i18n.language.startsWith('ru') ? 'Тур' : 'Matchday'} {fixture.matchday} · {new Date(fixture.match_date + 'T00:00:00Z').toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', timeZone: 'UTC' })}</div>
                          <div className="mt-1 text-sm font-medium">{fixture.home_team} <span className="mx-1 text-brand-muted">{fixture.status === 'played' ? `${fixture.home_goals} : ${fixture.away_goals}` : '—'}</span> {fixture.away_team}</div>
                        </div>
                        <span className={`rounded-full px-2 py-1 text-[10px] ${fixture.status === 'played' ? 'bg-emerald-500/10 text-emerald-300' : 'bg-white/5 text-brand-muted'}`}>
                          {fixture.status === 'played'
                            ? (i18n.language.startsWith('ru') ? 'Открыть разбор' : 'Open analysis')
                            : (i18n.language.startsWith('ru') ? 'Ожидается' : 'Upcoming')}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                {selectedFixture && (
                  <MatchAnalysisPanel campaignId={campaign.campaign.id} fixture={selectedFixture} language={i18n.language} />
                )}
              </section>
            )}


            {activeTab === 'events' && (
              <section className="mb-6 rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold">{i18n.language.startsWith('ru') ? 'События мира' : 'World events'}</span>
                  <span className="text-xs text-brand-muted">{worldEvents.length}</span>
                </div>
                {worldEventsLoadFailed ? (
                  <div className="rounded-xl bg-brand-bg p-4 text-sm">
                    <p className="mb-2 text-brand-muted">{i18n.language.startsWith('ru') ? 'Не удалось загрузить события мира.' : 'World events could not be loaded.'}</p>
                    <button type="button" className={quietButtonClass} disabled={busy !== ''} onClick={() => void run('refresh-world', () => refreshSelected(campaign.campaign.id))}>
                      {i18n.language.startsWith('ru') ? 'Повторить' : 'Retry'}
                    </button>
                  </div>
                ) : worldEvents.length === 0 ? (
                  <p className="rounded-xl bg-brand-bg p-4 text-sm text-brand-muted">
                    {i18n.language.startsWith('ru') ? 'Пока нет событий.' : 'No world events yet.'}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {worldEvents.map((event) => {
                      const isIncident = event.event_type === 'theft_near_club';
                      const isPending = event.state === 'known' && isIncident;
                      const title = event.event_type === 'theft_near_club'
                        ? (i18n.language.startsWith('ru') ? 'Инцидент рядом с клубом' : 'Incident near the club')
                        : event.event_type === 'news_follow_up'
                          ? (i18n.language.startsWith('ru') ? 'Новость о вашем поступке' : 'News about your actions')
                          : event.event_type === 'witness_report'
                            ? (i18n.language.startsWith('ru') ? 'Свидетель дал показания' : 'A witness has spoken')
                            : event.event_type === 'investigation_update'
                              ? (i18n.language.startsWith('ru') ? 'Обновление расследования' : 'Investigation update')
                              : event.event_type;
                      const description = event.event_type === 'news_follow_up'
                        ? (i18n.language.startsWith('ru')
                          ? 'Местное издание опубликовало материал о вашем поступке. История стала известна благодаря очевидцам.'
                          : 'A local outlet published a story about your actions after witnesses shared what they saw.')
                        : event.event_type === 'witness_report'
                          ? (i18n.language.startsWith('ru')
                            ? 'Очевидец передал властям сведения о происшествии и его последствиях.'
                            : 'A witness gave authorities an account of the incident and its aftermath.')
                          : event.event_type === 'investigation_update'
                            ? (i18n.language.startsWith('ru')
                              ? 'Полиция получила сообщение и начала проверку обстоятельств происшествия.'
                              : 'Police received the report and began investigating the incident.')
                            : '';
                      return (
                        <article key={event.id} className="rounded-xl border border-brand-border bg-brand-bg p-4">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <h4 className="font-semibold">{title}</h4>
                            <span className="text-[11px] text-brand-muted">{i18n.language.startsWith('ru') ? 'День' : 'Day'} {event.game_day}</span>
                          </div>
                          {isIncident && (
                            <p className="text-sm leading-6 text-brand-muted">
                              {i18n.language.startsWith('ru')
                                ? 'В районе клуба произошло ограбление. Несколько человек стали свидетелями и сообщили о случившемся.'
                                : 'A theft took place near the club. Several people witnessed the incident and shared what happened.'}
                            </p>
                          )}
                          {!isIncident && description && (
                            <p className="text-sm leading-6 text-brand-muted">{description}</p>
                          )}
                          {!isPending && (
                            <p className="mt-2 text-xs text-brand-muted">
                              {event.state === 'resolved'
                                ? (i18n.language.startsWith('ru') ? 'Завершено' : 'Resolved')
                                : event.state}
                              {event.parent_event_id ? ' · ' + (i18n.language.startsWith('ru') ? 'Связано с предыдущим событием' : 'Linked to an earlier event') : ''}
                            </p>
                          )}
                          {isPending && (
                            <div className="mt-4 flex flex-wrap gap-2">
                              <button type="button" className={quietButtonClass} disabled={busy !== ''} onClick={() => respondToWorld(event, 'help')}>
                                {i18n.language.startsWith('ru') ? 'Помочь пострадавшему' : 'Help the victim'}
                              </button>
                              <button type="button" className={quietButtonClass} disabled={busy !== ''} onClick={() => respondToWorld(event, 'report')}>
                                {i18n.language.startsWith('ru') ? 'Сообщить властям' : 'Report to authorities'}
                              </button>
                              <button type="button" className={quietButtonClass} disabled={busy !== ''} onClick={() => respondToWorld(event, 'ignore')}>
                                {i18n.language.startsWith('ru') ? 'Не вмешиваться' : 'Ignore'}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
            {activeTab === 'events' && (
            <section className="mb-6 rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm font-semibold">{i18n.language.startsWith('ru') ? 'Входящие события' : 'Event inbox'}</span>
                <span className="rounded-full bg-brand-bg px-3 py-1 text-xs text-brand-muted">
                  {events.filter((event) => event.status === 'pending').length} {i18n.language.startsWith('ru') ? 'ожидают решения' : 'awaiting decision'}
                </span>
              </div>
              {eventsLoadFailed ? (
                <div className="rounded-xl bg-brand-bg p-4">
                  <p className="mb-2 text-sm text-brand-muted">{i18n.language.startsWith('ru') ? 'Не удалось загрузить события.' : 'Events could not be loaded.'}</p>
                  <button type="button" className={quietButtonClass} disabled={busy !== ''} onClick={() => void run('refresh', () => refreshSelected(campaign.campaign.id))}>
                    {i18n.language.startsWith('ru') ? 'Повторить' : 'Retry'}
                  </button>
                </div>
              ) : events.length === 0 ? (
                <p className="rounded-xl bg-brand-bg p-4 text-sm text-brand-muted">
                  {i18n.language.startsWith('ru') ? 'Пока нет новых событий. Продвиньте календарь на неделю.' : 'No new events yet. Advance the calendar by one week.'}
                </p>
              ) : (
                <div className="space-y-3">
                  {events.map((event) => (
                    <article key={event.id} className="rounded-xl border border-brand-border bg-brand-bg p-4">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-brand-accent">{new Date(event.game_date + 'T00:00:00Z').toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</span>
                        <span className={`rounded-full px-2 py-1 text-[11px] ${event.status === 'pending' ? 'bg-brand-accent/10 text-brand-accent' : 'bg-white/5 text-brand-muted'}`}>
                          {event.status === 'pending' ? (i18n.language.startsWith('ru') ? 'Требуется решение' : 'Decision required') : event.status === 'expired' ? (i18n.language.startsWith('ru') ? 'Срок истёк' : 'Expired') : (i18n.language.startsWith('ru') ? 'Решено' : 'Resolved')}
                        </span>
                      </div>
                      <h4 className="font-semibold">{i18n.language.startsWith('ru') && event.event_type === 'club_weekly_review' ? 'Совет директоров' : event.title}</h4>
                      <p className="mt-1 text-sm leading-6 text-brand-muted">{i18n.language.startsWith('ru') && event.event_type === 'club_weekly_review' ? 'Совет клуба подвёл итоги недели. Выберите главный приоритет развития.' : event.body}</p>
                      {event.status === 'pending' && <p className="mt-2 text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'Решить до: ' : 'Deadline: '}{new Date(event.expires_on + 'T00:00:00Z').toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</p>}
                      {event.status === 'pending' && (
                        <div className="mt-4 flex flex-wrap gap-2">
                          {event.choices.map((choice) => (
                            <button key={choice.id} type="button" className={quietButtonClass}
                              disabled={busy !== ''} onClick={() => chooseEvent(event, choice.id)}>
                              {i18n.language.startsWith('ru') && event.event_type === 'club_weekly_review'
                                ? (choice.id === 'reputation' ? 'Укрепить репутацию клуба' : 'Укрепить влияние династии')
                                : choice.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
            )}

            {activeTab === 'squad' && (
              <section className="mb-6 rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
                <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'Состав команды' : 'Team squad'}</div>
                    <h3 className="mt-1 text-lg font-semibold">{squad?.team_name ?? campaign.clubs[0]?.name ?? '—'}</h3>
                  </div>
                  {squad && (
                    <div className="rounded-xl bg-brand-bg px-3 py-2 text-xs text-brand-muted">
                      {i18n.language.startsWith('ru') ? 'Схема' : 'Formation'}: {squad.formation} · {squad.players.length} {i18n.language.startsWith('ru') ? 'игроков' : 'players'}
                    </div>
                  )}
                </div>
                {squadLoadFailed ? (
                  <div className="rounded-xl bg-brand-bg p-4 text-sm">
                    <p className="mb-2 text-brand-muted">{i18n.language.startsWith('ru') ? 'Не удалось загрузить состав.' : 'Squad could not be loaded.'}</p>
                    <button type="button" className={quietButtonClass} disabled={busy !== '' || squadLoading} onClick={() => setSquadRetry((value) => value + 1)}>
                      {i18n.language.startsWith('ru') ? 'Повторить' : 'Retry'}
                    </button>
                  </div>
                ) : squadLoading && !squad ? (
                  <p className="rounded-xl bg-brand-bg p-4 text-sm text-brand-muted">{i18n.language.startsWith('ru') ? 'Загрузка состава…' : 'Loading squad…'}</p>
                ) : squad && squad.players.length === 0 ? (
                  <p className="rounded-xl bg-brand-bg p-4 text-sm text-brand-muted">{i18n.language.startsWith('ru') ? 'В составе пока нет игроков.' : 'No players in this squad yet.'}</p>
                ) : squad && (
                  <>
                    <div className="mb-4 rounded-xl border border-brand-border bg-brand-bg p-4">
                      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="text-sm font-semibold">{i18n.language.startsWith('ru') ? 'Тренировки и восстановление' : 'Training & recovery'}</div>
                          <p className="mt-1 text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'План применяется каждый игровой день при продвижении календаря. Рост ограничен потенциалом; вратарская подготовка назначается только вратарям.' : 'The plan runs each in-game day when the calendar advances. Growth is capped by potential; goalkeeping focus is assigned only to goalkeepers.'}</p>
                        </div>
                        <span className="text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'Дата кампании' : 'Campaign date'}: {campaign.campaign.game_date}</span>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-4">
                        <label className="text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'Кому' : 'Target'}
                          <select className={inputClass + ' mt-1'} value={trainingTarget} onChange={(event) => { const target = event.target.value; setTrainingTarget(target); if (trainingFocus === 'goalkeeping' && !canAssignGoalkeepingTraining(target, squad.players)) setTrainingFocus('balanced'); }}>
                            <option value="team">{i18n.language.startsWith('ru') ? 'Вся команда' : 'Whole team'}</option>
                            {squad.players.map((player) => <option key={player.id} value={player.id}>{player.full_name}</option>)}
                          </select>
                        </label>
                        <label className="text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'Направление' : 'Focus'}
                          <select className={inputClass + ' mt-1'} value={trainingFocus} onChange={(event) => setTrainingFocus(event.target.value as typeof trainingFocus)}>
                            <option value="balanced">{i18n.language.startsWith('ru') ? 'Сбалансированная' : 'Balanced'}</option>
                            <option value="finishing">{i18n.language.startsWith('ru') ? 'Завершение атак' : 'Finishing'}</option>
                            <option value="passing">{i18n.language.startsWith('ru') ? 'Пасы' : 'Passing'}</option>
                            <option value="defending">{i18n.language.startsWith('ru') ? 'Защита' : 'Defending'}</option>
                            <option value="physical">{i18n.language.startsWith('ru') ? 'Физическая подготовка' : 'Physical'}</option>
                            <option value="goalkeeping" disabled={!goalkeepingTrainingAllowed}>{i18n.language.startsWith('ru') ? 'Вратарская' : 'Goalkeeping'}</option>
                            <option value="recovery">{i18n.language.startsWith('ru') ? 'Восстановление' : 'Recovery'}</option>
                          </select>
                        </label>
                        <label className="text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'Интенсивность' : 'Intensity'}
                          <div className="mt-2 flex items-center gap-2">
                            <input aria-label="Training intensity" type="range" min="20" max="100" step="10" value={trainingIntensity} disabled={trainingFocus === 'recovery'} onChange={(event) => setTrainingIntensity(Number(event.target.value))} className="w-full accent-brand-accent" />
                            <span className="w-8 text-right tabular-nums">{trainingFocus === 'recovery' ? '—' : trainingIntensity}</span>
                          </div>
                        </label>
                        <div className="flex flex-col justify-end gap-2">
                          <button type="button" className={buttonClass + ' w-full'} disabled={busy !== '' || !squad.players.length || (trainingFocus === 'goalkeeping' && trainingTarget !== 'team' && squad.players.find((player) => player.id === trainingTarget)?.position !== 'goalkeeper')} onClick={persistTraining}>
                            {busy === 'save-training' ? '…' : (i18n.language.startsWith('ru') ? 'Назначить план' : 'Assign plan')}
                          </button>
                          <button type="button" className={quietButtonClass + ' w-full'} disabled={busy !== ''} onClick={() => advance(1)}>
                            {busy === 'advance' ? '…' : (i18n.language.startsWith('ru') ? 'Прожить 1 день' : 'Advance 1 day')}
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="mb-4 rounded-xl border border-brand-border bg-brand-bg p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div><div className="text-sm font-semibold">{i18n.language.startsWith('ru') ? 'Заявка на следующий матч' : 'Next match lineup'}</div><p className="mt-1 text-xs text-brand-muted">{nextFixture ? `${nextFixture.home_team} — ${nextFixture.away_team} · ${nextFixture.match_date}` : (i18n.language.startsWith('ru') ? 'Нет предстоящего матча' : 'No upcoming fixture')}</p></div>
                        <select aria-label="Formation" className={inputClass + ' w-auto'} value={lineupFormation} onChange={(event) => { setLineupFormation(event.target.value); setLineupSaved(false); }}>{['4-3-3','4-4-2','3-5-2','4-2-3-1','3-4-3'].map((value) => <option key={value} value={value}>{value}</option>)}</select>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-brand-muted"><span>{i18n.language.startsWith('ru') ? 'Старт' : 'Starters'}: {starterIds.length}/11</span><span>{i18n.language.startsWith('ru') ? 'Запас' : 'Bench'}: {substituteIds.length}/7</span><button type="button" className={buttonClass} disabled={!nextFixture || busy !== '' || starterIds.length !== 11} onClick={persistLineup}>{busy === 'save-lineup' ? '…' : (i18n.language.startsWith('ru') ? 'Сохранить состав' : 'Save lineup')}</button>{lineupSaved && <span className="text-emerald-300">{i18n.language.startsWith('ru') ? 'Сохранено' : 'Saved'}</span>}</div>
                      <p className="mt-2 text-[11px] text-brand-muted">{i18n.language.startsWith('ru') ? 'Переключайте игроков между стартом и скамейкой. Сервер проверит позиции и доступность.' : 'Switch players between the starting XI and bench. The server validates positions and availability.'}</p>
                    </div>
                    <div className="grid gap-3 md:grid-cols-2">
                    {squad.players.map((player) => {
                      const position = player.position === 'goalkeeper'
                        ? (i18n.language.startsWith('ru') ? 'Вратарь' : 'Goalkeeper')
                        : player.position === 'defender'
                          ? (i18n.language.startsWith('ru') ? 'Защитник' : 'Defender')
                          : player.position === 'midfielder'
                            ? (i18n.language.startsWith('ru') ? 'Полузащитник' : 'Midfielder')
                            : (i18n.language.startsWith('ru') ? 'Нападающий' : 'Forward');
                      const availabilityDate = nextFixture?.match_date ?? campaign.campaign.game_date;
                      const injured = player.injured_until && player.injured_until >= availabilityDate;
                      const suspended = player.suspended_until && player.suspended_until >= availabilityDate;
                      const attributes = [
                        ['PAC', player.pace], ['SHO', player.shooting], ['PAS', player.passing],
                        ['DEF', player.defending], ['PHY', player.physical], ['STA', player.stamina],
                        ['GK', player.goalkeeping], ['FAT', player.fatigue], ['MOR', player.morale],
                      ];
                      return (
                        <article key={player.id} className="rounded-xl border border-brand-border bg-brand-bg p-4">
                          <div className="mb-3 flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h4 className="truncate font-semibold">{player.full_name}</h4>
                              <p className="mt-1 text-xs text-brand-muted">{position} · {i18n.language.startsWith('ru') ? 'Возраст' : 'Age'} {player.age} · {i18n.language.startsWith('ru') ? 'Потенциал' : 'Potential'} {player.potential}</p>
                            </div>
                            <span className="shrink-0 rounded-lg bg-brand-surface px-2.5 py-1 text-xs font-semibold">#{player.shirt_number}</span>
                          </div>
                          <div className="mb-3 flex items-center justify-between gap-2"><span className="text-xs text-brand-muted">{starterIds.includes(player.id) ? (i18n.language.startsWith('ru') ? 'Старт' : 'Starter') : substituteIds.includes(player.id) ? (i18n.language.startsWith('ru') ? 'Запасной' : 'Substitute') : (i18n.language.startsWith('ru') ? 'Не выбран' : 'Not selected')}</span><button type="button" className={quietButtonClass + ' px-2 py-1 text-xs'} disabled={busy !== '' || Boolean(injured || suspended) || !canToggleLineupPlayer({ starterIds, substituteIds }, player.id)} onClick={() => toggleLineupRole(player.id)}>{injured || suspended ? (i18n.language.startsWith('ru') ? 'Недоступен' : 'Unavailable') : starterIds.includes(player.id) ? (substituteIds.length >= 7 ? (i18n.language.startsWith('ru') ? 'Убрать' : 'Remove') : (i18n.language.startsWith('ru') ? 'На скамейку' : 'Move to bench')) : substituteIds.includes(player.id) ? (starterIds.length >= 11 ? (i18n.language.startsWith('ru') ? 'Убрать' : 'Remove') : (i18n.language.startsWith('ru') ? 'В старт' : 'Move to XI')) : starterIds.length < 11 ? (i18n.language.startsWith('ru') ? 'В старт' : 'Add to XI') : (i18n.language.startsWith('ru') ? 'В запас' : 'Add to bench')}</button></div>
                          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                            {attributes.map(([label, value]) => (
                              <div key={label} className="rounded-lg border border-brand-border/60 px-2 py-1.5 text-center">
                                <div className="text-[10px] text-brand-muted">{label}</div>
                                <div className="text-sm font-semibold tabular-nums">{value}</div>
                              </div>
                            ))}
                          </div>
                          <div className="mt-3 flex flex-wrap gap-2 text-xs">
                            {player.training_focus && <span className="rounded-full bg-sky-500/10 px-2 py-1 text-sky-300">{i18n.language.startsWith('ru') ? 'План' : 'Training'}: {player.training_focus === 'recovery' ? (i18n.language.startsWith('ru') ? 'Восстановление' : 'Recovery') : player.training_focus === 'balanced' ? (i18n.language.startsWith('ru') ? 'Баланс' : 'Balanced') : player.training_focus === 'finishing' ? (i18n.language.startsWith('ru') ? 'Завершение' : 'Finishing') : player.training_focus === 'passing' ? (i18n.language.startsWith('ru') ? 'Пасы' : 'Passing') : player.training_focus === 'defending' ? (i18n.language.startsWith('ru') ? 'Защита' : 'Defending') : player.training_focus === 'physical' ? (i18n.language.startsWith('ru') ? 'Физика' : 'Physical') : (i18n.language.startsWith('ru') ? 'Вратарская' : 'Goalkeeping')} {player.training_intensity ? `· ${player.training_intensity}` : ''}</span>}
                            {injured && <span className="rounded-full bg-rose-500/10 px-2 py-1 text-rose-300">{i18n.language.startsWith('ru') ? 'Травма до' : 'Injured until'} {player.injured_until}</span>}
                            {suspended && <span className="rounded-full bg-amber-500/10 px-2 py-1 text-amber-300">{i18n.language.startsWith('ru') ? 'Дисквалификация до' : 'Suspended until'} {player.suspended_until}</span>}
                            {!injured && !suspended && <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-emerald-300">{i18n.language.startsWith('ru') ? 'Доступен' : 'Available'}</span>}
                          </div>
                          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-brand-muted">
                            <span>{i18n.language.startsWith('ru') ? 'Зарплата' : 'Wage'}: {formatMoney.format(player.wage_minor / 100)}</span>
                            <span>{i18n.language.startsWith('ru') ? 'Стоимость' : 'Value'}: {formatMoney.format(player.market_value_minor / 100)}</span>
                            {player.contract_until && <span>{i18n.language.startsWith('ru') ? 'Контракт до' : 'Contract until'}: {player.contract_until}</span>}
                          </div>
                        </article>
                      );
                    })}
                    </div>
                  </>
                )}
              </section>
            )}

            {activeTab === 'club' && (
              <section className="mb-6 rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs text-brand-muted">{i18n.language.startsWith('ru') ? 'Репутация клуба' : 'Club reputation'}</div>
                    <div className="mt-1 text-3xl font-semibold tabular-nums">{campaign.clubs[0]?.reputation ?? 0}<span className="ml-1 text-sm text-brand-muted">/100</span></div>
                  </div>
                  <div className="h-2 w-1/2 overflow-hidden rounded-full bg-brand-bg">
                    <div className="h-full rounded-full bg-brand-accent" style={{ width: `${Math.max(0, Math.min(100, campaign.clubs[0]?.reputation ?? 0))}%` }} />
                  </div>
                </div>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm text-brand-muted">{i18n.language.startsWith('ru') ? 'Игровой календарь' : 'Game calendar'} · {campaign.campaign.game_date}</span>
                  <div className="flex flex-wrap gap-2">
                    {[1, 7, 30].map((days) => (
                      <button key={days} type="button" className={quietButtonClass} disabled={busy !== ''} onClick={() => advance(days)}>
                        <IconHourglass size={16} />
                        {busy === 'advance' ? t('dynasty.loading') : (i18n.language.startsWith('ru') ? '+' + days + ' дн.' : '+' + days + ' days')}
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {activeTab === 'dynasty' && (
            <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
              <section className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
                <h3 className="mb-4 text-lg font-semibold">{t('dynasty.family')}</h3>
                <div className="space-y-3">
                  {campaign.characters.map((character) => (
                    <div key={character.id} className="flex items-center justify-between gap-3 rounded-xl bg-brand-bg px-3 py-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{character.full_name}</div>
                        <div className="mt-1 text-xs text-brand-muted">{t('dynasty.age')}: {character.age} · {character.life_status === 'alive' ? t('dynasty.alive') : t('dynasty.deceased')}</div>
                      </div>
                      {character.is_heir && <span className="rounded-full bg-brand-accent/10 px-2 py-1 text-xs text-brand-accent">{t('dynasty.heir')}</span>}
                    </div>
                  ))}
                </div>

                {campaign.campaign.status === 'active' && (
                  <div className="mt-5 border-t border-brand-border pt-5">
                    <h4 className="mb-3 font-semibold">{t('dynasty.add_heir')}</h4>
                    <div className="grid gap-3 sm:grid-cols-[1fr_110px_auto]">
                      <input className={inputClass} placeholder={t('dynasty.heir_name')} value={heirName} onChange={(e) => setHeirName(e.target.value)} />
                      <input className={inputClass} type="number" min={0} max={70} value={heirAge} onChange={(e) => setHeirAge(Number(e.target.value))} aria-label={t('dynasty.heir_age')} />
                      <button type="button" className={buttonClass} disabled={busy !== '' || !heirName.trim()} onClick={submitHeir}>{busy === 'heir' ? t('dynasty.loading') : t('dynasty.save_heir')}</button>
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      {[1, 7, 30].map((days) => (
                        <button key={days} type="button" className={quietButtonClass}
                          disabled={busy !== ''} onClick={() => advance(days)}>
                          <IconHourglass size={16} />
                          {busy === 'advance' ? t('dynasty.loading') : (i18n.language.startsWith('ru') ? 'Прожить ' + days + (days === 1 ? ' день' : days < 5 ? ' дня' : ' дней') : 'Advance ' + days + (days === 1 ? ' day' : ' days'))}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {campaign.campaign.status === 'succession_pending' && (
                  <div className="mt-5 border-t border-brand-border pt-5">
                    <h4 className="mb-3 font-semibold">{t('dynasty.succession_title')}</h4>
                    {candidates.length === 0
                      ? <p className="text-sm text-brand-muted">{t('dynasty.no_heirs')}</p>
                      : candidates.map((heir) => (
                        <div key={heir.id} className="mb-2 flex items-center justify-between gap-3 rounded-xl bg-brand-bg p-3">
                          <div><div className="font-medium">{heir.full_name}</div><div className="text-xs text-brand-muted">{t('dynasty.age')}: {heir.age}</div></div>
                          <button type="button" className={buttonClass} disabled={busy !== ''} onClick={() => inherit(heir.id)}>{busy === 'succession' ? t('dynasty.loading') : t('dynasty.complete_succession')}</button>
                        </div>
                      ))}
                  </div>
                )}
              </section>

              <section className="rounded-2xl border border-brand-border bg-brand-surface p-4 sm:p-6">
                <h3 className="mb-4 flex items-center gap-2 text-lg font-semibold"><IconCalendarEvent size={18} /> {t('dynasty.chronicle')}</h3>
                <div className="space-y-3">
                  {campaign.chronicle.map((event) => (
                    <div key={event.id} className="border-l-2 border-brand-accent/50 pl-3">
                      <div className="text-xs text-brand-accent">{event.game_year}</div>
                      <div className="mt-1 text-sm">{event.title}</div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
