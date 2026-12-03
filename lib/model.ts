// Token Launch Radar — the model.
//
// Everything on the board is derived from the sealed snapshot's own figures; no protocol name is
// ever special-cased, and nothing here reads a clock or a random source, so two runs of the program
// write the same bytes.
//
// The valuation model, in one paragraph: 416 of the snapshot's 758 protocols already have a token.
// The 128 of them that report both a market cap and a TVL form the calibration set. For each of
// those, the market's own verdict is the ratio mcap / TVL. Ratios are winsorised to the calibration
// set's 5th-95th percentile band (so one 400x outlier cannot bend the board), then grouped by
// category: each category contributes its 25th percentile, median and 75th percentile ratio, shrunk
// toward the global quartiles with weight n / (n + 8), so a category with two members borrows most
// of its answer from the whole market and a category with fifteen mostly speaks for itself. A
// pre-token protocol's implied value is its own TVL times its category's median ratio, times a
// growth factor from its 7-day TVL change, times a maturity factor from how long DefiLlama has
// tracked it with no token. The 25th and 75th percentile ratios give the value interval the board
// shows beside the point estimate.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** One row of board.json: the ranked board's row, with the model's working shown. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  token_status: 'pre-token';
  category_multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  farm_steps: string[];
}

/** The dashboard's compact view of one pre-token row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  farm_steps: string[];
}

/** The dashboard's compact view of one live-token protocol (real market cap, never ranked). */
export interface LiveRow {
  name: string;
  slug: string;
  symbol: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
}

/** Everything the dashboard needs, written to data.js by main.ts. */
export interface Radar {
  as_of: string;
  floor_usd: number;
  stats: {
    protocols: number;
    pre_token: number;
    watchlist: number;
    calibration: number;
    global_median_multiple: number;
    board_tvl_usd: number;
    board_implied_usd: number;
  };
  rows: RadarRow[];
  live: LiveRow[];
}

/** Shrinkage strength: a category's own voice reaches half weight at eight calibration members. */
const SHRINK_K = 8;
/** The maturity factor's span: a brand-new listing is worth 0.85x, a five-year survivor 1.15x. */
const MATURITY_BASE = 0.85;
const MATURITY_SPAN = 0.3;
const MATURITY_DAYS = 1825;
/** How many live-token protocols the dashboard's Live view carries. */
const LIVE_ROWS = 48;

// ---------------------------------------------------------------- snapshot

