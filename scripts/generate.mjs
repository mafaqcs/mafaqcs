#!/usr/bin/env node
// Draws the profile cards (assets/*.svg) and README.md from profile.config.json
// and the live GitHub contribution calendar. No dependencies, Node 20+.
//
//   node scripts/generate.mjs
//
// GITHUB_TOKEN is optional: it is only used for the API fallback and repo stats.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEADERS = { 'User-Agent': 'profile-cards-generator' };

// ───────────────────────────── theme ─────────────────────────────

export const T = {
  card: '#0f0f10',
  border: '#242426',
  tile: '#161618',
  tileBorder: '#2a2a2d',
  ink: '#0b0b0b',
  text: '#f4f4f5',
  soft: '#c9c9ce',
  muted: '#8b8b91',
  dim: '#5f5f65',
  bar: '#2a2a2d',
  heatText: [null, '#a1a1a6', '#d6d6da', '#f4f4f5', '#141414', '#0b0b0b'],
  sans: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif",
  mono: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
};

// The accent ("accent" in profile.config.json) drives every yellow on the page,
// including the heatmap: its hue is kept, while saturation and lightness step
// down to a dark olive for quiet days.
const hex2 = (n) => Math.round(n * 255).toString(16).padStart(2, '0');
function hsl(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${hex2(r + m)}${hex2(g + m)}${hex2(b + m)}`;
}
export function applyAccent(accent) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const h = d === 0 ? 0 : max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  const hue = (h + 360) % 360;
  Object.assign(T, {
    yellow: accent,
    yellowTint: `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},0.08)`,
    inkSoft: hsl(hue, 1, 0.12), // small text on the accent fill
    // 0 = no contributions, 1..5 = quantile buckets of the busy days
    heat: ['#18181a', hsl(hue, 0.41, 0.125), hsl(hue, 0.58, 0.196), hsl(hue, 0.79, 0.298), hsl(hue, 0.9, 0.42), accent],
  });
}
applyAccent('#FFD60A');

const W = 840; // full-width card; GitHub scales it to the README column
const PAD = 32;
const INNER = W - PAD * 2;

// ─────────────────────── text measurement ────────────────────────
// SVGs shown through <img> can't load web fonts, so they render in the
// viewer's system font. Widths are estimated from Arial/Helvetica metrics
// (per 1000 em) with a little headroom, and key labels use textLength so
// they land exactly where the layout expects.

const table = (chars, widths) => Object.fromEntries([...chars].map((c, i) => [c, widths[i]]));
const DIGITS = table('0123456789', Array(10).fill(556));
const REG = {
  ...table('abcdefghijklmnopqrstuvwxyz', [556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500]),
  ...table('ABCDEFGHIJKLMNOPQRSTUVWXYZ', [667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611]),
  ...DIGITS,
  ...table(" ,.:;-'’()/&·!?★↗+", [278, 278, 278, 278, 278, 333, 191, 222, 333, 333, 278, 667, 278, 278, 556, 800, 600, 584]),
};
const BOLD = {
  ...table('abcdefghijklmnopqrstuvwxyz', [556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500]),
  ...table('ABCDEFGHIJKLMNOPQRSTUVWXYZ', [722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611]),
  ...DIGITS,
  ...table(" ,.:;-'’()/&·!?★↗+", [278, 278, 278, 333, 333, 333, 238, 278, 333, 333, 278, 722, 278, 333, 611, 800, 600, 584]),
};

export function textWidth(str, size, bold = false) {
  const t = bold ? BOLD : REG;
  let units = 0;
  for (const ch of str.normalize('NFD').replace(/\p{M}/gu, '')) units += t[ch] ?? (/\p{Lu}/u.test(ch) ? 700 : 560);
  return (units / 1000) * size * 1.04;
}
export const monoWidth = (str, size) => [...str].length * size * 0.6;

export function wrap(str, size, maxWidth, bold = false) {
  const lines = [];
  let line = '';
  for (const word of str.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, bold) > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// ─────────────────────────── svg helpers ──────────────────────────

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 10) / 10;

// No entrance animations: some renderers snapshot an SVG at its first
// frame, and a card that fades in would show up empty there.
const CSS = `
.s{font-family:${T.sans}}.m{font-family:${T.mono}}
@media (prefers-reduced-motion:no-preference){.pulse{animation:pulse 2.4s ease-in-out infinite}}
@keyframes pulse{50%{opacity:.3}}`;

function svg(w, h, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title">
<title id="title">${esc(title)}</title>
<style>${CSS}</style>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="14" fill="${T.card}" stroke="${T.border}"/>
${body}
</svg>
`;
}

