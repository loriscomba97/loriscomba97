// Generates card.svg: the token owner's GitHub stats as a terminal window.
// Usage: GH_TOKEN=... node scripts/card.mjs   (MOCK=1 for fake local data)
import { writeFileSync } from "node:fs";

// ---------- settings ----------

const BUILDING = "Forte AI · Forte Audio";
const PROMPT_USER = "loris@forte";
// Markup and generated-site languages that would drown out the real stack.
const HIDDEN_LANGS = new Set(["HTML", "CSS", "SCSS", "Less"]);

const DAY = 86400000;
const now = new Date();
const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const iso = (d) => d.toISOString();
const ymd = (d) => d.toISOString().slice(0, 10);

// ---------- data ----------

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${process.env.GH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

async function loadData() {
  const yearAgo = new Date(today - 364 * DAY);
  const twoYearsAgo = new Date(today - 729 * DAY);

  const a = await gql(
    `query($from: DateTime!, $to: DateTime!, $pFrom: DateTime!, $pTo: DateTime!) {
      viewer {
        login
        cal: contributionsCollection(from: $from, to: $to) {
          contributionCalendar { weeks { contributionDays { date contributionCount } } }
        }
        prev: contributionsCollection(from: $pFrom, to: $pTo) {
          contributionCalendar { totalContributions }
        }
      }
    }`,
    { from: iso(yearAgo), to: iso(now), pFrom: iso(twoYearsAgo), pTo: iso(yearAgo) }
  );

  const days = a.viewer.cal.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: new Date(d.date + "T00:00:00Z"), count: d.contributionCount }))
    .filter((d) => d.date <= today);

  // Start from the first day that begins steady activity (3+ active days within 30 days),
  // so a stray old commit doesn't stretch the stats. Go rolling only when that is a year back.
  const hasHistory = a.viewer.prev.contributionCalendar.totalContributions > 0;
  const activeDays = days.filter((d) => d.count > 0);
  const first =
    activeDays.find((d) => activeDays.filter((x) => x.date >= d.date && x.date - d.date < 30 * DAY).length >= 3) ||
    activeDays[0];
  const rolling = !first || (hasHistory && first.date - yearAgo < 30 * DAY);
  const start = rolling ? yearAgo : first.date;

  const b = await gql(
    `query($from: DateTime!, $to: DateTime!) {
      viewer {
        contributionsCollection(from: $from, to: $to) {
          commitContributionsByRepository(maxRepositories: 100) {
            contributions { totalCount }
            repository { languages(first: 10, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } } }
          }
        }
      }
    }`,
    { from: iso(start), to: iso(now) }
  );

  // Merged PRs and the lines they added, a page of 100 at a time.
  const q = `author:${a.viewer.login} is:pr is:merged merged:>=${ymd(start)}`;
  let prs = 0, additions = 0, after = null;
  do {
    const p = await gql(
      `query($q: String!, $after: String) {
        search(query: $q, type: ISSUE, first: 100, after: $after) {
          issueCount
          pageInfo { hasNextPage endCursor }
          nodes { ... on PullRequest { additions } }
        }
      }`,
      { q, after }
    );
    prs = p.search.issueCount;
    additions += p.search.nodes.reduce((s, n) => s + (n.additions || 0), 0);
    after = p.search.pageInfo.hasNextPage ? p.search.pageInfo.endCursor : null;
  } while (after);

  // Languages weighted by commit count in each repo.
  const langs = {};
  const colors = {};
  for (const r of b.viewer.contributionsCollection.commitContributionsByRepository) {
    const edges = r.repository.languages.edges;
    const total = edges.reduce((s, e) => s + e.size, 0);
    if (!total) continue;
    for (const e of edges) colors[e.node.name] = e.node.color;
    for (const e of edges) langs[e.node.name] = (langs[e.node.name] || 0) + (e.size / total) * r.contributions.totalCount;
  }

  return { rolling, start, days: days.filter((d) => d.date >= start), prs, additions, langs, colors };
}

