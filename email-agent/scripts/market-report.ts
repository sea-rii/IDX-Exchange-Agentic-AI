// Weekly market report data from california_sold (handbook Week 11 deliverable).
//
// "This week" is the 7 days ending at the newest sale in the table, not today, because the
// MLS data is a fixed export (same idea as Weeks 5 and 7). The report compares it with the
// week before and shows the last 4 weeks.
//
// Every query is an aggregate, so none returns more than a few rows, and every query goes
// through safeQuery() (read-only, LIMIT 50 or less). Medians are worked out in SQL with
// window functions, so no query ever pulls individual sales.
import { safeQuery, type QueryFn } from "./guardrails.ts";

export interface WeekStats {
  week: number; // 0 = this week, 1 = the week before, ...
  start: string; // "2026-08-25"
  end: string; // "2026-08-31"
  sales: number;
  medianPrice: number | null;
  medianPpsf: number | null;
  avgDom: number | null;
  listToClose: number | null; // % of list price
  overAsking: number | null; // % of sales over list price
  minPrice: number | null;
  maxPrice: number | null;
}

export interface WeeklyReport {
  city: string;
  type: string | null; // PropertySubType, or null for all residential
  latest: string;
  weeks: WeekStats[]; // newest first, always 4 entries
  activeListings: number;
}

type Built = { sql: string; params: (string | number)[] };

export const WEEKS = 4;

// Sales dated after today are typos in the data (one says 2072), so they're skipped.
export function latestSaleQuery(): Built {
  return {
    sql: `SELECT DATE_FORMAT(MAX(CloseDate), '%Y-%m-%d') AS latest
FROM california_sold
WHERE PropertyType = 'Residential'
  AND CloseDate <= CURDATE()
LIMIT 1`,
    params: [],
  };
}

function soldFilter(city: string, type: string | null, latest: string) {
  const where = [
    "PropertyType = 'Residential'",
    "City = ?",
    "CloseDate > DATE_SUB(?, INTERVAL 28 DAY)",
    "CloseDate <= ?",
  ];
  const params: (string | number)[] = [city, latest, latest];
  if (type) { where.push("PropertySubType = ?"); params.push(type); }
  return { where: where.join("\n  AND "), params };
}

// One row per week: counts, averages, list-to-close and price range.
export function weeklyTotalsQuery(city: string, type: string | null, latest: string): Built {
  const f = soldFilter(city, type, latest);
  return {
    sql: `SELECT
  FLOOR(DATEDIFF(?, CloseDate) / 7) AS week,
  COUNT(*) AS sales,
  ROUND(AVG(DaysOnMarket), 1) AS avg_dom,
  ROUND(AVG(CASE WHEN ClosePrice / NULLIF(ListPrice, 0) BETWEEN 0.5 AND 2
                 THEN ClosePrice / ListPrice END) * 100, 1) AS list_to_close,
  ROUND(AVG(CASE WHEN ClosePrice / NULLIF(ListPrice, 0) BETWEEN 0.5 AND 2
                 THEN ClosePrice > ListPrice END) * 100, 1) AS over_asking,
  MIN(NULLIF(ClosePrice, 0)) AS min_price,
  MAX(ClosePrice) AS max_price
FROM california_sold
WHERE ${f.where}
GROUP BY week
ORDER BY week
LIMIT ${WEEKS}`,
    params: [latest, ...f.params],
  };
}

// Median close price and median price per sqft per week. Each sale is numbered within its
// week; the median is the middle one (or the average of the middle two).
export function weeklyMediansQuery(city: string, type: string | null, latest: string): Built {
  const f = soldFilter(city, type, latest);
  const median = (col: string) => `
  SELECT week, AVG(${col}) AS value FROM (
    SELECT week, ${col},
      ROW_NUMBER() OVER (PARTITION BY week ORDER BY ${col}) AS rn,
      COUNT(*) OVER (PARTITION BY week) AS n
    FROM sold WHERE ${col} IS NOT NULL
  ) ranked
  WHERE rn IN (FLOOR((n + 1) / 2), CEIL((n + 1) / 2))
  GROUP BY week`;
  return {
    sql: `WITH sold AS (
  SELECT
    FLOOR(DATEDIFF(?, CloseDate) / 7) AS week,
    NULLIF(ClosePrice, 0) AS price,
    ClosePrice / NULLIF(LivingArea, 0) AS ppsf
  FROM california_sold
  WHERE ${f.where}
)
SELECT p.week, p.value AS median_price, s.value AS median_ppsf
FROM (${median("price")}
) p
LEFT JOIN (${median("ppsf")}
) s ON s.week = p.week
ORDER BY p.week
LIMIT ${WEEKS}`,
    params: [latest, ...f.params],
  };
}

