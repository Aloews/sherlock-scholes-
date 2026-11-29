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

    // Change a full 4-3-3 (11 starters + 7 substitutes) into a 4-4-2.
    // The full XI/bench case previously disabled every role button, making the
    // lineup editor impossible to use without first having an empty slot.
    const season = await apiJson(page, `/api/v1/campaigns/${campaign.id}/season`);
    const nextFixture = season.fixtures.find((fixture) => fixture.id === beforeSave.next_fixture_id);
    assert.ok(nextFixture, 'next fixture must be present in the real campaign calendar');
    const players = beforeSave.players.filter((player) =>
      !(player.injured_until && player.injured_until >= nextFixture.match_date)
      && !(player.suspended_until && player.suspended_until >= nextFixture.match_date));
    assert.ok(players.length >= 18, 'at least 18 players must be available for the next fixture');
    const goalkeepers = players.filter((player) => player.position === 'goalkeeper');
    const defenders = players.filter((player) => player.position === 'defender');
    const midfielders = players.filter((player) => player.position === 'midfielder');
    const forwards = players.filter((player) => player.position === 'forward');
    assert.ok(goalkeepers.length >= 1 && defenders.length >= 4 && midfielders.length >= 4 && forwards.length >= 3,
      'seeded squad must support both 4-3-3 and 4-4-2 formations');
    const originalStarters = [
      goalkeepers[0], ...defenders.slice(0, 4), ...midfielders.slice(0, 3), ...forwards.slice(0, 3),
    ];
    const originalStarterIds = new Set(originalStarters.map((player) => player.id));
    const originalBench = players.filter((player) => !originalStarterIds.has(player.id)).slice(0, 7);
    const removedForward = forwards[2];
    const promotedMidfielder = originalBench.find((player) => player.position === 'midfielder');
    assert.ok(promotedMidfielder, 'bench must contain a midfielder for the 4-4-2 switch');

    const playerCard = (player) => page.locator('article').filter({ hasText: player.full_name });
    await page.getByText('Starters: 11/11', { exact: true }).waitFor();
    await page.getByText('Bench: 7/7', { exact: true }).waitFor();

    await playerCard(removedForward).getByRole('button', { name: 'Remove from lineup', exact: true }).click();
    await page.getByText('Starters: 10/11', { exact: true }).waitFor();
    await playerCard(promotedMidfielder).getByRole('button', { name: 'Move to XI', exact: true }).click();
    await page.getByText('Starters: 11/11', { exact: true }).waitFor();
    await playerCard(removedForward).getByRole('button', { name: 'Add to bench', exact: true }).click();
    await page.getByText('Bench: 7/7', { exact: true }).waitFor();
    await page.getByLabel('Formation').selectOption('4-4-2');

    const expectedStarters = [
      goalkeepers[0], ...defenders.slice(0, 4), ...midfielders.slice(0, 4), ...forwards.slice(0, 2),
    ].map((player) => player.id).sort();
    const expectedSubstitutes = [
      ...originalBench.filter((player) => player.id !== promotedMidfielder.id).map((player) => player.id),
      removedForward.id,
    ].sort();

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
    assert.equal(await reloadedPage.locator('article').filter({ hasText: 'Plan: Passing' }).count(), 19,
      'the UI must render the training plan restored in a fresh browser context');

    // Advance a day through the actual UI. Training outcomes must be committed to the log.
    const advanceResponse = reloadedPage.waitForResponse((response) =>
      response.url().includes('/time/advance') && response.request().method() === 'POST');
    await reloadedPage.getByRole('button', { name: 'Advance 1 day', exact: true }).click();
    const advanceResult = await (await advanceResponse).json();
    assert.equal(advanceResult.status, 'active');
    assert.notEqual(advanceResult.current_date, advanceResult.from_date);

    const latestSquad = await apiJson(reloadedPage, `/api/v1/campaigns/${campaign.id}/squad`);
    assert.ok(latestSquad.players.every((player) => player.training_focus === 'passing'));
    assert.ok(latestSquad.players.every((player) => player.training_intensity === 80));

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
      trainingFocus: 'passing',
      trainingIntensity: 80,
      dateBefore: advanceResult.from_date,
      dateAfter: advanceResult.current_date,
    }, null, 2));
    console.log(`FD_UI_BROWSER_E2E_PASS campaign=${campaign.id} players=${persisted.players.length} lineup=11+7 training=passing/80 reload=fresh-context calendar=${advanceResult.from_date}->${advanceResult.current_date}`);
  } finally {
    await secondContext?.close();
    await firstContext?.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
