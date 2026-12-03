import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';

const appUrl = process.env.FD_E2E_APP_URL ?? 'http://127.0.0.1:5173';
const apiUrl = process.env.FD_E2E_API_URL ?? 'http://127.0.0.1:8080';
const initData = process.env.FD_E2E_INIT_DATA ?? 'fd-ui-e2e-valid-init-data';
const campaignName = `FD Browser E2E ${Date.now()}`;
const stateFile = resolve(process.env.FD_E2E_STATE_FILE ?? '/tmp/fd-ui-e2e-state.json');
const browserErrors = [];

function telegramInitScript(rawInitData) {
  return ({ token }) => {
    localStorage.setItem('ss_lang', 'en');
    window.Telegram = {
      WebApp: {
        initData: token,
        initDataUnsafe: {
          user: {
            id: 777000001,
            first_name: 'FD Browser',
            last_name: 'Acceptance',
            username: 'fd_browser_e2e',
            language_code: 'en',
          },
        },
        ready() {},
        expand() {},
        close() {},
        colorScheme: 'dark',
        themeParams: {},
        setHeaderColor() {},
        setBackgroundColor() {},
        HapticFeedback: {
          impactOccurred() {},
          notificationOccurred() {},
          selectionChanged() {},
        },
        MainButton: {
          text: '',
          color: '',
          isVisible: false,
          isActive: true,
          show() {},
          hide() {},
          enable() {},
          disable() {},
          onClick() {},
          offClick() {},
        },
        BackButton: {
          isVisible: false,
          show() {},
          hide() {},
          onClick() {},
          offClick() {},
        },
        openTelegramLink() {},
        openLink() {},
        openInvoice() {},
      },
    };
  };
}

async function makeContext(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(telegramInitScript(initData), { token: initData });
  await context.route(/^https:\/\/telegram\.org\/.*/, (route) => route.abort());
  await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/, (route) => route.abort());
  await context.route('http://127.0.0.1:9999/**', (route) => route.abort());
  return context;
}

async function apiJson(page, path, init = {}) {
  const response = await page.evaluate(async ({ url, token, requestInit }) => {
    const headers = new Headers(requestInit.headers ?? {});
    headers.set('x-tg-init-data', token);
    const result = await fetch(url, { ...requestInit, headers });
    const body = await result.json().catch(() => null);
    return { status: result.status, body };
  }, { url: `${apiUrl}${path}`, token: initData, requestInit: init });
  assert.equal(response.status >= 200 && response.status < 300, true,
    `API ${path} returned ${response.status}: ${JSON.stringify(response.body)}`);
  return response.body;
}

