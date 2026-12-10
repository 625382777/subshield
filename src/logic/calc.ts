import { convertAmount } from '../data/currencies.ts';
import type { BillingCycle, CategoryId, CurrencyCode, Subscription } from '../types.ts';

/** Returns local YYYY-MM-DD without UTC midnight drift. */
export function todayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseIso(iso: string): { y: number; m: number; d: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return { y: 2026, m: 1, d: 1 };
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function daysInMonth(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

export function toIso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function addDays(iso: string, days: number): string {
  const { y, m, d } = parseIso(iso);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Adds months while clamping month-end days (e.g. Jan 31 + 1m -> Feb 28/29). */
export function addMonthsClamped(iso: string, months: number): string {
  const { y, m, d } = parseIso(iso);
  const zeroBased = (m - 1) + months;
  const ny = y + Math.floor(zeroBased / 12);
  const nm = ((zeroBased % 12) + 12) % 12 + 1;
  const maxD = daysInMonth(ny, nm);
  return toIso(ny, nm, Math.min(d, maxD));
}

export function addCycle(iso: string, cycle: BillingCycle): string {
  switch (cycle) {
    case 'weekly':
      return addDays(iso, 7);
    case 'biweekly':
      return addDays(iso, 14);
    case 'monthly':
      return addMonthsClamped(iso, 1);
    case 'quarterly':
      return addMonthsClamped(iso, 3);
    case 'semiannual':
      return addMonthsClamped(iso, 6);
    case 'yearly':
      return addMonthsClamped(iso, 12);
  }
}

export function daysUntil(targetIso: string, fromIso: string): number {
  const a = parseIso(fromIso);
  const b = parseIso(targetIso);
  const ms = Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d);
  return Math.round(ms / 86_400_000);
}

/**
 * Advances a subscription's renewal date cleanly past `fromIso` if its saved anchor date is in the past.
 * For active free trials with a `trialEndDate`, returns the trial end date directly until it passes.
 */
export function effectiveDueDate(sub: Subscription, fromIso: string): string {
  if (sub.isTrial && sub.trialEndDate) {
    return sub.trialEndDate;
  }
  let cur = sub.nextDate;
  let guard = 0;
  while (cur < fromIso && guard < 400) {
    const nxt = addCycle(cur, sub.cycle);
    if (nxt <= cur) break;
    cur = nxt;
    guard++;
  }
  return cur;
}

export function yearlyEquivalent(sub: Subscription, baseCurrency: CurrencyCode): number {
  const converted = convertAmount(sub.price, sub.currency, baseCurrency);
  switch (sub.cycle) {
    case 'weekly':
      return converted * 52;
    case 'biweekly':
      return converted * 26;
    case 'monthly':
      return converted * 12;
    case 'quarterly':
      return converted * 4;
    case 'semiannual':
      return converted * 2;
    case 'yearly':
      return converted;
  }
}

export function monthlyEquivalent(sub: Subscription, baseCurrency: CurrencyCode): number {
  return yearlyEquivalent(sub, baseCurrency) / 12;
}

export interface TotalsSummary {
  activeCount: number;
  monthlyTotal: number;
  yearlyTotal: number;
  dailyTotal: number;
  trialCount: number;
  cancelledCount: number;
  savedMonthly: number;
  savedYearly: number;
}

export function totalsSummary(subs: readonly Subscription[], baseCurrency: CurrencyCode): TotalsSummary {
  let activeCount = 0;
  let monthlyTotal = 0;
  let yearlyTotal = 0;
  let trialCount = 0;
  let cancelledCount = 0;
  let savedMonthly = 0;
  let savedYearly = 0;

  for (const s of subs) {
    if (s.status === 'active') {
      activeCount++;
      monthlyTotal += monthlyEquivalent(s, baseCurrency);
      yearlyTotal += yearlyEquivalent(s, baseCurrency);
      if (s.isTrial) trialCount++;
    } else {
      cancelledCount++;
      savedMonthly += monthlyEquivalent(s, baseCurrency);
      savedYearly += yearlyEquivalent(s, baseCurrency);
    }
  }

  return {
    activeCount,
    monthlyTotal,
    yearlyTotal,
    dailyTotal: yearlyTotal / 365,
    trialCount,
    cancelledCount,
    savedMonthly,
    savedYearly
  };
}

export interface UpcomingItem {
  sub: Subscription;
  dueDate: string;
  daysLeft: number;
}

export function upcomingRenewals(
  subs: readonly Subscription[],
  fromIso: string,
  windowDays = 30
): UpcomingItem[] {
  const out: UpcomingItem[] = [];
  for (const s of subs) {
    if (s.status !== 'active') continue;
    const due = effectiveDueDate(s, fromIso);
    const left = daysUntil(due, fromIso);
    if (left >= 0 && left <= windowDays) {
      out.push({ sub: s, dueDate: due, daysLeft: left });
    }
  }
  out.sort((a, b) => a.daysLeft - b.daysLeft || a.sub.name.localeCompare(b.sub.name));
  return out;
}

export function trialAlerts(subs: readonly Subscription[], fromIso: string): UpcomingItem[] {
  const out: UpcomingItem[] = [];
  for (const s of subs) {
    if (s.status !== 'active' || !s.isTrial) continue;
    const due = effectiveDueDate(s, fromIso);
    const left = daysUntil(due, fromIso);
    out.push({ sub: s, dueDate: due, daysLeft: left });
  }
  out.sort((a, b) => a.daysLeft - b.daysLeft || a.sub.name.localeCompare(b.sub.name));
  return out;
}

export interface CategorySlice {
  category: CategoryId;
  monthly: number;
  pct: number;
  count: number;
}

export function categoryBreakdown(subs: readonly Subscription[], baseCurrency: CurrencyCode): CategorySlice[] {
  const map = new Map<CategoryId, { monthly: number; count: number }>();
  let total = 0;
  for (const s of subs) {
    if (s.status !== 'active') continue;
    const m = monthlyEquivalent(s, baseCurrency);
    total += m;
    const cur = map.get(s.category) ?? { monthly: 0, count: 0 };
    cur.monthly += m;
    cur.count += 1;
    map.set(s.category, cur);
  }
  const out: CategorySlice[] = [];
  for (const [category, v] of map.entries()) {
    out.push({
      category,
      monthly: v.monthly,
      pct: total > 0 ? Math.round((v.monthly / total) * 100) : 0,
      count: v.count
    });
  }
  out.sort((a, b) => b.monthly - a.monthly);
  return out;
}

export interface ForecastMonth {
  ym: string;
  year: number;
  monthIndex: number;
  total: number;
}

/**
 * Simulates real scheduled cash outflow over the next 12 calendar months
 * starting from `fromIso`'s month so annual/quarterly spikes show in their exact months.
 */
export function monthlyForecast12(
  subs: readonly Subscription[],
  baseCurrency: CurrencyCode,
  fromIso: string
): ForecastMonth[] {
  const start = parseIso(fromIso);
  const months: ForecastMonth[] = [];
  const totalsByYm = new Map<string, number>();

  for (let i = 0; i < 12; i++) {
    const totalMonths = (start.m - 1) + i;
    const y = start.y + Math.floor(totalMonths / 12);
    const m = (totalMonths % 12) + 1;
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    months.push({ ym, year: y, monthIndex: m, total: 0 });
    totalsByYm.set(ym, 0);
  }

  const endYm = months[months.length - 1].ym;
  for (const s of subs) {
    if (s.status !== 'active') continue;
    const charge = convertAmount(s.price, s.currency, baseCurrency);
    let cur = effectiveDueDate(s, fromIso);
    let guard = 0;
    while (guard < 80) {
      const ym = cur.slice(0, 7);
      if (ym > endYm) break;
      if (totalsByYm.has(ym)) {
        totalsByYm.set(ym, (totalsByYm.get(ym) ?? 0) + charge);
      }
      const nxt = addCycle(cur, s.cycle);
      if (nxt <= cur) break;
      cur = nxt;
      guard++;
    }
  }

  for (const m of months) {
    m.total = totalsByYm.get(m.ym) ?? 0;
  }
  return months;
}

function csvCell(v: string | number | boolean | undefined): string {
  const s = v === undefined ? '' : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildCsv(subs: readonly Subscription[]): string {
  const header = ['id', 'name', 'category', 'status', 'price', 'currency', 'cycle', 'nextDate', 'isTrial', 'trialEndDate', 'cancelledAt', 'notes'];
  const lines = [header.join(',')];
  for (const s of subs) {
    lines.push(
      [
        csvCell(s.id),
        csvCell(s.name),
        csvCell(s.category),
        csvCell(s.status),
        csvCell(s.price),
        csvCell(s.currency),
        csvCell(s.cycle),
        csvCell(s.nextDate),
        csvCell(s.isTrial),
        csvCell(s.trialEndDate),
        csvCell(s.cancelledAt),
        csvCell(s.notes)
      ].join(',')
    );
  }
  return lines.join('\n') + '\n';
}

function icsEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

export function buildIcs(subs: readonly Subscription[], fromIso: string): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//LuckStone Interactive//SubShield//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH'
  ];
  for (const s of subs) {
    if (s.status !== 'active') continue;
    const due = effectiveDueDate(s, fromIso);
    const dt = due.replace(/-/g, '');
    const nxt = addDays(due, 1).replace(/-/g, '');
    const kind = s.isTrial ? 'Trial Ends' : 'Renewal';
    const summary = `${s.name} — ${kind} (${s.price} ${s.currency})`;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${s.id}@subshield.luckstone.app`,
      `DTSTART;VALUE=DATE:${dt}`,
      `DTEND;VALUE=DATE:${nxt}`,
      `SUMMARY:${icsEscape(summary)}`,
      `DESCRIPTION:${icsEscape(s.cancelHintEn || 'Check before renewal in SubShield.')}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${icsEscape(summary)}`,
      'TRIGGER:-P1D',
      'END:VALARM',
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export interface OverlapGroup {
  category: CategoryId;
  count: number;
  monthlySum: number;
  yearlyPotentialSave: number;
  names: string[];
}

export interface HealthReport {
  score: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D';
  overlaps: OverlapGroup[];
  urgentTrials: number;
  overBudget: boolean;
}

/**
 * Evaluates subscription portfolio hygiene (0-100): penalizes overlapping paid services
 * in the same category, urgent expiring trials <=3 days away, and over-budget spending;
 * rewards cancelling unused plans.
 */
export function analyzeSubscriptionHealth(
  subs: readonly Subscription[],
  baseCurrency: CurrencyCode,
  monthlyBudget: number | null,
  fromIso: string
): HealthReport {
  const active = subs.filter((s) => s.status === 'active');
  const sum = totalsSummary(subs, baseCurrency);
  const byCat = new Map<CategoryId, { names: string[]; monthlies: number[]; yearlies: number[] }>();

  let urgentTrials = 0;
  for (const s of active) {
    const m = monthlyEquivalent(s, baseCurrency);
    const y = yearlyEquivalent(s, baseCurrency);
    const grp = byCat.get(s.category) ?? { names: [], monthlies: [], yearlies: [] };
    grp.names.push(s.name);
    grp.monthlies.push(m);
    grp.yearlies.push(y);
    byCat.set(s.category, grp);

    if (s.isTrial) {
      const due = effectiveDueDate(s, fromIso);
      const left = daysUntil(due, fromIso);
      if (left <= 3) urgentTrials++;
    }
  }

  const overlaps: OverlapGroup[] = [];
  for (const [category, grp] of byCat.entries()) {
    if (grp.names.length >= 2) {
      const monthlySum = grp.monthlies.reduce((a, b) => a + b, 0);
      const minYearly = Math.min(...grp.yearlies);
      overlaps.push({
        category,
        count: grp.names.length,
        monthlySum,
        yearlyPotentialSave: minYearly,
        names: grp.names
      });
    }
  }
  overlaps.sort((a, b) => b.yearlyPotentialSave - a.yearlyPotentialSave);

  const overBudget = Boolean(monthlyBudget && monthlyBudget > 0 && sum.monthlyTotal > monthlyBudget);
  let score = 96;
  score -= overlaps.length * 10;
  score -= urgentTrials * 8;
  if (overBudget) score -= 18;
  if (active.length >= 8) score -= 8;
  score += Math.min(12, sum.cancelledCount * 4);
  score = Math.max(20, Math.min(100, Math.round(score)));

  const grade: HealthReport['grade'] =
    score >= 95 ? 'A+' : score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D';

  return { score, grade, overlaps, urgentTrials, overBudget };
}

export interface SavingsBadge {
  id: 'first_cut' | 'club_100' | 'trial_defender' | 'legend_500';
  emoji: string;
  en: string;
  zh: string;
  unlocked: boolean;
}

export function savingsBadges(summary: TotalsSummary, subs: readonly Subscription[]): SavingsBadge[] {
  const cancelledTrials = subs.filter((s) => s.status === 'cancelled' && s.isTrial).length;
  return [
    {
      id: 'first_cut',
      emoji: '✂️',
      en: 'First Cut',
      zh: '首刀止损',
      unlocked: summary.cancelledCount >= 1
    },
    {
      id: 'club_100',
      emoji: '💵',
      en: '$100/yr Saver',
      zh: '年省百元党',
      unlocked: summary.savedYearly >= 100
    },
    {
      id: 'trial_defender',
      emoji: '🛡️',
      en: 'Trial Escaper',
      zh: '试用逃生专家',
      unlocked: cancelledTrials >= 1 || summary.cancelledCount >= 2
    },
    {
      id: 'legend_500',
      emoji: '🏆',
      en: '$500+ Legend',
      zh: '年省五百大神',
      unlocked: summary.savedYearly >= 500
    }
  ];
}