function mockData() {
  const start = new Date(today - 120 * DAY);
  const days = [];
  for (let t = start.getTime(); t <= today.getTime(); t += DAY) {
    const dow = new Date(t).getUTCDay();
    const base = dow === 0 || dow === 6 ? 2 : 30;
    days.push({ date: new Date(t), count: Math.random() < 0.2 ? 0 : Math.round(base * Math.random() * (1 + days.length / 60)) });
  }
  return {
    rolling: false, start, days, prs: 42, additions: 123456,
    langs: { Swift: 30, TypeScript: 25, HTML: 40, Python: 8 },
    colors: { Swift: "#F05138", TypeScript: "#3178c6", HTML: "#e34c26", Python: "#3572A5" },
  };
}

// ---------- stats ----------

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function stats(data) {
  const total = data.days.reduce((s, d) => s + d.count, 0);

  let longest = 0, run = 0;
  for (const d of data.days) {
    run = d.count > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }

  const peak = data.days.reduce((p, d) => (d.count > p.count ? d : p), { count: 0 });

  // Shortest run of consecutive weekdays (Mon first) that holds 75%+ of the work.
  const byDay = new Array(7).fill(0);
  for (const d of data.days) byDay[(d.date.getUTCDay() + 6) % 7] += d.count;
  let rhythm = null;
  for (let len = 1; len <= 5 && !rhythm && total; len++) {
    for (let i = 0; i + len <= 7; i++) {
      const share = byDay.slice(i, i + len).reduce((s, v) => s + v, 0) / total;
      if (share >= 0.75 && (!rhythm || share > rhythm.share)) rhythm = { from: i, to: i + len - 1, share };
    }
  }

  // Weekly totals for the sparkline, oldest first.
  const weeks = new Array(16).fill(0);
  for (const d of data.days) {
    const idx = weeks.length - 1 - Math.floor((today - d.date) / DAY / 7);
    if (idx >= 0) weeks[idx] += d.count;
  }

  const entries = Object.entries(data.langs).filter(([n]) => !HIDDEN_LANGS.has(n)).sort((a, b) => b[1] - a[1]);
  const stack = entries.slice(0, 3).map(([n]) => [n, data.colors[n]]);

  return {
    total,
    longest,
    peak,
    rhythm,
    weeks,
    stack,
    uptime: Math.round((today - data.start) / DAY),
  };
}

// ---------- rendering ----------

const C = {
  bg: "#0d1117", border: "#3d444d", text: "#f0f6fc", key: "#7d8590",
  dim: "#3d444d", green: "#3fb950", blue: "#58a6ff", spark: "#2ea043",
};
const MONO = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";
const FS = 13;
const CW = FS * 0.6; // monospace advance width
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = (n) => new Intl.NumberFormat("en-US").format(Math.round(n));
const shortDay = (d) => d.toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" });
const monthName = (d) => d.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" }).toLowerCase();
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;

