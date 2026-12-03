import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/lib/telegram', () => ({
  getRawInitData: () => 'signed-test-init-data',
}));

describe('resolveSelectedCampaignId', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', { location: { origin: 'https://test.local' } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores the previously selected campaign when it still belongs to the available list', async () => {
    const { resolveSelectedCampaignId } = await import('./api');
    expect(resolveSelectedCampaignId([{ id: 'campaign-a' }, { id: 'campaign-b' }], 'campaign-b')).toBe('campaign-b');
  });

  it('falls back to the first accessible campaign when the stored selection is stale', async () => {
    const { resolveSelectedCampaignId } = await import('./api');
    expect(resolveSelectedCampaignId([{ id: 'campaign-a' }, { id: 'campaign-b' }], 'deleted-or-other-user')).toBe('campaign-a');
  });

  it('clears selection when the user has no campaigns', async () => {
    const { resolveSelectedCampaignId } = await import('./api');
    expect(resolveSelectedCampaignId([], 'campaign-a')).toBe('');
  });
});

describe('listGameEvents', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal('window', { location: { origin: 'https://test.local' } });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the event list when the API responds with an array', async () => {
    const events = [{ id: 'event-1', status: 'pending' }];
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => events,
    });

    const { listGameEvents } = await import('./api');

    await expect(listGameEvents('campaign-1')).resolves.toEqual(events);
  });

  it('rejects a non-array payload instead of silently treating it as an empty inbox', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ events: [] }),
    });

    const { listGameEvents } = await import('./api');

    await expect(listGameEvents('campaign-1')).rejects.toThrow('invalid_events_response');
  });
});

describe('listWorldEvents', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal('window', { location: { origin: 'https://test.local' } });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns persisted campaign world events', async () => {
    const events = [{ id: 'world-1', event_type: 'theft_near_club', state: 'known' }];
    fetchMock.mockResolvedValue({ ok: true, json: async () => events });
    const { listWorldEvents } = await import('./api');
    await expect(listWorldEvents('campaign-1')).resolves.toEqual(events);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://test.local/api/v1/campaigns/campaign-1/world/events',
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
  });

  it('rejects malformed world-event payloads', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ events: [] }) });
    const { listWorldEvents } = await import('./api');
    await expect(listWorldEvents('campaign-1')).rejects.toThrow('invalid_world_events_response');
  });
});


describe('getSquad', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal('window', { location: { origin: 'https://test.local' } });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads the owner-scoped campaign squad with the authenticated request helper', async () => {
    const squad = { team_id: 'team-1', team_name: 'Northbridge United', formation: '4-3-3', next_fixture_id: null, starter_ids: [], substitute_ids: [], players: [] };
    fetchMock.mockResolvedValue({ ok: true, json: async () => squad });
    const { getSquad } = await import('./api');
    await expect(getSquad('campaign-1')).resolves.toEqual(squad);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://test.local/api/v1/campaigns/campaign-1/squad',
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
  });

  it('rejects a malformed squad payload instead of treating it as an empty squad', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ team_id: 'team-1', players: {} }) });
    const { getSquad } = await import('./api');
    await expect(getSquad('campaign-1')).rejects.toThrow('invalid_squad_response');
  });

  it('rejects a squad payload without persisted lineup fields', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ team_id: 'team-1', team_name: 'Northbridge United', formation: '4-3-3', players: [] }) });
    const { getSquad } = await import('./api');
    await expect(getSquad('campaign-1')).rejects.toThrow('invalid_squad_response');
  });

  it('rejects missing or out-of-range persisted training state', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ team_id: 'team-1', team_name: 'Northbridge United', formation: '4-3-3', next_fixture_id: null, starter_ids: [], substitute_ids: [], players: [{ training_focus: 'balanced', training_intensity: 140 }] }) });
    const { getSquad } = await import('./api');
    await expect(getSquad('campaign-1')).rejects.toThrow('invalid_squad_response');
  });
});


