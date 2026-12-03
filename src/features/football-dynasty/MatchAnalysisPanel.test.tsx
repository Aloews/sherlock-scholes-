// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ getFixtureMatch: vi.fn() }));

vi.mock('@/features/football-dynasty/api', () => ({
  getFixtureMatch: mocks.getFixtureMatch,
}));

import { MatchAnalysisPanel } from './MatchAnalysisPanel';
import type { FixtureMatchView, SeasonFixture } from '@/features/football-dynasty/api';

const fixture: SeasonFixture = {
  id: 'fixture-1',
  season_year: 2046,
  matchday: 1,
  match_date: '2046-01-06',
  home_team: 'Harbor Athletic',
  away_team: 'Northbridge United',
  status: 'played',
  home_goals: 2,
  away_goals: 1,
};

const report: FixtureMatchView = {
  fixture,
  events: [],
  spatial_events: [
    {
      sequence: 1, minute: 3, event_type: 'movement', team_id: 'home', team_name: 'Harbor Athletic',
      player_id: 'midfielder-1', player_name: 'Central Midfielder', related_player_id: null,
      related_player_name: null, from_x: 1200, from_y: 3400, to_x: 1300, to_y: 3500,
    },
    {
      sequence: 2, minute: 6, event_type: 'pass', team_id: 'home', team_name: 'Harbor Athletic',
      player_id: 'midfielder-1', player_name: 'Central Midfielder', related_player_id: 'forward-1',
      related_player_name: 'Striker', from_x: 1300, from_y: 3500, to_x: 2500, to_y: 5100,
    },
    {
      sequence: 3, minute: 9, event_type: 'tackle', team_id: 'away', team_name: 'Northbridge United',
      player_id: 'defender-1', player_name: 'Centre Back', related_player_id: 'midfielder-1',
      related_player_name: 'Central Midfielder', from_x: 4500, from_y: 4000, to_x: 2500, to_y: 5100,
    },
  ],
  heatmaps: [{
    team_id: 'home',
    team_name: 'Harbor Athletic',
    player_id: 'midfielder-1',
    player_name: 'Central Midfielder',
    bins: Array.from({ length: 10 }, (_, y) => Array.from({ length: 10 }, (_, x) => y === 4 && x === 5 ? 7 : 0)),
    samples: 18,
  }],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('MatchAnalysisPanel', () => {
  it('renders persisted player actions and opens the player heatmap', async () => {
    mocks.getFixtureMatch.mockResolvedValue(report);
    render(<MatchAnalysisPanel campaignId="campaign-1" fixture={fixture} language="ru" />);

    await screen.findByText(/Central Midfielder → Striker/);
    expect(mocks.getFixtureMatch).toHaveBeenCalledWith('campaign-1', 'fixture-1');
    expect(screen.getAllByText('Передачи').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Отборы').length).toBeGreaterThan(0);
    expect(screen.getByText(/Central Midfielder → Striker/)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Тепловые карты' }));
    expect(screen.getByRole('combobox')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Тепловая карта игрока/ })).toBeTruthy();
    expect(screen.getByText(/Отсчётов активности: 18/)).toBeTruthy();
  });

  it('does not fabricate a heatmap when a fixture has no persisted spatial telemetry', async () => {
    mocks.getFixtureMatch.mockResolvedValue({ ...report, spatial_events: [], heatmaps: [] });
    render(<MatchAnalysisPanel campaignId="campaign-1" fixture={fixture} language="ru" />);

    await waitFor(() => {
      expect(screen.getByText(/пространственная телеметрия не найдена/i)).toBeTruthy();
    });
    expect(screen.queryByRole('img', { name: /Тепловая карта игрока/ })).toBeNull();
  });
});
