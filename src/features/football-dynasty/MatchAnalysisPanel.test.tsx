// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getFixtureMatch: vi.fn(),
}));

vi.mock('@/features/football-dynasty/api', () => ({
  getFixtureMatch: mocks.getFixtureMatch,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'ru' } }),
}));

import { MatchAnalysisPanel } from './MatchAnalysisPanel';

const playedFixture = {
  id: 'fixture-1',
  season_year: 2046,
  matchday: 1,
  match_date: '2046-01-06',
  home_team: 'Northbridge United',
  away_team: 'Riverside FC',
  status: 'played' as const,
  home_goals: 2,
  away_goals: 1,
};

function report() {
  const bins = Array.from({ length: 10 }, () => Array<number>(10).fill(0));
  bins[4][5] = 2;
  return {
    fixture: playedFixture,
    events: [{
      sequence: 0, minute: 12, event_type: 'goal',
      team_id: 'team-1', team_name: 'Northbridge United',
      player_id: 'player-1', player_name: 'Alex Forward',
      related_player_id: null, related_player_name: null,
    }],
    spatial_events: [
      {
        sequence: 0, minute: 1, event_type: 'movement' as const,
        team_id: 'team-1', team_name: 'Northbridge United',
        player_id: 'player-1', player_name: 'Alex Forward',
        related_player_id: null, related_player_name: null,
        from_x: 5000, from_y: 7000, to_x: 5100, to_y: 7200,
      },
      {
        sequence: 1, minute: 3, event_type: 'pass' as const,
        team_id: 'team-1', team_name: 'Northbridge United',
        player_id: 'player-1', player_name: 'Alex Forward',
        related_player_id: 'player-2', related_player_name: 'Sam Midfielder',
        from_x: 5100, from_y: 7200, to_x: 6200, to_y: 6800,
      },
      {
        sequence: 2, minute: 9, event_type: 'tackle' as const,
        team_id: 'team-2', team_name: 'Riverside FC',
        player_id: 'player-3', player_name: 'Chris Defender',
        related_player_id: 'player-1', related_player_name: 'Alex Forward',
        from_x: 6000, from_y: 6500, to_x: 5100, to_y: 7200,
      },
    ],
    heatmaps: [{
      team_id: 'team-1', team_name: 'Northbridge United',
      player_id: 'player-1', player_name: 'Alex Forward',
      bins, samples: 2,
    }],
  };
}

describe('MatchAnalysisPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders persisted score, movement/pass/tackle totals, timeline and player heatmap', async () => {
    mocks.getFixtureMatch.mockResolvedValue(report());
    render(
      <MatchAnalysisPanel
        campaignId="campaign-1"
        gameDate="2046-01-07"
        fixtures={[playedFixture]}
        busy={false}
        onAdvanceToFixture={vi.fn()}
      />,
    );

    expect(await screen.findByText('Тепловая карта игрока')).toBeTruthy();
    expect(screen.getByText('Перемещения')).toBeTruthy();
    expect(screen.getAllByText('Передачи').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Отборы').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Тепловая карта игрока')).toBeTruthy();
    expect(screen.getByText('Хронология действий')).toBeTruthy();
    expect(screen.getByText('Протокол матча')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Перемещение' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Передача' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Отбор' })).toBeTruthy();
    expect(mocks.getFixtureMatch).toHaveBeenCalledWith('campaign-1', 'fixture-1');
  });

  it('advances to the next fixture only after the player clicks the explicit calendar action', async () => {
    const onAdvanceToFixture = vi.fn();
    const nextFixture = { ...playedFixture, id: 'fixture-2', status: 'scheduled' as const, matchday: 2, match_date: '2046-01-11', home_goals: null, away_goals: null };
    render(
      <MatchAnalysisPanel
        campaignId="campaign-1"
        gameDate="2046-01-06"
        fixtures={[nextFixture]}
        busy={false}
        onAdvanceToFixture={onAdvanceToFixture}
      />,
    );

    expect(mocks.getFixtureMatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Дойти до матча/ }));
    await waitFor(() => expect(onAdvanceToFixture).toHaveBeenCalledWith(5));
    expect(mocks.getFixtureMatch).not.toHaveBeenCalled();
  });

  it('does not pretend a scheduled match already has report data', () => {
    const nextFixture = { ...playedFixture, status: 'scheduled' as const, home_goals: null, away_goals: null };
    render(
      <MatchAnalysisPanel
        campaignId="campaign-1"
        gameDate="2046-01-01"
        fixtures={[nextFixture]}
        busy={false}
        onAdvanceToFixture={vi.fn()}
      />,
    );

    expect(screen.getByText('Матч ещё не сыгран')).toBeTruthy();
    expect(mocks.getFixtureMatch).not.toHaveBeenCalled();
  });
});