describe('resolveLineupSelection', () => {
  const positions = [
    ...Array.from({ length: 1 }, () => 'goalkeeper' as const),
    ...Array.from({ length: 4 }, () => 'defender' as const),
    ...Array.from({ length: 3 }, () => 'midfielder' as const),
    ...Array.from({ length: 3 }, () => 'forward' as const),
  ];
  const players = [
    ...positions,
    ...Array.from({ length: 7 }, (_, index) => index % 2 === 0 ? 'defender' as const : 'midfielder' as const),
  ].map((position, index) => ({
    id: `player-${index + 1}`, full_name: `Player ${index + 1}`, position,
    shirt_number: index + 1, age: 24, pace: 70, shooting: 70, passing: 70,
    defending: 70, physical: 70, goalkeeping: 10, stamina: 70, morale: 70,
    fatigue: 0, potential: 80, market_value_minor: 100000, wage_minor: 1000,
    contract_until: null, injured_until: null, suspended_until: null,
    training_focus: null, training_intensity: null,
  }));
  const squad = {
    team_id: 'team-1', team_name: 'Northbridge United', formation: '4-3-3', next_fixture_id: 'fixture-1',
    starter_ids: players.slice(0, 11).map((player) => player.id),
    substitute_ids: players.slice(11).map((player) => player.id), players,
  };

  it('restores a persisted lineup exactly while every selected player remains eligible', async () => {
    const { resolveLineupSelection } = await import('./api');
    expect(resolveLineupSelection(squad, '2026-01-01')).toEqual({
      formation: '4-3-3', starterIds: squad.starter_ids, substituteIds: squad.substitute_ids,
    });
  });

  it('rebuilds a valid XI and bench when a saved starter becomes injured', async () => {
    const { resolveLineupSelection } = await import('./api');
    const injuredSquad = {
      ...squad,
      players: squad.players.map((player, index) => index === 1 ? { ...player, injured_until: '2026-01-05' } : player),
    };
    const selection = resolveLineupSelection(injuredSquad, '2026-01-05');
    expect(selection.starterIds).toHaveLength(11);
    expect(selection.substituteIds).toHaveLength(6);
    expect(new Set([...selection.starterIds, ...selection.substituteIds]).size).toBe(17);
    expect(selection.starterIds).not.toContain('player-2');
  });

  it('rejects duplicate or malformed saved IDs and falls back to eligible players', async () => {
    const { resolveLineupSelection } = await import('./api');
    const malformed = { ...squad, starter_ids: [...squad.starter_ids.slice(0, 10), squad.starter_ids[0]] };
    const selection = resolveLineupSelection(malformed, '2026-01-01');
    expect(selection.starterIds).toHaveLength(11);
    expect(new Set(selection.starterIds).size).toBe(11);
    expect(selection.substituteIds).toHaveLength(7);
  });
});

describe('toggleLineupPlayer', () => {
  const fullLineup = {
    starterIds: Array.from({ length: 11 }, (_, index) => `starter-${index + 1}`),
    substituteIds: Array.from({ length: 7 }, (_, index) => `substitute-${index + 1}`),
  };

  it('opens a slot in a full XI and bench, then lets an unselected squad player fill it', async () => {
    const { toggleLineupPlayer } = await import('./api');
    const opened = toggleLineupPlayer(fullLineup, 'starter-1');

    expect(opened.starterIds).toHaveLength(10);
    expect(opened.substituteIds).toHaveLength(7);
    expect(opened.starterIds).not.toContain('starter-1');
    expect(opened.substituteIds).not.toContain('starter-1');

    const refilled = toggleLineupPlayer(opened, 'reserve-player');
    expect(refilled.starterIds).toHaveLength(11);
    expect(refilled.starterIds).toContain('reserve-player');
    expect(refilled.substituteIds).toHaveLength(7);
    expect(new Set([...refilled.starterIds, ...refilled.substituteIds]).size).toBe(18);
  });

  it('moves a starter to the bench when bench capacity is available', async () => {
    const { toggleLineupPlayer } = await import('./api');
    const lineup = { ...fullLineup, substituteIds: fullLineup.substituteIds.slice(0, 6) };
    const next = toggleLineupPlayer(lineup, 'starter-1');
    expect(next.starterIds).toHaveLength(10);
    expect(next.substituteIds).toHaveLength(7);
    expect(next.substituteIds[next.substituteIds.length - 1]).toBe('starter-1');
  });

  it('promotes a bench player when the XI has an open slot', async () => {
    const { toggleLineupPlayer } = await import('./api');
    const lineup = { ...fullLineup, starterIds: fullLineup.starterIds.slice(0, 10) };
    const next = toggleLineupPlayer(lineup, 'substitute-1');
    expect(next.starterIds).toHaveLength(11);
    expect(next.starterIds[next.starterIds.length - 1]).toBe('substitute-1');
    expect(next.substituteIds).toHaveLength(6);
    expect(next.substituteIds).not.toContain('substitute-1');
  });

  it('keeps selected players removable at capacity but blocks new players when both groups are full', async () => {
    const { canToggleLineupPlayer } = await import('./api');
    expect(canToggleLineupPlayer(fullLineup, 'starter-1')).toBe(true);
    expect(canToggleLineupPlayer(fullLineup, 'substitute-1')).toBe(true);
    expect(canToggleLineupPlayer(fullLineup, 'reserve-player')).toBe(false);
    expect(canToggleLineupPlayer({ ...fullLineup, starterIds: fullLineup.starterIds.slice(0, 10) }, 'reserve-player')).toBe(true);
  });

  it('does not exceed either group limit when an extra player is selected', async () => {
    const { toggleLineupPlayer } = await import('./api');
    const next = toggleLineupPlayer(fullLineup, 'reserve-player');
    expect(next).toEqual(fullLineup);
  });
});