function text(x, y, str, o = {}) {
  const attrs = [
    `x="${r1(x)}"`, `y="${r1(y)}"`,
    `class="${o.mono ? 'm' : 's'}"`,
    `font-size="${o.size ?? 14}"`,
    `fill="${o.fill ?? T.text}"`,
  ];
  if (o.weight) attrs.push(`font-weight="${o.weight}"`);
  if (o.anchor) attrs.push(`text-anchor="${o.anchor}"`);
  if (o.ls) attrs.push(`letter-spacing="${o.ls}"`);
  if (o.fit) attrs.push(`textLength="${r1(o.fit)}" lengthAdjust="${o.squash ? 'spacingAndGlyphs' : 'spacing'}"`);
  return `<text ${attrs.join(' ')}>${o.raw ?? esc(str)}</text>`;
}

const rect = (x, y, w, h, o = {}) =>
  `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${o.rx ?? 8}" fill="${o.fill ?? 'none'}"${o.stroke ? ` stroke="${o.stroke}"` : ''}/>`;

/** Rounded pill with monospace label; returns { svg, width }. */
function pill(x, y, label, o = {}) {
  const size = o.size ?? 11;
  const tw = monoWidth(label, size);
  const w = tw + (o.padX ?? 12) * 2;
  const h = o.h ?? 26;
  const body =
    rect(x, y, w, h, { rx: h / 2, fill: o.fill ?? 'none', stroke: o.stroke ?? '#3a3a3e' }) +
    text(x + w / 2, y + h / 2 + size * 0.36, label, { mono: true, size, fill: o.color ?? '#d4d4d8', anchor: 'middle', weight: o.weight, fit: tw });
  return { svg: body, width: w };
}

/** Card heading on the left, small monospace note on the right. */
const heading = (title, note, raw) =>
  text(PAD, 46, title, { size: 18, weight: 700, raw }) +
  (note ? text(W - PAD, 45, note, { mono: true, size: 11, fill: T.muted, anchor: 'end' }) : '');

// ─────────────────────────── dates ───────────────────────────────

const DAY = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const toMs = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
export const toISO = (ms) => new Date(ms).toISOString().slice(0, 10);
const fmtDate = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const fmtMonth = (key) => `${MONTHS_LONG[+key.slice(5, 7) - 1]} ${key.slice(0, 4)}`;
const fmtN = (n) => n.toLocaleString('en-US');

// ─────────────────────── contribution data ───────────────────────

/** Parses the public calendar at github.com/users/<login>/contributions. */
export function parseCalendarHtml(html) {
  const dateById = new Map();
  for (const [tag] of html.matchAll(/<td\b[^>]*>/g)) {
    const date = /\bdata-date="(\d{4}-\d{2}-\d{2})"/.exec(tag)?.[1];
    const id = /\sid="([^"]+)"/.exec(tag)?.[1];
    if (date && id) dateById.set(id, date);
  }
  const days = [];
  for (const [, id, label] of html.matchAll(/<tool-tip\b[^>]*\sfor="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const date = dateById.get(id);
    if (!date) continue;
    const t = label.trim();
    const count = /^no contributions/i.test(t) ? 0 : Number(/^([\d,]+)\s+contributions?\b/i.exec(t)?.[1]?.replace(/,/g, ''));
    if (Number.isFinite(count)) days.push({ date, count });
  }
  return days.sort((a, b) => (a.date < b.date ? -1 : 1));
}

async function fromProfilePage(login) {
  const res = await fetch(`https://github.com/users/${login}/contributions`, { headers: HEADERS });
  if (!res.ok) throw new Error(`profile calendar: HTTP ${res.status}`);
  return parseCalendarHtml(await res.text());
}

