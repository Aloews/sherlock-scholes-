import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

/**
 * У КАЖДОГО ПРОГОНА ПО РАСПИСАНИЮ ОБЯЗАН БЫТЬ СТОРОЖ.
 *
 * ⚠️ ЭТОТ ТЕСТ СТЕРЕЖЁТ СПОСОБ ЛОМАТЬСЯ, А НЕ ФАЙЛ. Ночной обход дважды терял
 * половину себя, и оба раза в списке Actions не было НИ ОДНОЙ красной строки:
 *
 *   12–21.09.2026  десять прогонов подряд помечены «cancelled» — job упирался
 *                  в свой потолок, и 21 шаг из 28 не запускался. «Cancelled»
 *                  читается как «кто-то отменил вручную».
 *   22.09.2026     срок в 80 минут не спас: он проверялся ПЕРЕД шагом и не мог
 *                  прервать уже идущий — первый шаг шёл 3 ч 36 мин.
 *
 * Данные при этом говорили прямо: club_roster не обновлялся 15 суток,
 * soccerwiki_player и player_transfer — по 14. Две недели без второй половины
 * конвейера, и узнал об этом человек, а не проверка.
 *
 * Разница между «отменён» и «упал» не косметическая: о ПАДЕНИИ прогона по
 * расписанию GitHub шлёт владельцу письмо, об отмене — нет. Сторож существует
 * ровно затем, чтобы молчание становилось падением.
 *
 * ⚠️ И ПОЭТОМУ ПРОВЕРЯЕТСЯ НЕ «СТОРОЖ ЕСТЬ У ЭТИХ ТРЁХ», А «СТОРОЖ ЕСТЬ У
 * ВСЕХ». Четвёртый workflow по расписанию, заведённый без сторожа, вернул бы
 * ровно ту же тишину — и выписанный список из трёх имён этого бы не заметил.
 */

const DIR = '.github/workflows';

function workflows(): { name: string; src: string }[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .map((f) => ({ name: f, src: readFileSync(`${DIR}/${f}`, 'utf8') }));
}

/** Запускается ли по расписанию. `on:` в этих файлах всегда в начале. */
function scheduled(src: string): boolean {
  const head = src.slice(0, src.indexOf('\njobs:'));
  return /^\s{2}schedule:/m.test(head);
}

/** Имена job'ов верхнего уровня — по отступу в два пробела после `jobs:`. */
function jobNames(src: string): string[] {
  const body = src.slice(src.indexOf('\njobs:') + 1);
  return [...body.matchAll(/^ {2}([a-z][\w-]*):\s*$/gm)].map((m) => m[1]);
}