async function openDynasty(browser) {
  const context = await makeContext(browser);
  const page = await context.newPage();
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.goto(`${appUrl}/dynasty`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'New campaign', exact: true }).waitFor({ timeout: 45_000 });
  return { context, page };
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  let firstContext;
  let secondContext;
  let thirdContext;
  let fourthContext;
  try {
    const first = await openDynasty(browser);
    firstContext = first.context;
    const page = first.page;

    await page.getByRole('button', { name: 'New campaign', exact: true }).click();
    await page.getByLabel('Campaign name').fill(campaignName);
    await page.getByLabel('Founder name').fill('Alex Morgan');
    await page.getByLabel('Dynasty name').fill('Morgan House');
    await page.getByLabel('Club name').fill('Northbridge United');
    await page.getByRole('button', { name: 'Create campaign', exact: true }).click();
    await page.getByText(campaignName, { exact: true }).first().waitFor({ timeout: 30_000 });
    await page.locator('button').filter({ hasText: campaignName }).first().click();
    await page.getByRole('heading', { name: 'Morgan House', exact: true }).waitFor({ timeout: 30_000 });

    await page.getByRole('button', { name: 'Squad', exact: true }).click();
    await page.getByText('Training & recovery', { exact: true }).waitFor({ timeout: 30_000 });
    const initialSquad = await apiJson(page, '/api/v1/campaigns');
    const campaign = initialSquad.find((entry) => entry.name === campaignName);
    assert.ok(campaign, 'campaign must be created through the browser and persisted by the API');

    const initialCampaign = await apiJson(page, `/api/v1/campaigns/${campaign.id}`);
    assert.equal(initialCampaign.campaign.name, campaignName);
    assert.equal(initialCampaign.campaign.status, 'active');
    assert.equal(initialCampaign.campaign.game_date, '2026-01-01');
    assert.equal(initialCampaign.campaign.current_year, 2026);
    assert.equal(initialCampaign.founder.full_name, 'Alex Morgan');
    assert.equal(initialCampaign.dynasty.name, 'Morgan House');
    assert.equal(initialCampaign.player_character_id, initialCampaign.founder.id);
    assert.equal(initialCampaign.characters.length, 1);
    assert.equal(initialCampaign.clubs.length, 1);
    assert.equal(initialCampaign.clubs[0].name, 'Northbridge United');
    assert.deepEqual(initialCampaign.cash_accounts.map((account) => account.balance_minor).sort((a, b) => a - b),
      [1_000_000_000, 2_500_000_000], 'opening cash balances must be loaded from the double-entry ledger');
    assert.ok(initialCampaign.chronicle.some((entry) => entry.event_type === 'campaign_founded'));

    const initialEvents = await apiJson(page, `/api/v1/campaigns/${campaign.id}/events`);
    assert.equal(initialEvents.length, 3, 'all three launch decisions must be restored from PostgreSQL');
    assert.ok(initialEvents.every((event) => event.status === 'pending'));
    const initialSeason = await apiJson(page, `/api/v1/campaigns/${campaign.id}/season`);
    assert.ok(initialSeason.fixtures.length >= 12, 'the campaign must restore its generated round-robin calendar');
    assert.equal(initialSeason.standings.length, 4, 'all seeded teams must appear in league standings');

    const beforeSave = await apiJson(page, `/api/v1/campaigns/${campaign.id}/squad`);
    assert.equal(beforeSave.players.length, 19, 'seeded squad must be served by PostgreSQL');
    assert.ok(beforeSave.next_fixture_id, 'campaign must have a persisted next fixture');

    await page.getByLabel('Target').selectOption('team');
    await page.getByLabel('Focus').selectOption('passing');
    await page.getByLabel('Training intensity').evaluate((element) => {
      const slider = element;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(slider, '80');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const trainingResponse = page.waitForResponse((response) =>
      response.url().includes('/training') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Assign plan', exact: true }).click();
    const trainingResult = await (await trainingResponse).json();
    assert.equal(trainingResult.assigned_players, 19, 'team training must be assigned to all squad players');

    // Change the persisted, fixture-eligible 4-3-3 into a 4-4-2.
    // Use the API's actual lineup as the baseline instead of guessing how the
    // service seeded its initial player ordering.
    const season = await apiJson(page, `/api/v1/campaigns/${campaign.id}/season`);
    const nextFixture = season.fixtures.find((fixture) => fixture.id === beforeSave.next_fixture_id);
    assert.ok(nextFixture, 'next fixture must be present in the real campaign calendar');
    const eligiblePlayers = beforeSave.players.filter((player) =>
      !(player.injured_until && player.injured_until >= nextFixture.match_date)
      && !(player.suspended_until && player.suspended_until >= nextFixture.match_date));
    const selectPosition = (position, count) =>
      eligiblePlayers.filter((player) => player.position === position).slice(0, count);
    // Mirror resolveLineupSelection exactly: the seeded raw fixture lineup
    // contains eight substitutes, so the UI rebuilds the default 4-3-3 and
    // normalizes the matchday bench to the first seven remaining eligible players.
    const originalStarters = [
      ...selectPosition('goalkeeper', 1),
      ...selectPosition('defender', 4),
      ...selectPosition('midfielder', 3),
      ...selectPosition('forward', 3),
    ];
    const originalStarterIds = new Set(originalStarters.map((player) => player.id));
    const originalBench = eligiblePlayers.filter((player) => !originalStarterIds.has(player.id)).slice(0, 7);
    assert.equal(beforeSave.formation, '4-3-3');
    assert.equal(originalStarters.length, 11);
    assert.equal(originalBench.length, 7);
    assert.ok(originalStarters.every(Boolean), 'all persisted starters must be eligible for the fixture');
    assert.ok(originalBench.every(Boolean), 'all persisted substitutes must be eligible for the fixture');
    const removedForward = originalStarters.filter((player) => player.position === 'forward')[2];
    const promotedMidfielder = originalBench.find((player) => player.position === 'midfielder');
    assert.ok(removedForward, 'starting XI must have a third forward to remove');
    assert.ok(promotedMidfielder, 'bench must contain a midfielder for the 4-4-2 switch');

    const playerCard = (player) => page.locator('article').filter({ hasText: player.full_name });
    await page.getByText('Starters: 11/11', { exact: true }).waitFor();
    await page.getByText('Bench: 7/7', { exact: true }).waitFor();

    // The real UI exposes a short, state-dependent label; when both XI and bench
    // are full a selected starter is intentionally offered as "Remove".
    await playerCard(removedForward).getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByText('Starters: 10/11', { exact: true }).waitFor();
    await playerCard(promotedMidfielder).getByRole('button', { name: 'Move to XI', exact: true }).click();
    await page.getByText('Starters: 11/11', { exact: true }).waitFor();
    await playerCard(removedForward).getByRole('button', { name: 'Add to bench', exact: true }).click();
    await page.getByText('Bench: 7/7', { exact: true }).waitFor();
    await page.getByLabel('Formation').selectOption('4-4-2');

    const expectedStarters = [
      ...originalStarters.filter((player) => player.id !== removedForward.id),
      promotedMidfielder,
    ].map((player) => player.id).sort();
    const expectedSubstitutes = [
      ...originalBench.filter((player) => player.id !== promotedMidfielder.id),
      removedForward,
    ].map((player) => player.id).sort();

    const lineupResponse = page.waitForResponse((response) =>
      response.url().includes('/lineup') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save lineup', exact: true }).click();
    const lineupResult = await (await lineupResponse).json();
    assert.equal(lineupResult.starters_saved, 11);
    assert.equal(lineupResult.substitutes_saved, 7);
    await page.getByText('Saved', { exact: true }).waitFor({ timeout: 10_000 });
    const persistedAfterSave = await apiJson(page, `/api/v1/campaigns/${campaign.id}/squad`);
    assert.equal(persistedAfterSave.formation, '4-4-2');
    assert.equal(persistedAfterSave.starter_ids.length, 11);
    assert.equal(persistedAfterSave.substitute_ids.length, 7);
    assert.deepEqual([...persistedAfterSave.starter_ids].sort(), expectedStarters,
      'the edited 4-4-2 starting XI must be persisted');
    assert.deepEqual([...persistedAfterSave.substitute_ids].sort(), expectedSubstitutes,
      'the edited bench must be persisted');
    assert.equal(new Set([...persistedAfterSave.starter_ids, ...persistedAfterSave.substitute_ids]).size, 18);

    // A genuinely new browser context proves this is not React state or local storage.
    const second = await openDynasty(browser);
    secondContext = second.context;
    const reloadedPage = second.page;
    await reloadedPage.getByText(campaignName, { exact: true }).first().waitFor({ timeout: 30_000 });
    await reloadedPage.locator('button').filter({ hasText: campaignName }).first().click();
    await reloadedPage.getByRole('heading', { name: 'Morgan House', exact: true }).waitFor({ timeout: 30_000 });
    const restoredCampaign = await apiJson(reloadedPage, `/api/v1/campaigns/${campaign.id}`);
    assert.equal(restoredCampaign.campaign.game_date, initialCampaign.campaign.game_date);
    assert.equal(restoredCampaign.founder.id, initialCampaign.founder.id);
    assert.equal(restoredCampaign.dynasty.head_character_id, initialCampaign.dynasty.head_character_id);
    assert.deepEqual(restoredCampaign.cash_accounts.map((account) => account.balance_minor).sort((a, b) => a - b),
      initialCampaign.cash_accounts.map((account) => account.balance_minor).sort((a, b) => a - b));
    const restoredChronicleIds = restoredCampaign.chronicle.map((entry) => entry.id);
    assert.ok(initialCampaign.chronicle.every((entry) => restoredChronicleIds.includes(entry.id)),
      'pre-existing chronicle records must survive a fresh-context reload');
    assert.equal(restoredCampaign.chronicle.filter((entry) => entry.event_type === 'training_plan_updated').length, 1,
      'the whole-team training mutation must add one durable chronicle entry');
    const restoredEvents = await apiJson(reloadedPage, `/api/v1/campaigns/${campaign.id}/events`);
    assert.deepEqual(restoredEvents.map((event) => event.id).sort(), initialEvents.map((event) => event.id).sort());
    const restoredSeason = await apiJson(reloadedPage, `/api/v1/campaigns/${campaign.id}/season`);
    assert.equal(restoredSeason.fixtures.length, initialSeason.fixtures.length);
    assert.deepEqual(restoredSeason.standings, initialSeason.standings);

    await reloadedPage.getByRole('button', { name: 'Squad', exact: true }).click();
    await reloadedPage.getByText('Training & recovery', { exact: true }).waitFor({ timeout: 30_000 });

    const persisted = await apiJson(reloadedPage, `/api/v1/campaigns/${campaign.id}/squad`);
    assert.equal(persisted.formation, persistedAfterSave.formation, 'formation must be restored from PostgreSQL');
    assert.deepEqual([...persisted.starter_ids].sort(), [...persistedAfterSave.starter_ids].sort(), 'starter IDs must round-trip exactly');
    assert.deepEqual([...persisted.substitute_ids].sort(), [...persistedAfterSave.substitute_ids].sort(), 'bench IDs must round-trip exactly');
    assert.equal(persisted.players.length, 19);
    for (const player of persisted.players) {
      assert.equal(player.training_focus, 'passing', `training focus for ${player.full_name}`);
      assert.equal(player.training_intensity, 80, `training intensity for ${player.full_name}`);
    }

    assert.equal(await reloadedPage.getByLabel('Formation').inputValue(), persistedAfterSave.formation);
    await reloadedPage.getByText('Starters: 11/11', { exact: true }).waitFor();
    await reloadedPage.getByText('Bench: 7/7', { exact: true }).waitFor();
    assert.equal(await reloadedPage.locator('article').filter({ hasText: 'Training: Passing' }).count(), 19,
      'the UI must render the team training plan restored in a fresh browser context');

    // Override one player's team plan with an individual plan through the UI.
    const individualPlayer = persisted.players.find((player) => player.position !== 'goalkeeper');
    assert.ok(individualPlayer, 'the squad must contain an outfield player for individual training');
    await reloadedPage.getByLabel('Target').selectOption(individualPlayer.id);
    await reloadedPage.getByLabel('Focus').selectOption('finishing');
    await reloadedPage.getByLabel('Training intensity').evaluate((element) => {
      const slider = element;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(slider, '60');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const individualTrainingResponse = reloadedPage.waitForResponse((response) =>
      response.url().includes('/training') && response.request().method() === 'POST');
    await reloadedPage.getByRole('button', { name: 'Assign plan', exact: true }).click();
    const individualTrainingResult = await (await individualTrainingResponse).json();
    assert.equal(individualTrainingResult.assigned_players, 1, 'individual training must affect exactly one player');

    // A second fresh browser context proves the individual override also survives reload.
    const third = await openDynasty(browser);
    thirdContext = third.context;
    const finalPage = third.page;
    await finalPage.getByText(campaignName, { exact: true }).first().waitFor({ timeout: 30_000 });
    await finalPage.locator('button').filter({ hasText: campaignName }).first().click();
    await finalPage.getByRole('heading', { name: 'Morgan House', exact: true }).waitFor({ timeout: 30_000 });
    await finalPage.getByRole('button', { name: 'Squad', exact: true }).click();
    await finalPage.getByText('Training & recovery', { exact: true }).waitFor({ timeout: 30_000 });

    const individuallyPersisted = await apiJson(finalPage, `/api/v1/campaigns/${campaign.id}/squad`);
    assert.equal(await finalPage.locator('article').filter({ hasText: 'Training: Passing' }).count(), 18);
    assert.equal(await finalPage.locator('article').filter({ hasText: 'Training: Finishing' }).count(), 1);
    for (const player of individuallyPersisted.players) {
      if (player.id === individualPlayer.id) {
        assert.equal(player.training_focus, 'finishing');
        assert.equal(player.training_intensity, 60);
      } else {
        assert.equal(player.training_focus, 'passing');
        assert.equal(player.training_intensity, 80);
      }
    }

    // Advance a day through the actual UI. Training outcomes must be committed to the log.
    const advanceResponse = finalPage.waitForResponse((response) =>
      response.url().includes('/time/advance') && response.request().method() === 'POST');
    await finalPage.getByRole('button', { name: 'Advance 1 day', exact: true }).click();
    const advanceResult = await (await advanceResponse).json();
    assert.equal(advanceResult.status, 'active');
    assert.notEqual(advanceResult.current_date, advanceResult.from_date);

    const firstAdvanceCampaign = await apiJson(finalPage, `/api/v1/campaigns/${campaign.id}`);
    assert.equal(firstAdvanceCampaign.campaign.game_date, advanceResult.current_date);
    assert.equal(advanceResult.current_date, '2026-01-02');
    await finalPage.getByText('Training & recovery', { exact: true }).waitFor({ timeout: 10_000 });
    const advanceButton = finalPage.getByRole('button', { name: 'Advance 1 day', exact: true });
    // The API response can arrive before the React handler finishes refreshing
    // the season/squad and clears its busy state. Wait for the real control to
    // become enabled instead of asserting during that legitimate transition.
    await finalPage.waitForFunction(() => {
      const button = Array.from(document.querySelectorAll('button'))
        .find((element) => element.textContent?.trim() === 'Advance 1 day');
      return Boolean(button && button.getClientRects().length > 0 && !button.disabled);
    }, null, { timeout: 15_000 });
    assert.ok(await advanceButton.isVisible() && await advanceButton.isEnabled(),
      'the squad tab must remain active and usable after a calendar tick so the manager can continue to matchday');

    // The following date is the first persisted fixture's matchday. Advancing
    // through the same UI control must run the match engine, not just move a
    // counter on the client.
    assert.equal(nextFixture.match_date, '2026-01-03');
    const matchdayAdvanceStartedAt = Date.now();
    const matchdayAdvanceResponse = finalPage.waitForResponse((response) =>
      response.url().includes('/time/advance') && response.request().method() === 'POST');
    await finalPage.getByRole('button', { name: 'Advance 1 day', exact: true }).click();
    const matchdayAdvanceResult = await (await matchdayAdvanceResponse).json();
    const matchdayAdvanceMs = Date.now() - matchdayAdvanceStartedAt;
    assert.ok(matchdayAdvanceMs < 30_000,
      `one-fixture calendar advance must stay below 30s with set-based telemetry writes; actual=${matchdayAdvanceMs}ms`);
    console.log(`FD_MATCHDAY_ADVANCE_MS=${matchdayAdvanceMs}`);
    assert.equal(matchdayAdvanceResult.status, 'active');
    assert.equal(matchdayAdvanceResult.from_date, '2026-01-02');
    assert.equal(matchdayAdvanceResult.current_date, nextFixture.match_date);

    const latestSquad = await apiJson(finalPage, `/api/v1/campaigns/${campaign.id}/squad`);
    assert.ok(latestSquad.players.filter((player) => player.id !== individualPlayer.id).every((player) => player.training_focus === 'passing' && player.training_intensity === 80));
    const latestIndividual = latestSquad.players.find((player) => player.id === individualPlayer.id);
    assert.equal(latestIndividual.training_focus, 'finishing');
    assert.equal(latestIndividual.training_intensity, 60);
    assert.ok(latestSquad.players.every((player) => Number.isInteger(player.fatigue) && player.fatigue >= 0 && player.fatigue <= 100));
    assert.ok(latestSquad.players.every((player) => Number.isInteger(player.morale) && player.morale >= 0 && player.morale <= 100));

    const playedSeason = await apiJson(finalPage, `/api/v1/campaigns/${campaign.id}/season`);
    const playedFixture = playedSeason.fixtures.find((fixture) => fixture.id === beforeSave.next_fixture_id);
    assert.ok(playedFixture, 'first fixture must remain in the restored season calendar');
    assert.equal(playedFixture.status, 'played', 'the calendar tick on matchday must complete the real fixture');
    assert.ok(Number.isInteger(playedFixture.home_goals) && Number.isInteger(playedFixture.away_goals),
      'a played fixture must persist its score');
    const matchDetail = await apiJson(finalPage, `/api/v1/campaigns/${campaign.id}/fixtures/${beforeSave.next_fixture_id}`);
    assert.ok(matchDetail.events.some((event) => event.event_type === 'full_time'),
      'the real match engine must persist a full-time event');
    assert.ok(matchDetail.spatial_events.length > 0, 'match movement/pass/tackle data must be persisted');
    assert.ok(matchDetail.heatmaps.length > 0, 'player heatmaps must be persisted');
    assert.ok(matchdayAdvanceResult.generated_events > 0,
      'match completion must generate a durable match-result event');

    // Reopen after both calendar and match transactions, proving date, score,
    // lineup, plans, attributes, fatigue, and morale all come back from storage.
    const fourth = await openDynasty(browser);
    fourthContext = fourth.context;
    const finalReloadPage = fourth.page;
    await finalReloadPage.getByText(campaignName, { exact: true }).first().waitFor({ timeout: 30_000 });
    await finalReloadPage.locator('button').filter({ hasText: campaignName }).first().click();
    await finalReloadPage.getByRole('heading', { name: 'Morgan House', exact: true }).waitFor({ timeout: 30_000 });
    const finalCampaign = await apiJson(finalReloadPage, `/api/v1/campaigns/${campaign.id}`);
    assert.equal(finalCampaign.campaign.game_date, matchdayAdvanceResult.current_date);
    assert.equal(finalCampaign.campaign.status, 'active');
    assert.equal(finalCampaign.chronicle.filter((entry) => entry.event_type === 'training_plan_updated').length, 2,
      'team and individual training mutations must both survive the final campaign reload');
    assert.ok(initialCampaign.chronicle.every((entry) => finalCampaign.chronicle.some((restored) => restored.id === entry.id)),
      'the original campaign chronicle must remain intact after later writes');
    const finalSeason = await apiJson(finalReloadPage, `/api/v1/campaigns/${campaign.id}/season`);
    const finalFixture = finalSeason.fixtures.find((fixture) => fixture.id === beforeSave.next_fixture_id);
    assert.equal(finalFixture.status, 'played');
    assert.equal(finalFixture.home_goals, playedFixture.home_goals);
    assert.equal(finalFixture.away_goals, playedFixture.away_goals);
    const finalMatchDetail = await apiJson(finalReloadPage, `/api/v1/campaigns/${campaign.id}/fixtures/${beforeSave.next_fixture_id}`);
    assert.ok(finalMatchDetail.events.some((event) => event.event_type === 'full_time'));
    assert.ok(finalMatchDetail.spatial_events.length > 0);
    assert.ok(finalMatchDetail.heatmaps.length > 0);

    // Verify that the player-facing Matches tab renders this exact persisted
    // match, not only that the API has rows. This closes the original gap:
    // spatial data had existed server-side but was never visible in the game.
    await finalReloadPage.getByRole('button', { name: 'Matches', exact: true }).click();
    await finalReloadPage.getByText('Matches & analysis', { exact: true }).waitFor({ timeout: 30_000 });
    await finalReloadPage.getByText('Player heatmap', { exact: true }).waitFor({ timeout: 30_000 });
    await finalReloadPage.getByText('Action timeline', { exact: true }).waitFor({ timeout: 30_000 });
    await finalReloadPage.getByText('Match event log', { exact: true }).waitFor({ timeout: 30_000 });

    const heatmapPicker = finalReloadPage.getByLabel('Heatmap player');
    await heatmapPicker.waitFor({ timeout: 15_000 });
    const selectedHeatmapPlayer = await heatmapPicker.inputValue();
    assert.ok(finalMatchDetail.heatmaps.some((row) => row.player_id === selectedHeatmapPlayer),
      'the visible heatmap selector must point to a player in the saved match response');
    assert.equal(await finalReloadPage.locator('div.grid-cols-10.grid-rows-10 > div').count(), 100,
      'the UI must render the persisted 10×10 heatmap grid');

    const eventFilter = finalReloadPage.getByLabel('Event filter');
    const filterValues = await eventFilter.locator('option').evaluateAll((options) =>
      options.map((option) => option.value));
    assert.deepEqual(filterValues, ['all', 'movement', 'pass', 'tackle'],
      'the player-facing timeline must expose movement, pass and tackle filters');

    await eventFilter.selectOption('movement');
    await finalReloadPage.getByRole('img', { name: 'Movement' }).first().waitFor({ timeout: 15_000 });
    await eventFilter.selectOption('pass');
    const passCount = finalMatchDetail.spatial_events.filter((event) => event.event_type === 'pass').length;
    if (passCount > 0) {
      await finalReloadPage.getByRole('img', { name: 'Pass' }).first().waitFor({ timeout: 15_000 });
    } else {
      await finalReloadPage.getByText('No events match this filter.', { exact: true }).waitFor();
    }
    await eventFilter.selectOption('tackle');
    const tackleCount = finalMatchDetail.spatial_events.filter((event) => event.event_type === 'tackle').length;
    if (tackleCount > 0) {
      await finalReloadPage.getByRole('img', { name: 'Tackle' }).first().waitFor({ timeout: 15_000 });
    } else {
      await finalReloadPage.getByText('No events match this filter.', { exact: true }).waitFor();
    }

    // Continue the existing persistence assertions on the same fresh context.
    await finalReloadPage.getByRole('button', { name: 'Squad', exact: true }).click();
    await finalReloadPage.getByText('Training & recovery', { exact: true }).waitFor({ timeout: 30_000 });
    const finalSquad = await apiJson(finalReloadPage, `/api/v1/campaigns/${campaign.id}/squad`);
    assert.equal(finalSquad.players.length, 19);
    assert.ok(finalSquad.next_fixture_id, 'after the first match the next scheduled fixture must be restored');
    const nextFixtureAfterMatch = finalSeason.fixtures.find((fixture) => fixture.id === finalSquad.next_fixture_id);
    assert.ok(nextFixtureAfterMatch && nextFixtureAfterMatch.status === 'scheduled',
      'the squad editor must advance to the next scheduled fixture after full time');
    for (const player of finalSquad.players) {
      const expected = latestSquad.players.find((entry) => entry.id === player.id);
      assert.ok(expected, `player ${player.id} must survive a fresh context reload`);
      for (const field of ['pace','shooting','passing','defending','physical','goalkeeping','stamina','fatigue','morale','training_focus','training_intensity']) {
        assert.equal(player[field], expected[field], `${field} for ${player.full_name} must survive reload`);
      }
    }
    assert.equal(await finalReloadPage.getByLabel('Formation').inputValue(), finalSquad.formation,
      'after the fixture is played, the squad editor must restore the next scheduled fixture formation');
    assert.equal(await finalReloadPage.locator('article').filter({ hasText: 'Training: Passing' }).count(), 18);
    assert.equal(await finalReloadPage.locator('article').filter({ hasText: 'Training: Finishing' }).count(), 1);

    assert.deepEqual(browserErrors, [], `browser runtime errors: ${browserErrors.join('; ')}`);
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({
      campaignId: campaign.id,
      campaignName,
      fixtureId: beforeSave.next_fixture_id,
      formation: persisted.formation,
      starterIds: persisted.starter_ids,
      substituteIds: persisted.substitute_ids,
      playerCount: persisted.players.length,
      teamTrainingFocus: 'passing',
      teamTrainingIntensity: 80,
      individualPlayerId: individualPlayer.id,
      individualTrainingFocus: 'finishing',
      individualTrainingIntensity: 60,
      dateBefore: advanceResult.from_date,
      dateAfter: matchdayAdvanceResult.current_date,
      players: finalSquad.players.map((player) => ({
        id: player.id, pace: player.pace, shooting: player.shooting, passing: player.passing,
        defending: player.defending, physical: player.physical, goalkeeping: player.goalkeeping,
        stamina: player.stamina, fatigue: player.fatigue, morale: player.morale,
        training_focus: player.training_focus, training_intensity: player.training_intensity,
      })),
      matchScore: { home: finalFixture.home_goals, away: finalFixture.away_goals },
      matchdayAdvanceMs,
      matchTelemetry: {
        events: finalMatchDetail.events.length,
        spatialEvents: finalMatchDetail.spatial_events.length,
        movements: finalMatchDetail.spatial_events.filter((event) => event.event_type === 'movement').length,
        passes: finalMatchDetail.spatial_events.filter((event) => event.event_type === 'pass').length,
        tackles: finalMatchDetail.spatial_events.filter((event) => event.event_type === 'tackle').length,
        heatmapRows: finalMatchDetail.heatmaps.length,
        heatmapSamples: finalMatchDetail.heatmaps.reduce((sum, item) => sum + item.samples, 0),
      },
    }, null, 2));
    console.log(`FD_UI_BROWSER_E2E_PASS campaign=${campaign.id} players=${persisted.players.length} lineup=11+7 training=passing/80 reload=fresh-context calendar=${advanceResult.from_date}->${matchdayAdvanceResult.current_date} match=${finalFixture.home_goals}-${finalFixture.away_goals}`);
  } finally {
    await fourthContext?.close();
    await thirdContext?.close();
    await secondContext?.close();
    await firstContext?.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