/** Parse and lightly validate the sealed snapshot document. */
export function parseSnapshot(text: string): Snapshot {
  const doc = JSON.parse(text) as Snapshot;
  if (!Array.isArray(doc.protocols) || !Array.isArray(doc.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  return doc;
}

/** A protocol records a token when DefiLlama names a CoinGecko id or a symbol for it. */
const hasToken = (p: SnapshotProtocol): boolean => p.gecko_id !== null || p.symbol !== null;

/** Whole days from a YYYY-MM-DD day to the snapshot's as_of day; null when either is missing. */
function ageInDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${listedAt}T00:00:00Z`);
  const b = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** The p-quantile of an ascending array, nearest-rank: deterministic and dependency-free. */
function quantile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const at = Math.min(sortedAsc.length - 1, Math.floor(p * sortedAsc.length));
  return sortedAsc[at]!;
}

const medianOf = (values: number[]): number => quantile([...values].sort((a, b) => a - b), 0.5);

// ---------------------------------------------------------------- calibration

interface CategoryStats {
  p25: number;
  median: number;
  p75: number;
  members: number;
}

interface Calibration {
  size: number;
  global: CategoryStats;
  byCategory: Map<string, CategoryStats>;
}

/** Build the calibration set's ratio statistics from the snapshot's live-token protocols. */
function calibrate(snapshot: Snapshot): Calibration {
  const raw: number[] = [];
  const groups = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (!hasToken(p) || p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    raw.push(ratio);
    const key = p.category ?? '';
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [ratio]);
    else list.push(ratio);
  }
  raw.sort((a, b) => a - b);
  const lo = quantile(raw, 0.05);
  const hi = quantile(raw, 0.95);
  const clampRatio = (r: number): number => Math.min(hi, Math.max(lo, r));
  const winsorised = raw.map(clampRatio).sort((a, b) => a - b);
  const global: CategoryStats = {
    p25: quantile(winsorised, 0.25),
    median: quantile(winsorised, 0.5),
    p75: quantile(winsorised, 0.75),
    members: winsorised.length,
  };
  const byCategory = new Map<string, CategoryStats>();
  for (const [key, list] of groups) {
    const sorted = list.map(clampRatio).sort((a, b) => a - b);
    const n = sorted.length;
    const w = n / (n + SHRINK_K);
    byCategory.set(key, {
      p25: w * quantile(sorted, 0.25) + (1 - w) * global.p25,
      median: w * quantile(sorted, 0.5) + (1 - w) * global.median,
      p75: w * quantile(sorted, 0.75) + (1 - w) * global.p75,
      members: n,
    });
  }
  return { size: winsorised.length, global, byCategory };
}

/** The growth factor: a protocol gaining TVL is worth more than one bleeding it, saturating both ways. */
function growthMultiplier(change7d: number | null): number {
  if (change7d === null) return 1;
  const clamped = Math.min(100, Math.max(-50, change7d));
  return 1 + (clamped / 100) * 0.8;
}

/** The maturity factor: the longer a protocol has run with no token, the more a launch is worth. */
function maturityMultiplier(ageDays: number): number {
  return MATURITY_BASE + MATURITY_SPAN * (Math.min(ageDays, MATURITY_DAYS) / MATURITY_DAYS);
}

// ---------------------------------------------------------------- formatting

/** Whole dollars as a compact label: $13.82B, $250.4M, $5.01M, $940K. */
export function money(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

/** A small deterministic string hash (FNV-1a): picks template variants without any randomness. */
function hashSlug(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// ---------------------------------------------------------------- farm plans

/** The suggested working stake for a protocol of this size: sized to be noticed, not to dominate. */
function stakeTier(tvl: number): string {
  if (tvl >= 500_000_000) return '$2,000-$5,000';
  if (tvl >= 100_000_000) return '$750-$2,000';
  if (tvl >= 25_000_000) return '$250-$750';
  return '$50-$250';
}

/** What one transaction roughly costs on a chain, in the reader's terms. */
function gasNote(chain: string): string {
  if (chain === 'Ethereum') return 'budget $15-$40 per mainnet transaction in gas';
  if (chain === 'Solana') return 'fees stay under $0.05 per transaction';
  if (chain === 'Bitcoin') return 'fees run $1-$5 per transaction';
  return 'fees run $0.05-$1 per transaction';
}

/** The total fee budget over a full farming season on a chain. */
function seasonFees(chain: string): string {
  if (chain === 'Ethereum') return '$120-$300';
  if (chain === 'Solana') return 'under $5';
  if (chain === 'Bitcoin') return '$20-$60';
  return '$10-$40';
}

/** The product family a category farms like; the plan's core action follows from it. */
function archetype(category: string | null): string {
  switch (category) {
    case 'Lending':
    case 'Uncollateralized Lending':
    case 'CDP':
    case 'CDP Manager':
    case 'Collateral Markets':
      return 'lending';
    case 'Dexs':
    case 'Liquidity Manager':
      return 'dex';
    case 'Liquid Staking':
    case 'Liquid Restaking':
    case 'Restaking':
    case 'Restaked BTC':
    case 'Staking Pool':
      return 'staking';
    case 'Bridge':
    case 'Canonical Bridge':
    case 'Cross Chain Bridge':
      return 'bridge';
    case 'Yield':
    case 'Yield Aggregator':
    case 'Leveraged Farming':
    case 'Farm':
    case 'Basis Trading':
    case 'Onchain Capital Allocator':
    case 'Risk Curators':
      return 'yield';
    case 'CEX':
    case 'CeDeFi':
    case 'Crypto Card Issuer':
      return 'cex';
    case 'RWA':
      return 'rwa';
    case 'Derivatives':
    case 'Options':
    case 'Options Vault':
    case 'Interest Rate Derivatives':
    case 'Prediction Market':
      return 'derivatives';
    case 'Chain':
      return 'chain';
    default:
      return 'generic';
  }
}

/** The core weekly action for a product family, with the protocol's own figures woven in. */
function coreAction(kind: string, p: SnapshotProtocol): string {
  const tvl = money(p.tvl_usd);
  switch (kind) {
    case 'lending':
      return `Supply a blue-chip asset (ETH or a major stablecoin) on ${p.name} and borrow against it in a slow loop, keeping utilisation under 60% and rebalancing weekly; ${p.name} holds ${tvl} of TVL, so a steady two-sided position reads as real usage, not a one-off deposit.`;
    case 'dex':
      return `Add liquidity to the busiest pair on ${p.name} and route your own swaps through it twice a week; with ${tvl} of TVL in the pool set, volume history is what most DEX point systems count, not deposits alone.`;
    case 'staking':
      return `Stake through ${p.name} and hold the receipt token rather than selling it; put the receipt to work in one integrated money market so both layers of activity sit in the same wallet that holds ${tvl}-scale protocol exposure.`;
    case 'bridge':
      return `Bridge the same working funds across ${p.name}'s supported routes on a rotating schedule, one crossing per chain pair per week; consistent route usage over months is the signal bridge point programs are built to reward.`;
    case 'yield':
      return `Deposit into ${p.name}'s flagship vault or strategy and leave the position untouched between weekly checks; curators count time-weighted balances across its ${tvl} of TVL, so churn lowers the very score you are building.`;
    case 'cex':
      return `Complete verification on ${p.name}, then build a steady spot-trading rhythm of small maker orders on a schedule; a long, ordinary trading history is worth more to an exchange launch than one large deposit.`;
    case 'rwa':
      return `Mint or buy ${p.name}'s tokenised asset in the smallest lot it offers and hold it in the same wallet; complete the issuer's holder-registry steps so the position is attributable if a launch ever snapshots holders.`;
    case 'derivatives':
      return `Trade small, defined-risk positions on ${p.name} — never more than 2% of the suggested stake per trade — and keep a clean, liquidation-free record; consistency over a full season is the metric derivatives venues can actually verify.`;
    case 'chain':
      return `Bridge a working balance to ${p.chains[0] ?? 'the chain'} and use three of its native dapps every week; a chain's own launch, if one comes, rewards breadth of contracts touched more than balance size.`;
    default:
      return `Use ${p.name}'s core product the way a real user would — small, regular and spread over weeks; it holds ${tvl} of TVL, and regular usage is the only history a launch snapshot can reward.`;
  }
}