function render(data) {
  const s = stats(data);
  const W = 540, PAD = 20, ROW = 22, VAL_X = PAD + 16 * CW;

  const prompt = () =>
    `<tspan fill="${C.green}">${esc(PROMPT_USER)}</tspan><tspan fill="${C.blue}"> ~</tspan><tspan fill="${C.key}"> $ </tspan>`;
  const promptLen = PROMPT_USER.length + 5;
  const cmd = data.rolling ? "git stats --last 12m" : `git stats --since ${monthName(data.start)}`;

  const rows = [
    ["building", esc(BUILDING)],
    ["uptime", plural(s.uptime, "day", "days")],
    ["contributions", fmt(s.total)],
    ["pull requests", data.prs ? `${fmt(data.prs)} merged · +${fmt(data.additions)} lines` : null],
    ["longest streak", s.longest > 1 ? plural(s.longest, "day", "days") : null],
    ["peak day", s.peak.count ? `${fmt(s.peak.count)} · ${shortDay(s.peak.date)}` : null],
    ["rhythm", s.rhythm ? `${WEEKDAYS[s.rhythm.from]}${s.rhythm.to > s.rhythm.from ? "–" + WEEKDAYS[s.rhythm.to] : "s"}, ${Math.round(s.rhythm.share * 100)}%` : null],
    ["stack", s.stack.length ? s.stack.map(([n, c]) => `<tspan fill="${c || C.text}">${esc(n)}</tspan>`).join(`<tspan fill="${C.key}"> · </tspan>`) : null],
  ].filter(([, v]) => v);

  // Timeline (ms): type the command, then reveal rows, then the idle prompt.
  const TYPE_START = 350, TYPE_STEP = 45;
  const typed = TYPE_START + cmd.length * TYPE_STEP;
  const rowAt = (i) => typed + 200 + i * 80;
  const idleAt = rowAt(rows.length) + 100;

  const coverW = cmd.length * CW + 2;
  let body = "";

  // Window chrome
  [0, 1, 2].forEach((i) => (body += `<circle cx="${PAD + 4 + i * 14}" cy="20" r="4.5" fill="${C.dim}"/>`));
  body += `<text x="${W - PAD}" y="24" text-anchor="end" font-family="${MONO}" font-size="11" fill="${C.key}">updated ${esc(shortDay(today))}</text>`;

  // Command, typed out by sliding a cover off it
  let y = 58;
  body += `<text x="${PAD}" y="${y}" font-family="${MONO}" font-size="${FS}" fill="${C.text}">${prompt()}${esc(cmd)}</text>`;
  const coverX = PAD + promptLen * CW;
  body += `<rect class="a cover" x="${coverX.toFixed(1)}" y="${y - 13}" width="${coverW.toFixed(1)}" height="18" fill="${C.bg}" style="animation:type ${cmd.length * TYPE_STEP}ms steps(${cmd.length}, end) ${TYPE_START}ms both"/>`;

  // Rows
  y += 32;
  rows.forEach(([k, v], i) => {
    body += `<g class="a" style="animation:in .35s ease ${rowAt(i)}ms both">`;
    body += `<text x="${PAD}" y="${y}" font-family="${MONO}" font-size="${FS}" fill="${C.key}">${esc(k)}</text>`;
    body += `<text x="${VAL_X.toFixed(1)}" y="${y}" font-family="${MONO}" font-size="${FS}" fill="${C.text}">${v}</text>`;
    body += `</g>`;

    if (k === "contributions") {
      const sx = VAL_X + (fmt(s.total).length + 2) * CW, H = 13, bw = 4.5, gap = 1.6;
      const max = Math.max(...s.weeks, 1);
      s.weeks.forEach((w, j) => {
        const h = w > 0 ? Math.max(2, (w / max) * H) : 1.5;
        const fill = w > 0 ? C.spark : C.dim;
        body += `<rect class="a bar" x="${(sx + j * (bw + gap)).toFixed(1)}" y="${(y + 1 - h).toFixed(1)}" width="${bw}" height="${h.toFixed(1)}" rx="0.8" fill="${fill}" style="animation:grow .5s cubic-bezier(.2,.7,.2,1) ${rowAt(i) + 120 + j * 35}ms both"/>`;
      });
    }
    y += ROW;
  });

  // Idle prompt with a blinking cursor
  y += 10;
  body += `<text class="a" x="${PAD}" y="${y}" font-family="${MONO}" font-size="${FS}" style="animation:in .01s ${idleAt}ms both">${prompt()}</text>`;
  body += `<rect class="a" x="${(PAD + promptLen * CW).toFixed(1)}" y="${y - 11}" width="${CW.toFixed(1)}" height="14" fill="${C.text}" style="animation:in .01s ${idleAt}ms both, blink 1.1s steps(1) ${idleAt}ms infinite"/>`;

  const H = y + PAD + 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`GitHub stats: ${fmt(s.total)} contributions, ${fmt(data.prs)} merged pull requests`)}">
<style>
@keyframes type { to { transform: translateX(${coverW.toFixed(1)}px) } }
@keyframes in { from { opacity: 0 } }
@keyframes grow { from { transform: scaleY(0) } }
@keyframes blink { 50% { opacity: 0 } }
.bar { transform-box: fill-box; transform-origin: 50% 100% }
@media (prefers-reduced-motion: reduce) { .a { animation: none !important } .cover { display: none } }
</style>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="${C.bg}" stroke="${C.border}"/>
${body}
</svg>
`;
}

const data = process.env.MOCK ? mockData() : await loadData();
writeFileSync("card.svg", render(data));
console.log("card.svg updated");
