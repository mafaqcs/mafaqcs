import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCalendarHtml, computeStats, heatWindow, heatLevels, toMs, toISO, applyAccent, T, stackCard } from './generate.mjs';

const DAY = 86_400_000;
const series = (end, n, f) => Array.from({ length: n }, (_, i) => {
  const date = toISO(toMs(end) - (n - 1 - i) * DAY);
  return { date, count: f(date, i) };
});

test('parses the public calendar markup', () => {
  const html = `
    <td tabindex="0" data-ix="0" data-date="2026-11-20" id="contribution-day-component-5-49" data-level="2" class="ContributionCalendar-day"></td>
    <td tabindex="0" data-ix="0" data-date="2026-11-21" id="contribution-day-component-6-49" data-level="4" class="ContributionCalendar-day"></td>
    <td tabindex="0" data-ix="0" data-date="2026-11-22" id="contribution-day-component-0-50" data-level="0" class="ContributionCalendar-day"></td>
    <tool-tip id="tooltip-a" for="contribution-day-component-6-49" popover="manual">1,232 contributions on November 21st.</tool-tip>
    <tool-tip id="tooltip-b" for="contribution-day-component-5-49" popover="manual">1 contribution on November 20th.</tool-tip>
    <tool-tip id="tooltip-c" for="contribution-day-component-0-50" popover="manual">No contributions on November 22nd.</tool-tip>`;
  assert.deepEqual(parseCalendarHtml(html), [
    { date: '2026-11-20', count: 1 },
    { date: '2026-11-21', count: 1232 },
    { date: '2026-11-22', count: 0 },
  ]);
});

test('stats cover exactly the last 365 days', () => {
  // 400 days of 1 contribution; the oldest 35 must not count
  const days = series('2026-12-09', 400, () => 1);
  const s = computeStats(days);
  assert.equal(s.total, 365);
  assert.equal(s.days, 365);
  assert.equal(s.active, 365);
  assert.equal(s.longest, 365);
});

test('finds the best day, busiest month and longest streak', () => {
  const days = series('2026-12-09', 371, (date) => {
    if (date === '2026-11-21') return 232;
    if (date >= '2026-10-01' && date <= '2026-10-10') return 3; // 10-day streak
    if (date.endsWith('-15')) return 1;
    return 0;
  });
  const s = computeStats(days);
  assert.deepEqual(s.record, { date: '2026-11-21', count: 232 });
  assert.equal(s.busiest.key, '2026-11');
  assert.equal(s.busiest.total, 233);
  assert.equal(s.longest, 10);
  assert.deepEqual(s.months.map((m) => m.key).slice(0, 2), ['2026-01', '2026-02']);
  assert.equal(s.months.at(-1).key, '2026-12');
});

test('heat window is 26 Sunday-first columns ending today', () => {
  const days = series('2026-12-09', 371, () => 2); // 2026-12-09 is a Wednesday
  const h = heatWindow(days, 26);
  assert.equal(h.columns.length, 26);
  assert.equal(new Date(toMs(h.columns[0][0].date)).getUTCDay(), 0);
  assert.equal(h.columns.at(-1).length, 4); // Sun..Wed
  assert.equal(h.columns.at(-1).at(-1).date, '2026-12-09');
  assert.equal(h.total, (25 * 7 + 4) * 2);
});

test('heat levels: zero is empty, the biggest days are brightest', () => {
  const level = heatLevels([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 200]);
  assert.equal(level(0), 0);
  assert.equal(level(1), 1);
  assert.equal(level(200), 5);
  assert.ok(level(6) > level(2));
});

test('accent colour drives the yellow and the heatmap shades', () => {
  applyAccent('#FDF551');
  assert.equal(T.yellow, '#FDF551');
  assert.equal(T.heat.at(-1), '#FDF551');
  assert.equal(T.yellowTint, 'rgba(253,245,81,0.08)');
  for (const c of T.heat) assert.match(c, /^#[0-9a-f]{6}$/i);
  // shades get brighter from quiet to busy days
  const lum = (c) => [1, 3, 5].reduce((n, i) => n + parseInt(c.slice(i, i + 2), 16), 0);
  for (let i = 1; i < T.heat.length; i++) assert.ok(lum(T.heat[i]) > lum(T.heat[i - 1]));
});

test('stack card shows the configured note and boxes each area label in the accent', () => {
  applyAccent('#FFF500');
  const svg = stackCard([{ label: 'mobile', items: ['SwiftUI', 'Combine'] }], 'many tools · always growing');
  assert.match(svg, />many tools · always growing</);
  assert.doesNotMatch(svg, /\d+ tools/);
  assert.match(svg, /<rect [^>]*stroke="#FFF500"[^>]*\/>\s*<text [^>]*fill="#FFF500"[^>]*>MOBILE<\/text>/);
});