/** Build one protocol's farm plan: 5 steps, each concrete about action, cost and time. */
function farmPlan(p: SnapshotProtocol, ageDays: number | null): string[] {
  const pick = hashSlug(p.slug);
  const chain1 = p.chains[0] ?? 'Ethereum';
  const tier = stakeTier(p.tvl_usd);
  const gas = gasNote(chain1);
  const weeks = `${8 + (pick % 5) * 2}-${12 + (pick % 5) * 2} weeks`;
  const ageText =
    ageDays === null ? 'an unrecorded start date' : `${(ageDays / 365).toFixed(1)} years of DefiLlama tracking`;
  const changeText =
    p.change_7d === null
      ? 'its 7-day TVL change is unreported'
      : `its TVL moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in the last 7 days`;
  const openers = [
    `Open ${p.name} on ${chain1} and make a first deposit of ${tier}; ${gas}. A wallet with real funds and ${ageText} behind the protocol is the base every later step builds on.`,
    `Start on ${chain1}: connect a funded wallet to ${p.name} and place ${tier} into its core product; ${gas}, and the position starts ageing from day one.`,
    `Fund a wallet on ${chain1} and make your first ${p.name} deposit of ${tier} this week; ${gas}. ${p.name} has ${ageText}, so early, boring consistency is the whole strategy.`,
  ];
  const steps: string[] = [];
  steps.push(openers[pick % openers.length]!);
  steps.push(coreAction(archetype(p.category), p));
  if (p.chains.length > 1) {
    steps.push(
      `Repeat the core action on ${p.chains[1]} with half the first deposit; ${p.name} runs on ${p.chains.length} chains, and multi-chain usage is the cheapest credible signal that you are a real user rather than a one-chain farmer.`,
    );
  } else {
    steps.push(
      `Join ${p.name}'s governance cadence while the position is open: vote on every proposal and keep the same wallet visible in its community channels — launches that weight governance history can only count wallets that showed up.`,
    );
  }
  const routines = [
    `Set a weekly 20-minute routine for ${weeks}: check ${p.name}'s points or quest page, finish any new task the week it appears, and record your balance; ${changeText}, and missed weeks are the usual reason farmers fall below a snapshot cut-off.`,
    `Work ${p.name} into a fixed weekly slot of about 20 minutes for ${weeks}: one core action, one quest or points check, one balance record. Note that ${changeText} — programs tied to growth get watched most closely while TVL is moving.`,
  ];
  steps.push(routines[Math.floor(pick / 8) % routines.length]!);
  steps.push(
    `Hold the ${p.name} position until a token generation event is announced; the planned spend is the ${tier} stake (kept, not spent) plus roughly ${seasonFees(chain1)} in fees over the season. If ${p.name} has announced no launch within two quarters, withdraw and recycle the capital.`,
  );
  return steps;
}