export function activeCountQuery(city: string, type: string | null): Built {
  return {
    sql: `SELECT COUNT(*) AS total FROM rets_property WHERE L_City = ?${type ? " AND L_Type_ = ?" : ""} LIMIT 1`,
    params: type ? [city, type] : [city],
  };
}

const n = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function getLatestSaleDate(query: QueryFn): Promise<string | null> {
  const q = latestSaleQuery();
  const [row] = await safeQuery(query)<{ latest: string | null }>(q.sql, q.params);
  return row?.latest ?? null;
}

export async function buildWeeklyReport(
  area: { city: string; type?: string | null },
  query: QueryFn,
): Promise<WeeklyReport | null> {
  const db = safeQuery(query);
  const latest = await getLatestSaleDate(query);
  if (!latest) return null;
  const type = area.type ?? null;

  const t = weeklyTotalsQuery(area.city, type, latest);
  const m = weeklyMediansQuery(area.city, type, latest);
  const a = activeCountQuery(area.city, type);
  const [totals, medians, [active]] = await Promise.all([
    db<Record<string, unknown>>(t.sql, t.params),
    db<Record<string, unknown>>(m.sql, m.params),
    db<{ total: number | string }>(a.sql, a.params),
  ]);

  const weeks: WeekStats[] = Array.from({ length: WEEKS }, (_, w) => {
    const row = totals.find((r) => Number(r.week) === w);
    const med = medians.find((r) => Number(r.week) === w);
    return {
      week: w,
      start: addDays(latest, -7 * w - 6),
      end: addDays(latest, -7 * w),
      sales: row ? Number(row.sales) : 0,
      medianPrice: n(med?.median_price),
      medianPpsf: n(med?.median_ppsf),
      avgDom: n(row?.avg_dom),
      listToClose: n(row?.list_to_close),
      overAsking: n(row?.over_asking),
      minPrice: n(row?.min_price),
      maxPrice: n(row?.max_price),
    };
  });

  return { city: area.city, type, latest, weeks, activeListings: Number(active?.total ?? 0) };
}

// ---------- Comps for one listing (property summary email) ----------

export interface Comps {
  count: number;
  medianPpsf: number | null;
  from: string;
  to: string;
}

// Same city and home type, size within 20%, closed in the 6 months before the newest sale.
// Only the 50 most recent sales are used.
export function compsQuery(city: string, type: string | null, sqft: number, latest: string): Built {
  const where = [
    "PropertyType = 'Residential'",
    "City = ?",
    "LivingArea BETWEEN ? AND ?",
    "ClosePrice > 0",
    "CloseDate > DATE_SUB(?, INTERVAL 6 MONTH)",
    "CloseDate <= ?",
  ];
  const params: (string | number)[] = [city, Math.round(sqft * 0.8), Math.round(sqft * 1.2), latest, latest];
  if (type) { where.push("PropertySubType = ?"); params.push(type); }
  return {
    sql: `SELECT ClosePrice / LivingArea AS ppsf
FROM california_sold
WHERE ${where.join("\n  AND ")}
ORDER BY CloseDate DESC
LIMIT 50`,
    params,
  };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export async function getComps(
  listing: { city: string; type: string | null; sqft: number },
  query: QueryFn,
): Promise<Comps | null> {
  const latest = await getLatestSaleDate(query);
  if (!latest || !(listing.sqft > 0)) return null;
  const q = compsQuery(listing.city, listing.type, listing.sqft, latest);
  const rows = await safeQuery(query)<{ ppsf: number | string }>(q.sql, q.params);
  const values = rows.map((r) => Number(r.ppsf)).filter((v) => Number.isFinite(v) && v > 0);
  return { count: values.length, medianPpsf: median(values), from: addDays(latest, -182), to: latest };
}