describe('canAssignGoalkeepingTraining', () => {
  const players = [
    { id: 'keeper-1', position: 'goalkeeper' as const },
    { id: 'forward-1', position: 'forward' as const },
  ];

  it('allows team-wide or goalkeeper-specific sessions and rejects outfield/unknown targets', async () => {
    const { canAssignGoalkeepingTraining } = await import('./api');
    expect(canAssignGoalkeepingTraining('team', players)).toBe(true);
    expect(canAssignGoalkeepingTraining('keeper-1', players)).toBe(true);
    expect(canAssignGoalkeepingTraining('forward-1', players)).toBe(false);
    expect(canAssignGoalkeepingTraining('missing-player', players)).toBe(false);
  });
});

describe('saveLineup', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sessionValues: Map<string, string>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn();
    sessionValues = new Map();
    const sessionStorage = {
      getItem: vi.fn((key: string) => sessionValues.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => { sessionValues.set(key, value); }),
      removeItem: vi.fn((key: string) => { sessionValues.delete(key); }),
    };
    vi.stubGlobal('window', { location: { origin: 'https://test.local' }, sessionStorage });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it('reuses and clears the idempotency key after reload when a successful response body was truncated', async () => {
    const result = { fixture_id: 'fixture-1', team_id: 'team-1', formation: '4-3-3', starters_saved: 11, substitutes_saved: 7 };
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => { throw new SyntaxError('truncated JSON'); } })
      .mockResolvedValueOnce({ ok: true, json: async () => result });
    const payload = { formation: '4-3-3', starter_ids: ['starter-1'], substitute_ids: [] };
    const { saveLineup } = await import('./api');

    await expect(saveLineup('campaign-1', 'fixture-1', payload)).rejects.toThrow('invalid_json_response');
    const firstHeaders = fetchMock.mock.calls[0][1].headers as Headers;
    const persistedKey = firstHeaders.get('idempotency-key');
    expect(persistedKey).toBeTruthy();
    expect(sessionValues.size).toBe(1);

    // Simulate a full page reload: the module's in-memory Map is discarded.
    vi.resetModules();
    const { saveLineup: retryLineup } = await import('./api');
    await expect(retryLineup('campaign-1', 'fixture-1', payload)).resolves.toEqual(result);

    const secondHeaders = fetchMock.mock.calls[1][1].headers as Headers;
    expect(secondHeaders.get('idempotency-key')).toBe(persistedKey);
    expect(sessionValues.size).toBe(0);
  });

  it('sends an authenticated lineup mutation to the fixture endpoint', async () => {
    const result = { fixture_id: 'fixture-1', team_id: 'team-1', formation: '4-3-3', starters_saved: 11, substitutes_saved: 7 };
    fetchMock.mockResolvedValue({ ok: true, json: async () => result });
    const { saveLineup } = await import('./api');
    const payload = { formation: '4-3-3', starter_ids: Array.from({ length: 11 }, (_, i) => `starter-${i}`), substitute_ids: Array.from({ length: 7 }, (_, i) => `sub-${i}`) };
    await expect(saveLineup('campaign-1', 'fixture-1', payload)).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledWith('https://test.local/api/v1/campaigns/campaign-1/fixtures/fixture-1/lineup', expect.objectContaining({ method: 'POST', body: JSON.stringify(payload), headers: expect.any(Headers) }));
  });
});
describe('setPlayerTraining', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal('window', { location: { origin: 'https://test.local' } });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends an authenticated idempotent training command for selected players', async () => {
    const result = { campaign_id: 'campaign-1', team_id: 'team-1', assigned_players: 1, focus: 'balanced', intensity: 80 };
    fetchMock.mockResolvedValue({ ok: true, json: async () => result });
    const { setPlayerTraining } = await import('./api');
    await expect(setPlayerTraining('campaign-1', { player_ids: ['player-1'], focus: 'balanced', intensity: 80 })).resolves.toEqual(result);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://test.local/api/v1/campaigns/campaign-1/training');
    expect(init.method).toBe('POST');
    expect(init.headers.get('x-tg-init-data')).toBe('signed-test-init-data');
    expect(init.headers.get('idempotency-key')).toBeTruthy();
    expect(JSON.parse(init.body)).toEqual({ player_ids: ['player-1'], focus: 'balanced', intensity: 80 });
  });
});