/** Тело job'а: от его имени до следующего имени того же уровня. */
function jobBody(src: string, name: string): string {
  const body = src.slice(src.indexOf('\njobs:') + 1);
  const start = body.search(new RegExp(`^ {2}${name}:\\s*$`, 'm'));
  expect(start, `job ${name} не найден`).toBeGreaterThanOrEqual(0);
  const rest = body.slice(start + 1);
  const next = rest.search(/^ {2}[a-z][\w-]*:\s*$/m);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('сторож у прогонов по расписанию', () => {
  const all = workflows();
  const byCron = all.filter((w) => scheduled(w.src));

  it('расписания вообще находятся — иначе проверка пустая', () => {
    // ⚠️ ОТРИЦАТЕЛЬНЫЙ КОНТРОЛЬ РАЗБОРА. Ошибись регулярка, и цикл ниже
    // прошёл бы по пустому списку: зелено и бессмысленно.
    expect(all.length).toBeGreaterThan(3);
    expect(byCron.length).toBeGreaterThanOrEqual(3);
    expect(byCron.map((w) => w.name).sort())
      .toEqual([
        'autonomous-agent-local-reviewer.yml',
        'daily-enrich.yml',
        'espn-results-refresh.yml',
        'forecast.yml',
        'local-ai-queue-worker.yml',
        'multimarket-odds-collection.yml',
        'player-honours.yml',
        'player-market-value-refresh.yml',
        'player-profile-data.yml',
        'player-stats.yml',
        'profile-backfill-queue.yml',
        'soccerwiki-roster-refresh.yml',
        'supabase-production-backup.yml',
        'women-stats-backfill.yml',
      ]);
  });

  it('profile workflow changes do not queue a duplicate profile batch', () => {
    const profile = all.find((w) => w.name === 'player-profile-data.yml');
    const market = all.find((w) => w.name === 'player-market-value-refresh.yml');
    expect(profile, 'profile workflow не найден').toBeDefined();
    expect(market, 'market-value workflow не найден').toBeDefined();
    expect(profile!.src).not.toContain("      - '.github/workflows/player-profile-data.yml'");
    // Push/PR tests must not queue behind a long-running production scrape.
    expect(profile!.src).toContain('github.run_id');
    expect(profile!.src).toContain("github.event_name == 'workflow_dispatch'");
    expect(market!.src).toContain('group: player-profile-data-live');
    // Code validation must never start a live valuation batch. CI already
    // exercises the parser/rotation logic; refresh remains schedule/manual.
    expect(market!.src).not.toMatch(/^\s{2}push:/m);
    expect(market!.src).not.toContain("      - '.github/workflows/player-profile-data.yml'");
    expect(market!.src).toMatch(/^\s{2}schedule:/m);
    expect(market!.src).toMatch(/^\s{2}workflow_dispatch:/m);
  });

  it('live ingestion workflows are not started by source-code pushes', () => {
    const liveWorkflows = [
      'espn-results-refresh.yml',
      'player-honours.yml',
      'player-market-value-refresh.yml',
      'soccerwiki-roster-refresh.yml',
      'women-stats-backfill.yml',
      'forecast.yml',
      'profile-backfill-queue.yml',
      'award-and-tournament-candidates.yml',
    ];
    for (const name of liveWorkflows) {
      const workflow = all.find((w) => w.name === name);
      expect(workflow, name + ': workflow не найден').toBeDefined();
      expect(workflow!.src, name + ': push can start production writes')
        .not.toContain(String.fromCharCode(10) + '  push:' + String.fromCharCode(10));
    }
  });

  it('local Qwen workflow contract, 100-card smoke and processing match the actual triggers', () => {
    const local = all.find((w) => w.name === 'local-ai-queue-worker.yml');
    expect(local, 'local AI workflow не найден').toBeDefined();
    const contract = jobBody(local!.src, 'contract');
    const smoke = jobBody(local!.src, 'deck_100_smoke');
    const process = jobBody(local!.src, 'process');
    const watch = jobBody(local!.src, 'watch');
    expect(local!.src).toContain("'qwen-run/**'");
    expect(local!.src).not.toContain('- main');
    expect(contract).not.toContain('secrets.');
    expect(contract).not.toContain('ollama pull');
    expect(smoke).toContain("startsWith(github.ref_name, 'qwen-run/deck-smoke-')");
    expect(smoke).toContain('smoke_local_deck_100.py');
    expect(smoke).not.toContain('SUPABASE_KEY');
    expect(process).toContain("!startsWith(github.ref_name, 'qwen-run/deck-smoke-')");
    expect(process).toContain('LOCAL_AI_MODEL: qwen2.5:3b');
    expect(process).toContain('OLLAMA_NO_CLOUD: "1"');
    expect(process).toContain('needs: contract');
    expect(local!.src).not.toContain('LOCAL_AI_WORKER_ENABLED');
    expect(local!.src).toContain('contract:');
    expect(local!.src).toContain('deck_100_smoke:');
    expect(local!.src).toContain('  schedule:');
    expect(local!.src).toContain('  workflow_dispatch:');
    expect(local!.src).not.toContain(String.fromCharCode(10) + '  pull_request:' + String.fromCharCode(10));
    expect(watch).toContain('if: always()');
    expect(watch).toContain('needs: [contract, deck_100_smoke, process]');
    expect(watch).toContain('test "$CONTRACT_RESULT" = "success"');
    expect(watch).toContain('test "$DECK_SMOKE_RESULT" = "success"');
    expect(watch).toContain('test "$PROCESS_RESULT" = "success"');
  });

  it('team forecasts wait for the successful match-results refresh', () => {
    const candidates = all.find((w) => w.name === 'award-and-tournament-candidates.yml');
    expect(candidates, 'candidate workflow не найден').toBeDefined();
    expect(candidates!.src).not.toMatch(/^\s{2}schedule:/m);
    // Push/PR checks are validation only; candidate snapshots are refreshed
    // only after an upstream scheduled/manual production data collection.
    expect(candidates!.src).not.toMatch(/^\s{2}push:/m);
    expect(candidates!.src).toMatch(/workflow_run:/);
    // PR validation uses its own group and may cancel only an older PR run;
    // it must never cancel an active scheduled/manual production refresh.
    expect(candidates!.src).toContain("format('pr-{0}', github.event.pull_request.number)");
    expect(candidates!.src).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    expect(candidates!.src).toContain("github.event.workflow_run.event == 'schedule'");
    expect(candidates!.src).toContain("github.event.workflow_run.event == 'workflow_dispatch'");
    expect(candidates!.src).toContain('"player-profile-data", "player-market-value-refresh", "espn-results-refresh", "player-stats"');
    expect(candidates!.src).toContain('--skip-team-candidates');
  });

  it('team match ingestion runs independently of the slow player crawl', () => {
    const espn = all.find((w) => w.name === 'espn-results-refresh.yml');
    const stats = all.find((w) => w.name === 'player-stats.yml');
    const candidates = all.find((w) => w.name === 'award-and-tournament-candidates.yml');
    expect(espn, 'ESPN results workflow не найден').toBeDefined();
    expect(stats, 'player-stats workflow не найден').toBeDefined();
    expect(candidates, 'candidate workflow не найден').toBeDefined();
    expect(espn!.src).toContain('cargo run --release --bin espn_stats -- --days "$days"');
    expect(espn!.src).toContain('--dry-run');
    expect(espn!.src).toContain("github.event_name != 'workflow_dispatch'");
    expect(espn!.src).not.toContain('python3 espn_stats.py');
    expect(espn!.src).toContain('rebuild_club_matches');
    expect(stats!.src).not.toContain('name: Collect (ESPN)');
    expect(stats!.src).toContain('for fn in rebuild_club_matches refresh_stats_planner');
    expect(candidates!.src).toContain('[ "$UPSTREAM_WORKFLOW_NAME" = "espn-results-refresh" ]');
    expect(candidates!.src).toContain('[ "$UPSTREAM_WORKFLOW_NAME" = "player-stats" ]');
  });

  it('у каждого есть job `watch`, который идёт ВСЕГДА', () => {
    for (const w of byCron) {
      const names = jobNames(w.src);
      expect(names, `${w.name}: нет job'а watch`).toContain('watch');
      const body = jobBody(w.src, 'watch');
      // Без `if: always()` сторож не запустится ровно тогда, когда он нужен —
      // после упавшего или отменённого job'а.
      expect(body, `${w.name}: у watch нет if: always()`).toMatch(/^\s{4}if: always\(\)\s*$/m);
    }
  });

  it('сторож ждёт все верхнеуровневые результаты, включая агрегирующий job', () => {
    for (const w of byCron) {
      const body = jobBody(w.src, 'watch');
      const needs = /needs:\s*\[([^\]]*)\]/.exec(body);
      expect(needs, w.name + ': у watch нет needs: [...]').not.toBeNull();
      const listed = needs![1].split(',').map((x) => x.trim()).filter(Boolean);

      if (w.name === 'daily-enrich.yml') {
        // Daily enrichment is split into stages. The aggregate enrich job
        // waits for every stage, so watch must wait for enrich plus fame.
        expect(listed.sort()).toEqual(['enrich', 'fame']);
        const aggregate = jobBody(w.src, 'enrich');
        const aggregateNeeds = /needs:\s*\[([^\]]*)\]/.exec(aggregate);
        expect(aggregateNeeds, 'daily-enrich.yml: aggregate enrich has no stage needs').not.toBeNull();
        expect(aggregateNeeds![1].split(',').map((x) => x.trim()).filter(Boolean).sort())
          .toEqual(['audit', 'descriptions', 'enrich-core', 'rosters', 'soccerwiki', 'transfers']);
      } else {
        const others = jobNames(w.src).filter((n) => n !== 'watch');
        expect(listed.sort(), w.name + ': сторож не ждёт часть job\'ов')
          .toEqual(others.sort());
      }
    }
  });

  it('сторож проверяет ИСХОД, а не просто существует', () => {
    // Пустой сторож зеленел бы всегда — это худший вид проверки.
    for (const w of byCron) {
      const body = jobBody(w.src, 'watch');
      expect(body, `${w.name}: сторож не сравнивает исход с success`)
        .toMatch(/= "success"/);
      // ⚠️ И ЧЕРЕЗ env, А НЕ ПОДСТАНОВКОЙ В `run`. Склейка команды с
      // выражением ${{ }} — приём, который однажды сработает на чужом
      // значении; заводить его не стоит даже там, где значение своё.
      expect(body, `${w.name}: исход подставлен прямо в run`)
        .not.toMatch(/run:[\s\S]*?\$\{\{\s*needs\./);
    }
  });

  it('у ночного обхода сторож смотрит ещё и на данные', () => {
    // Успешный job и наполненные таблицы — разные утверждения: обход может
    // закончиться нулём, не дойдя до половины шагов. Это и случилось.
    const body = jobBody(readFileSync(`${DIR}/daily-enrich.yml`, 'utf8'), 'watch');
    expect(body).toContain('scripts/check-nightly.mjs');
  });
});