async function fromGraphql(login, token) {
  const query = `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}`;
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { ...HEADERS, Authorization: `bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { login } }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`graphql: ${res.status} ${JSON.stringify(json.errors ?? json.message)}`);
  return json.data.user.contributionsCollection.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount }));
}

/**
 * The profile page is the primary source: it is exactly what visitors see,
 * private contributions included. The GraphQL API is the fallback.
 */
export async function loadCalendar(login, token) {
  const errors = [];
  for (const [name, load] of [['profile page', () => fromProfilePage(login)], ['GraphQL API', () => (token ? fromGraphql(login, token) : Promise.reject(new Error('no GITHUB_TOKEN')))]]) {
    try {
      const days = await load();
      if (days.length >= 300) return { days, source: name };
      errors.push(`${name}: only ${days.length} days parsed`);
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
    }
  }
  throw new Error(`Could not load the contribution calendar.\n  ${errors.join('\n  ')}`);
}

async function getJson(url, token) {
  try {
    const res = await fetch(url, { headers: { ...HEADERS, Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// ─────────────────────────── stats ───────────────────────────────

/** Everything the cards show, from a sorted list of { date, count }. */
export function computeStats(allDays) {
  const today = allDays.at(-1).date;
  const from = toISO(toMs(today) - 364 * DAY);
  const year = allDays.filter((d) => d.date >= from);

  let total = 0, active = 0, run = 0, longest = 0;
  let record = year[0];
  for (const d of year) {
    total += d.count;
    if (d.count > 0) active++;
    if (d.count > record.count) record = d;
    run = d.count > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }

  // last 12 calendar months, ending with the current one
  const [y, m] = [+today.slice(0, 4), +today.slice(5, 7) - 1];
  const months = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 11 + i, 1));
    return { key: d.toISOString().slice(0, 7), label: MONTHS[d.getUTCMonth()], total: 0 };
  });
  const byKey = new Map(months.map((mo) => [mo.key, mo]));
  for (const d of allDays) {
    const mo = byKey.get(d.date.slice(0, 7));
    if (mo) mo.total += d.count;
  }
  const busiest = months.reduce((a, b) => (b.total > a.total ? b : a));

  return { today, total, active, days: year.length, longest, record, months, busiest };
}

/** The last `weeks` columns of the calendar, Sunday-first like GitHub's. */
export function heatWindow(allDays, weeks = 26) {
  const today = allDays.at(-1).date;
  const counts = new Map(allDays.map((d) => [d.date, d.count]));
  const todayMs = toMs(today);
  const firstSunday = todayMs - (weeks - 1) * 7 * DAY - new Date(todayMs).getUTCDay() * DAY;
  const columns = [];
  let total = 0;
  for (let c = 0; c < weeks; c++) {
    const col = [];
    for (let r = 0; r < 7; r++) {
      const ms = firstSunday + (c * 7 + r) * DAY;
      if (ms > todayMs) break;
      const date = toISO(ms);
      const count = counts.get(date) ?? 0;
      total += count;
      col.push({ date, count, row: r });
    }
    columns.push(col);
  }
  return { columns, total };
}

/** Bucket thresholds from the busy days, so one huge day doesn't flatten the rest. */
export function heatLevels(counts) {
  const busy = counts.filter((n) => n > 0).sort((a, b) => a - b);
  const q = (p) => busy[Math.min(busy.length - 1, Math.floor(p * busy.length))] ?? 0;
  const cuts = [q(0.25), q(0.5), q(0.75), q(0.9)];
  return (n) => (n <= 0 ? 0 : 1 + cuts.filter((c) => n > c).length);
}

// ─────────────────────────── cards ───────────────────────────────

export function headerCard(cfg) {
  const mono = 64;
  const hx = PAD + mono + 24;
  const hy = 84;
  const size = 42;

  const hi = 'Hi, I’m';
  const hiW = textWidth(hi, size, true);
  const nameW = textWidth(cfg.greeting, size, true);
  const boxX = hx + hiW + 14;

  let out =
    `<g>` +
    `<rect x="${PAD + 1}" y="${PAD + 1}" width="${mono - 2}" height="${mono - 2}" rx="11" fill="none" stroke="${T.text}" stroke-width="2"/>` +
    text(PAD + mono / 2, PAD + mono / 2 + 9, cfg.monogram, { size: 24, weight: 800, anchor: 'middle', ls: 0.5 }) +
    `</g>` +
    `<g>` +
    text(hx, hy, hi, { size, weight: 800, fit: hiW, squash: true }) +
    rect(boxX, hy - 39, nameW + 22, 52, { rx: 8, fill: T.yellow }) +
    text(boxX + 11, hy, cfg.greeting, { size, weight: 800, fill: T.ink, fit: nameW, squash: true }) +
    `</g>`;

  if (cfg.badge) {
    const label = cfg.badge;
    const tw = monoWidth(label, 11);
    const bw = tw + 38;
    const bx = W - PAD - bw;
    out +=
      `<g>` +
      rect(bx, PAD, bw, 26, { rx: 13, stroke: T.yellow }) +
      `<circle class="pulse" cx="${bx + 15}" cy="${PAD + 13}" r="3.5" fill="${T.yellow}"/>` +
      text(bx + 26, PAD + 17, label, { mono: true, size: 11, fill: T.yellow, fit: tw }) +
      `</g>`;
  }

  let y = hy + 40;

  // Role line right under the name, with the part to stand out in yellow.
  if (cfg.role) {
    const hl = cfg.roleHighlight && cfg.role.includes(cfg.roleHighlight) ? cfg.roleHighlight : '';
    const [before, after] = hl ? cfg.role.split(hl) : [cfg.role, ''];
    const raw = esc(before) + (hl ? `<tspan fill="${T.yellow}">${esc(hl)}</tspan>` : '') + esc(after ?? '');
    out += text(hx, y, cfg.role, { size: 19, weight: 700, raw });
    y += 32;
  }

  const lines = wrap(cfg.tagline, 15.5, W - hx - PAD);
  out += `<g>`;
  for (const line of lines) {
    out += text(hx, y, line, { size: 15.5, fill: T.soft });
    y += 23;
  }
  out += `</g>`;

  let px = hx;
  let py = y - 4;
  out += `<g>`;
  // pills are "label" or { "label": ..., "hot": true } for a yellow one
  for (const p of cfg.pills ?? []) {
    const { label, hot } = typeof p === 'string' ? { label: p } : p;
    const w = monoWidth(label, 11) + 24;
    if (px + w > W - PAD) {
      px = hx;
      py += 34;
    }
    out += pill(px, py, label, hot ? { stroke: T.yellow, color: T.yellow, fill: T.yellowTint, weight: 700 } : {}).svg;
    px += w + 8;
  }
  out += `</g>`;

  const h = py + 26 + PAD;
  return svg(W, h, headerAlt(cfg), out);
}

const headerAlt = (cfg) => `Hi, I’m ${cfg.name}. ${cfg.role ? cfg.role + '. ' : ''}${cfg.tagline}`;

export function buttonSvg(link) {
  const label = `${link.label}  ↗`;
  const tw = textWidth(label, 14, true);
  const w = Math.ceil(tw + 40);
  const h = 38;
  const fill = link.primary ? T.yellow : T.card;
  const color = link.primary ? T.ink : T.text;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(link.label)}">
<style>${CSS}</style>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="10" fill="${fill}" stroke="${link.primary ? T.yellow : '#3a3a3e'}"/>
${text(w / 2, h / 2 + 5, label, { size: 14, weight: 700, fill: color, anchor: 'middle', fit: tw })}
</svg>
`;
}

export function statsCard(stats, stamp, since) {
  const top = 70;
  const h = 116;
  const gap = 14;
  const tw = (INNER - gap * 2) / 3;
  const tiles = [
    { value: fmtN(stats.total), label: ['contributions in', 'the last year'], hot: true },
    { value: fmtN(stats.busiest.total), label: ['busiest month,', fmtMonth(stats.busiest.key)] },
    { value: fmtN(stats.record.count), label: ['best single day,', fmtDate(stats.record.date)] },
  ];

  let out = heading('On GitHub', `redrawn every night · ${stamp}`);
  tiles.forEach((t, i) => {
    const x = PAD + i * (tw + gap);
    out +=
      `<g>` +
      rect(x, top, tw, h, { rx: 10, fill: t.hot ? T.yellow : T.tile, stroke: t.hot ? null : T.tileBorder }) +
      text(x + 20, top + 52, t.value, { size: 40, weight: 800, fill: t.hot ? T.ink : T.text, fit: textWidth(t.value, 40, true), squash: true }) +
      text(x + 20, top + 80, t.label[0], { mono: true, size: 11, fill: t.hot ? T.inkSoft : T.muted }) +
      text(x + 20, top + 96, t.label[1], { mono: true, size: 11, fill: t.hot ? T.inkSoft : T.muted }) +
      `</g>`;
  });

  const facts = [
    `longest streak ${stats.longest} days`,
    since ? `on GitHub since ${since}` : null,
  ].filter(Boolean);
  out += text(PAD, top + h + 32, facts.join('   ·   '), { mono: true, size: 11, fill: T.muted });

  const total = top + h + 54;
  return svg(W, total, `${fmtN(stats.total)} contributions in the last year. Busiest month ${fmtMonth(stats.busiest.key)} with ${fmtN(stats.busiest.total)}. Best single day ${fmtDate(stats.record.date)} with ${stats.record.count}.`, out);
}

/** Monospace text split into lines that fit `maxWidth`; "\n" forces a break. */
function wrapMono(str, size, maxWidth) {
  const maxChars = Math.floor(maxWidth / (size * 0.6));
  return str.split('\n').flatMap((part) => {
    const lines = [];
    let line = '';
    for (const word of part.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (line && next.length > maxChars) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    return line ? [...lines, line] : lines;
  });
}

/** Grid of headline numbers; the first tile is filled with the accent. */
export function impactCard(impact) {
  const tiles = impact.tiles ?? [];
  const cols = impact.columns ?? 3;
  const gap = 14;
  const top = 70;
  const tw = (INNER - gap * (cols - 1)) / cols;
  const notes = tiles.map((t) => wrapMono(t.note ?? '', 11, tw - 40));
  const th = 92 + Math.max(1, ...notes.map((n) => n.length)) * 16 + 6;

  let out = heading(impact.title ?? 'Impact', impact.subtitle);
  tiles.forEach((t, i) => {
    const x = PAD + (i % cols) * (tw + gap);
    const y = top + Math.floor(i / cols) * (th + gap);
    const hot = i === 0;
    out +=
      rect(x, y, tw, th, { rx: 10, fill: hot ? T.yellow : T.tile, stroke: hot ? null : T.tileBorder }) +
      text(x + 20, y + 52, t.value, { size: 40, weight: 800, fill: hot ? T.ink : T.text, fit: textWidth(t.value, 40, true), squash: true }) +
      text(x + 20, y + 80, t.label, { size: 15.5, weight: 700, fill: hot ? T.ink : T.text }) +
      notes[i].map((line, j) => text(x + 20, y + 102 + j * 16, line, { mono: true, size: 11, fill: hot ? T.inkSoft : T.muted })).join('');
  });

  const rows = Math.ceil(tiles.length / cols);
  const h = top + rows * th + (rows - 1) * gap + PAD;
  return svg(W, h, `${impact.title ?? 'Impact'}: ${tiles.map((t) => `${t.value} ${t.label} (${(t.note ?? '').replace(/\n/g, ' ')})`).join(', ')}.`, out);
}

/** Full-width "what I'm doing right now" card: role, company, and a few points. */
export function nowCard(now) {
  const top = PAD;
  let out =
    `<circle class="pulse" cx="${PAD + 4}" cy="${top + 8}" r="4" fill="${T.yellow}"/>` +
    text(PAD + 16, top + 12, now.eyebrow.toUpperCase(), { mono: true, size: 10.5, fill: T.muted, ls: 1.2 });

  const titleY = top + 54;
  const raw = esc(`${now.title} `) + `<tspan fill="${T.yellow}">${esc(now.company)}</tspan>`;
  out += text(PAD, titleY, `${now.title} ${now.company}`, { size: 26, weight: 800, raw });
  out += text(PAD, titleY + 28, now.subtitle, { mono: true, size: 11, fill: T.muted });

  const points = now.points ?? [];
  const gap = 14;
  const tw = (INNER - gap * (points.length - 1)) / points.length;
  const tileTop = titleY + 52;
  const lineSets = points.map((p) => wrap(p.text, 13, tw - 40));
  const th = 58 + Math.max(...lineSets.map((l) => l.length)) * 19 + 6;
  points.forEach((p, i) => {
    const x = PAD + i * (tw + gap);
    out +=
      rect(x, tileTop, tw, th, { rx: 10, fill: T.tile, stroke: T.tileBorder }) +
      text(x + 20, tileTop + 30, String(i + 1).padStart(2, '0'), { mono: true, size: 11, weight: 700, fill: T.yellow }) +
      text(x + 46, tileTop + 30, p.title, { size: 15.5, weight: 700 }) +
      lineSets[i].map((line, j) => text(x + 20, tileTop + 56 + j * 19, line, { size: 13, fill: T.soft })).join('');
  });

  const h = tileTop + th + PAD;
  return svg(W, h, `${now.title} ${now.company}. ${points.map((p) => `${p.title}: ${p.text}`).join(' ')}`, out);
}

/** Half-width card that sits next to another one in the README. */
export function linkCard({ eyebrow, title, subtitle, cta }) {
  const w = 412;
  const h = 156;
  const p = 24;
  const ctaLabel = `${cta} ↗`;
  const cw = monoWidth(ctaLabel, 11) + 24;
  const out =
    `<g>` +
    text(p, p + 14, eyebrow.toUpperCase(), { mono: true, size: 10.5, fill: T.muted, ls: 1.2 }) +
    rect(w - p - cw, p - 2, cw, 26, { rx: 13, fill: T.yellow }) +
    text(w - p - cw / 2, p + 15, ctaLabel, { mono: true, size: 11, weight: 700, fill: T.ink, anchor: 'middle', fit: monoWidth(ctaLabel, 11) }) +
    `</g>` +
    `<g>` +
    text(p, 100, title, { size: 25, weight: 800 }) +
    text(p, 126, subtitle, { mono: true, size: 11, fill: T.muted }) +
    `</g>`;
  return svg(w, h, `${title}: ${subtitle}`, out);
}

export function stackCard(groups, note = 'many tools · always growing') {
  let out = heading('What I build with', note);
  const tagW = 112; // every area label sits in a same-width accent box
  const labelW = tagW + 16;
  const chipH = 32;
  let y = 74;
  groups.forEach((g, gi) => {
    out += `<g>`;
    out +=
      rect(PAD, y, tagW, chipH, { rx: 8, fill: T.yellowTint, stroke: T.yellow }) +
      text(PAD + tagW / 2, y + 20, g.label.toUpperCase(), { mono: true, size: 10.5, weight: 700, fill: T.yellow, ls: 1.2, anchor: 'middle' });
    let x = PAD + labelW;
    for (const item of g.items) {
      const hot = g.highlight?.includes(item);
      const tw = textWidth(item, 13.5, hot);
      const cw = tw + 26;
      if (x + cw > W - PAD) {
        x = PAD + labelW;
        y += chipH + 8;
      }
      out +=
        rect(x, y, cw, chipH, { rx: 8, fill: hot ? T.yellowTint : T.tile, stroke: hot ? T.yellow : T.tileBorder }) +
        text(x + 13, y + 21, item, { size: 13.5, weight: hot ? 700 : 500, fill: hot ? T.yellow : T.text, fit: tw });
      x += cw + 8;
    }
    out += `</g>`;
    y += chipH + 14;
  });
  const h = y + 16;
  return svg(W, h, `Tech I work with: ${groups.map((g) => `${g.label}: ${g.items.join(', ')}`).join('. ')}.`, out);
}

export function heatmapCard(heat) {
  const weeks = heat.columns.length;
  const gap = 4;
  const step = (INNER + gap) / weeks;
  const cell = step - gap;
  const x0 = PAD;
  const y0 = 92;
  const level = heatLevels(heat.columns.flat().map((d) => d.count));

  let out = heading(null, 'last 6 months', `<tspan fill="${T.yellow}">${fmtN(heat.total)}</tspan> contributions in the last 6 months`);

  // month labels over the first column that starts in a new month
  let prev = null;
  let lastLabelCol = -9;
  heat.columns.forEach((col, c) => {
    const month = col[0]?.date.slice(0, 7);
    if (month && month !== prev && c - lastLabelCol >= 3 && (c > 0 || +col[0].date.slice(8) <= 7)) {
      out += text(x0 + c * step, y0 - 12, MONTHS[+month.slice(5) - 1], { mono: true, size: 10.5, fill: T.muted });
      lastLabelCol = c;
    }
    prev = month;
  });

  heat.columns.forEach((col, c) => {
    for (const d of col) {
      const x = x0 + c * step;
      const y = y0 + d.row * step;
      const lv = level(d.count);
      out += rect(x, y, cell, cell, { rx: 5, fill: T.heat[lv] });
      if (d.count > 0) {
        const label = d.count > 999 ? `${Math.round(d.count / 100) / 10}k` : String(d.count);
        out += text(x + cell / 2, y + cell / 2 + 3.6, label, { mono: true, size: 10, fill: T.heatText[lv], anchor: 'middle', weight: lv >= 4 ? 700 : 400 });
      }
    }
  });

  const fy = y0 + 7 * step - gap + 32;
  out += text(x0, fy, 'contributions per day', { mono: true, size: 10.5, fill: T.dim });
  // legend: less ■■■■■ more
  const sw = 12;
  let lx = W - PAD - monoWidth('more', 10.5);
  out += text(lx, fy, 'more', { mono: true, size: 10.5, fill: T.dim });
  lx -= 8 + 5 * (sw + 3) - 3;
  for (let i = 1; i <= 5; i++) out += rect(lx + (i - 1) * (sw + 3), fy - 10, sw, sw, { rx: 3, fill: T.heat[i] });
  out += text(lx - 8, fy, 'less', { mono: true, size: 10.5, fill: T.dim, anchor: 'end' });

  return svg(W, fy + 22, `${fmtN(heat.total)} contributions in the last 6 months, shown per day.`, out);
}

export function monthsCard(stats) {
  const months = stats.months;
  const max = Math.max(1, ...months.map((m) => m.total));
  const slot = INNER / months.length;
  const bw = Math.min(40, slot * 0.6);
  const base = 262;
  const maxH = 150;

  let out = heading('Contributions per month', 'last 12 months');
  out += `<line x1="${PAD}" y1="${base + 0.5}" x2="${W - PAD}" y2="${base + 0.5}" stroke="${T.border}"/>`;
  months.forEach((m, i) => {
    const peak = m === stats.busiest && m.total > 0;
    const bh = Math.max(3, (m.total / max) * maxH);
    const x = PAD + i * slot + (slot - bw) / 2;
    const cx = x + bw / 2;
    out += rect(x, base - bh, bw, bh, { rx: 5, fill: peak ? T.yellow : T.bar });
    out += text(cx, base - bh - 9, fmtN(m.total), { mono: true, size: 11, fill: peak ? T.yellow : T.muted, anchor: 'middle', weight: peak ? 700 : 400 });
    out += text(cx, base + 22, m.label, { mono: true, size: 10.5, fill: peak ? T.text : T.dim, anchor: 'middle' });
  });

  return svg(W, base + 44, `Contributions per month over the last 12 months. ${months.map((m) => `${m.label} ${m.total}`).join(', ')}.`, out);
}

// ─────────────────────────── README ──────────────────────────────

export function readme(cfg, stats, heat, featuredUrl) {
  const img = (file, alt, attrs = 'width="100%"') => `<img src="assets/${file}" ${attrs} alt="${esc(alt)}">`;
  const links = (cfg.links ?? []).map((l) => `  <a href="${esc(l.url)}">${img(`button-${l.id}.svg`, l.label, 'height="38"')}</a>`).join('\n');
  const side = [
    cfg.connect && `  <a href="${esc(cfg.connect.url)}">${img('card-connect.svg', `${cfg.connect.title}: ${cfg.connect.subtitle}`, 'width="49%"')}</a>`,
    cfg.featured && `  <a href="${esc(featuredUrl)}">${img('card-featured.svg', `${cfg.featured.title}: ${cfg.featured.subtitle}`, 'width="49%"')}</a>`,
  ].filter(Boolean).join('\n');

  return `<!-- Generated by scripts/generate.mjs from profile.config.json. Edit those, not this file. -->

<p align="center">
  ${img('header.svg', headerAlt(cfg))}
</p>

<p align="center">
${links}
</p>

<p align="center">
  ${img('stats.svg', `${fmtN(stats.total)} contributions in the last year`)}
</p>

<p align="center">
  ${img('heatmap.svg', `${fmtN(heat.total)} contributions in the last 6 months`)}
</p>

<p align="center">
  ${img('months.svg', 'Contributions per month, last 12 months')}
</p>
${cfg.now ? `
<p align="center">
  ${img('now.svg', `${cfg.now.title} ${cfg.now.company}. ${cfg.now.subtitle}`)}
</p>
` : ''}
${cfg.impact ? `
<p align="center">
  ${img('impact.svg', `${cfg.impact.title ?? 'Impact'}: ${cfg.impact.tiles.map((t) => `${t.value} ${t.label}`).join(', ')}`)}
</p>
` : ''}

<p align="center">
  ${img('stack.svg', `Tech I work with: ${cfg.stack.flatMap((g) => g.items).join(', ')}`)}
</p>

<p align="center">
${side}
</p>
`;
}

// ─────────────────────────── main ────────────────────────────────

async function main() {
  const cfg = JSON.parse(await readFile(path.join(ROOT, 'profile.config.json'), 'utf8'));
  if (cfg.accent) applyAccent(cfg.accent);
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';

  const { days, source } = await loadCalendar(cfg.login, token);
  const stats = computeStats(days);
  const heat = heatWindow(days, 26);
  const stamp = fmtDate(toISO(Date.now()));

  const [user, repo] = await Promise.all([
    getJson(`https://api.github.com/users/${cfg.login}`, token),
    cfg.featured ? getJson(`https://api.github.com/repos/${cfg.login}/${cfg.featured.repo}`, token) : null,
  ]);
  const since = user?.created_at?.slice(0, 4);
  const featuredUrl = repo?.html_url ?? `https://github.com/${cfg.login}/${cfg.featured?.repo ?? ''}`;

  const files = {
    'assets/header.svg': headerCard(cfg),
    'assets/stats.svg': statsCard(stats, stamp, since),
    'assets/stack.svg': stackCard(cfg.stack, cfg.stackNote),
    'assets/heatmap.svg': heatmapCard(heat),
    'assets/months.svg': monthsCard(stats),
    'README.md': readme(cfg, stats, heat, featuredUrl).replace(/\n{3,}/g, '\n\n'),
  };
  for (const link of cfg.links ?? []) files[`assets/button-${link.id}.svg`] = buttonSvg(link);
  if (cfg.impact) files['assets/impact.svg'] = impactCard(cfg.impact);
  if (cfg.now) files['assets/now.svg'] = nowCard(cfg.now);
  if (cfg.connect) files['assets/card-connect.svg'] = linkCard(cfg.connect);
  if (cfg.featured) {
    const stars = repo?.stargazers_count;
    const subtitle = stars ? `${cfg.featured.subtitle} · ★ ${stars}` : cfg.featured.subtitle;
    files['assets/card-featured.svg'] = linkCard({ ...cfg.featured, subtitle });
  }

  await mkdir(path.join(ROOT, 'assets'), { recursive: true });
  for (const [file, content] of Object.entries(files)) await writeFile(path.join(ROOT, file), content);

  console.log(`calendar from ${source}: ${days.length} days, through ${stats.today}`);
  console.log(`last year ${fmtN(stats.total)} · busiest ${fmtMonth(stats.busiest.key)} (${stats.busiest.total}) · best day ${stats.record.date} (${stats.record.count}) · 6 months ${fmtN(heat.total)}`);
  console.log(`wrote ${Object.keys(files).length} files`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