describe('getFixtureMatch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal('window', { location: { origin: 'https://test.local' } });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const validReport = () => {
    const bins = Array.from({ length: 10 }, () => Array<number>(10).fill(0));
    bins[4][5] = 1;
    return {
      fixture: {
        id: 'fixture-1', season_year: 2046, matchday: 1, match_date: '2046-01-06',
        home_team: 'Northbridge United', away_team: 'Riverside FC', status: 'played',
        home_goals: 2, away_goals: 1,
      },
      events: [{
        sequence: 0, minute: 12, event_type: 'goal',
        team_id: 'team-1', team_name: 'Northbridge United',
        player_id: 'player-1', player_name: 'Alex Forward',
        related_player_id: null, related_player_name: null,
      }],
      spatial_events: [{
        sequence: 0, minute: 1, event_type: 'movement',
        team_id: 'team-1', team_name: 'Northbridge United',
        player_id: 'player-1', player_name: 'Alex Forward',
        related_player_id: null, related_player_name: null,
        from_x: 5000, from_y: 7000, to_x: 5100, to_y: 7200,
      }],
      heatmaps: [{
        team_id: 'team-1', team_name: 'Northbridge United',
        player_id: 'player-1', player_name: 'Alex Forward',
        bins, samples: 1,
      }],
    };
  };

  it('loads the owner-scoped fixture report with real spatial events and 10x10 heatmaps', async () => {
    const report = validReport();
    fetchMock.mockResolvedValue({ ok: true, json: async () => report });
    const { getFixtureMatch } = await import('./api');

    await expect(getFixtureMatch('campaign-1', 'fixture-1')).resolves.toEqual(report);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://test.local/api/v1/campaigns/campaign-1/fixtures/fixture-1');
    expect(init.headers.get('x-tg-init-data')).toBe('signed-test-init-data');
  });

  it('accepts the previous spatial report shape while backend labels roll out', async () => {
    const report = validReport();
    Reflect.deleteProperty(report.spatial_events[0], 'team_name');
    Reflect.deleteProperty(report.spatial_events[0], 'player_name');
    Reflect.deleteProperty(report.heatmaps[0], 'team_name');
    Reflect.deleteProperty(report.heatmaps[0], 'player_name');
    fetchMock.mockResolvedValue({ ok: true, json: async () => report });
    const { getFixtureMatch } = await import('./api');

    await expect(getFixtureMatch('campaign-1', 'fixture-1')).resolves.toEqual(report);
  });

  it('rejects out-of-pitch coordinates instead of passing corrupt data to the pitch renderer', async () => {
    const report = validReport();
    report.spatial_events[0].to_x = 10001;
    fetchMock.mockResolvedValue({ ok: true, json: async () => report });
    const { getFixtureMatch } = await import('./api');

    await expect(getFixtureMatch('campaign-1', 'fixture-1')).rejects.toThrow('invalid_fixture_match_response');
  });

  it('rejects malformed heatmap dimensions and mismatched sample totals', async () => {
    const malformedBins = validReport();
    malformedBins.heatmaps[0].bins = [[1]];
    fetchMock.mockResolvedValue({ ok: true, json: async () => malformedBins });
    const { getFixtureMatch } = await import('./api');
    await expect(getFixtureMatch('campaign-1', 'fixture-1')).rejects.toThrow('invalid_fixture_match_response');

    const mismatch = validReport();
    mismatch.heatmaps[0].samples = 2;
    fetchMock.mockResolvedValue({ ok: true, json: async () => mismatch });
    await expect(getFixtureMatch('campaign-1', 'fixture-1')).rejects.toThrow('invalid_fixture_match_response');
  });
});