// ---------------------------------------------------------------- the board

/** Score every pre-token protocol and lay out the ranked board plus the dashboard's data. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const calibration = calibrate(snapshot);
  const watch = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter((p) => !hasToken(p));
  const knownAges = preToken
    .map((p) => ageInDays(p.listed_at, snapshot.as_of))
    .filter((d): d is number => d !== null);
  const fallbackAge = knownAges.length > 0 ? medianOf(knownAges) : 365;

  const scored = preToken.map((p) => {
    const age = ageInDays(p.listed_at, snapshot.as_of);
    const ageUsed = age ?? fallbackAge;
    const stats = calibration.byCategory.get(p.category ?? '') ?? calibration.global;
    const gf = growthMultiplier(p.change_7d);
    const mf = maturityMultiplier(ageUsed);
    const implied = Math.max(1, Math.round(p.tvl_usd * stats.median * gf * mf));
    const low = Math.min(implied, Math.max(1, Math.round(p.tvl_usd * stats.p25 * gf * mf)));
    const high = Math.max(implied, Math.round(p.tvl_usd * stats.p75 * gf * mf));
    return { p, age, stats, gf, mf, implied, low, high };
  });
  scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  for (let i = 1; i < scored.length; i++) {
    if (scored[i]!.implied >= scored[i - 1]!.implied) {
      scored[i]!.implied = Math.max(1, scored[i - 1]!.implied - 1);
      scored[i]!.low = Math.min(scored[i]!.low, scored[i]!.implied);
    }
  }

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    watchlist: watch.has(s.p.slug),
    token_status: 'pre-token',
    category_multiple: Math.round(s.stats.median * 10_000) / 10_000,
    growth_multiplier: Math.round(s.gf * 10_000) / 10_000,
    maturity_multiplier: Math.round(s.mf * 10_000) / 10_000,
    implied_value_usd: s.implied,
    implied_low_usd: s.low,
    implied_high_usd: s.high,
    farm_steps: farmPlan(s.p, s.age),
  }));

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => hasToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      name: p.name,
      slug: p.slug,
      symbol: p.symbol,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
      change_7d: p.change_7d,
    }));

  const radar: Radar = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    stats: {
      protocols: snapshot.protocols.length,
      pre_token: preToken.length,
      watchlist: snapshot.watchlist.length,
      calibration: calibration.size,
      global_median_multiple: Math.round(calibration.global.median * 10_000) / 10_000,
      board_tvl_usd: board.reduce((n, r) => n + r.tvl_usd, 0),
      board_implied_usd: board.reduce((n, r) => n + r.implied_value_usd, 0),
    },
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      watchlist: r.watchlist,
      multiple: r.category_multiple,
      growth_multiplier: r.growth_multiplier,
      maturity_multiplier: r.maturity_multiplier,
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      farm_steps: r.farm_steps,
    })),
    live,
  };
  return { board, radar };
}

/** Why the gate would refuse this board, or null when the board is in the gate's shape. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  let allEqual = board.length > 1;
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (row.rank !== i + 1) return `row ${i} carries rank ${row.rank}, not ${i + 1}`;
    if (!slugs.has(row.slug)) return `row ${row.slug} names no protocol in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > 1e14) {
      return `row ${row.slug} carries an implied value outside the gate's range`;
    }
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    if (row.implied_value_usd !== board[0]!.implied_value_usd) allEqual = false;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${row.slug} holds ${row.farm_steps.length} farm steps`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${row.slug} holds a farm step of ${len} characters`;
    }
  }
  if (allEqual) return 'every implied value is the same: the board ranks nothing';
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  return null;
}

/** The dashboard's data file: the radar object under one window global. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
