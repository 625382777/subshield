// Unit tests for SubShield date math, currency conversions, forecast & presets integrity.
// Run: node scripts/selftest.ts
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertAmount, formatMoney } from '../src/data/currencies.ts';
import {
  addCycle,
  addMonthsClamped,
  analyzeSubscriptionHealth,
  buildCsv,
  buildIcs,
  categoryBreakdown,
  daysUntil,
  effectiveDueDate,
  monthlyEquivalent,
  monthlyForecast12,
  savingsBadges,
  totalsSummary,
  trialAlerts,
  upcomingRenewals,
  yearlyEquivalent
} from '../src/logic/calc.ts';
import type { PresetService, Subscription } from '../src/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(cond: boolean, msg: string) {
  if (cond) console.log('PASS ' + msg);
  else {
    failures++;
    console.log('FAIL ' + msg);
  }
}

// 1. Presets dataset integrity
const presets: PresetService[] = JSON.parse(readFileSync(join(root, 'src/data/presets.json'), 'utf8'));
check(presets.length === 120, `exactly 120 presets (got ${presets.length})`);
check(new Set(presets.map((p) => p.id)).size === 120, 'all preset ids unique');
check(
  presets.every((p) => p.name && p.zh && p.emoji && p.color.startsWith('#') && p.defaultPrice > 0),
  'all presets have bilingual labels, emoji, color, positive defaultPrice'
);

// 2. Month-end date clamping & cycles
check(addMonthsClamped('2026-01-31', 1) === '2026-02-28', 'Jan 31 + 1m clamps to Feb 28 (non-leap)');
check(addMonthsClamped('2024-01-31', 1) === '2024-02-29', 'Jan 31 + 1m clamps to Feb 29 (leap)');
check(addCycle('2026-12-01', 'weekly') === '2026-12-08', 'weekly cycle adds 7 days');
check(addCycle('2026-12-01', 'biweekly') === '2026-12-15', 'biweekly cycle adds 14 days');
check(addCycle('2026-12-01', 'quarterly') === '2027-03-01', 'quarterly cycle adds 3 months');
check(addCycle('2026-12-01', 'semiannual') === '2027-06-01', 'semiannual cycle adds 6 months');
check(daysUntil('2026-12-15', '2026-12-10') === 5, 'daysUntil computes exact calendar day diff');

// 3. Past-due date auto-advances
const staleMonthly: Subscription = {
  id: 's1',
  name: 'Netflix',
  category: 'streaming',
  emoji: '🎬',
  color: '#e50914',
  price: 15,
  currency: 'USD',
  cycle: 'monthly',
  nextDate: '2026-10-05',
  isTrial: false,
  status: 'active'
};
check(effectiveDueDate(staleMonthly, '2026-12-10') === '2027-01-05', 'past-due monthly advances cleanly to next due date');

// 4. Cycles + Currency conversion math
const weeklySub: Subscription = {
  id: 'w1',
  name: 'Meal Box',
  category: 'shopping_delivery',
  emoji: '🥗',
  color: '#16a34a',
  price: 50,
  currency: 'USD',
  cycle: 'weekly',
  nextDate: '2026-12-12',
  isTrial: false,
  status: 'active'
};
check(Math.round(yearlyEquivalent(weeklySub, 'USD')) === 2600, 'weekly $50 -> $2600/yr');
check(Math.abs(monthlyEquivalent(weeklySub, 'USD') - 2600 / 12) < 0.01, 'weekly monthlyEquivalent accurate');

const hkdSub: Subscription = {
  id: 'h1',
  name: 'iCloud+',
  category: 'cloud_dev',
  emoji: '☁️',
  color: '#007aff',
  price: 100,
  currency: 'HKD',
  cycle: 'monthly',
  nextDate: '2026-12-18',
  isTrial: false,
  status: 'active'
};
check(Math.abs(convertAmount(100, 'HKD', 'USD') - 12.8) < 0.01, 'HKD 100 converts to USD 12.80');
check(formatMoney(1234.5, 'USD') === '$1,234.50', 'USD formatting with commas');
check(formatMoney(1500, 'JPY') === '¥1,500', 'JPY formatting with zero decimals');

// 5. Totals, trials, upcoming, category breakdown, 12-month forecast & exports
const annualSub: Subscription = {
  id: 'a1',
  name: 'Amazon Prime',
  category: 'shopping_delivery',
  emoji: '📦',
  color: '#ff9900',
  price: 120,
  currency: 'USD',
  cycle: 'yearly',
  nextDate: '2027-03-10',
  isTrial: false,
  status: 'active'
};
const trialSub: Subscription = {
  id: 't1',
  name: 'Adobe CC',
  category: 'ai_work',
  emoji: '🖌️',
  color: '#ff0000',
  price: 60,
  currency: 'USD',
  cycle: 'monthly',
  nextDate: '2026-12-12',
  isTrial: true,
  trialEndDate: '2026-12-12',
  status: 'active'
};
const cancelledSub: Subscription = {
  id: 'c1',
  name: 'Old Gym',
  category: 'fitness_health',
  emoji: '🏋️',
  color: '#0284c7',
  price: 40,
  currency: 'USD',
  cycle: 'monthly',
  nextDate: '2026-11-01',
  isTrial: false,
  status: 'cancelled',
  cancelledAt: '2026-11-01'
};

const allSubs = [staleMonthly, annualSub, trialSub, cancelledSub];
const tot = totalsSummary(allSubs, 'USD');
check(tot.activeCount === 3 && tot.cancelledCount === 1 && tot.trialCount === 1, 'totals counts active/cancelled/trial');
check(Math.abs(tot.monthlyTotal - (15 + 10 + 60)) < 0.01, 'active monthly total = $85');
check(Math.abs(tot.savedYearly - 480) < 0.01, 'cancelled savings = $480/yr');

const up = upcomingRenewals(allSubs, '2026-12-10', 30);
check(up.length === 2 && up[0].sub.id === 't1' && up[0].daysLeft === 2, 'upcoming sorted by soonest with trial first');
const tr = trialAlerts(allSubs, '2026-12-10');
check(tr.length === 1 && tr[0].sub.id === 't1', 'trialAlerts isolates active trials');

const slices = categoryBreakdown(allSubs, 'USD');
check(slices.length === 3 && slices[0].category === 'ai_work', 'categoryBreakdown ranks largest category first');

const fc = monthlyForecast12([annualSub], 'USD', '2026-12-10');
check(fc.length === 12, 'forecast returns 12 months');
const mar = fc.find((m) => m.ym === '2027-03');
const dec = fc.find((m) => m.ym === '2026-12');
check(mar?.total === 120 && dec?.total === 0, 'annual $120 bill lands only in 2027-03');

const csv = buildCsv(allSubs);
check(csv.includes('id,name,category,status') && csv.includes('Adobe CC'), 'CSV includes header and rows');
const ics = buildIcs(allSubs, '2026-12-10');
check(ics.includes('BEGIN:VCALENDAR') && ics.includes('TRIGGER:-P1D') && !ics.includes('Old Gym'), 'ICS exports active events with alarm only');

// 6. v1.1 Health Score, Overlap Detector & Savings Challenge Badges
const dupStream: Subscription[] = [
  ...allSubs,
  { ...staleMonthly, id: 'dup1', name: 'Netflix Dup', category: 'streaming', price: 15, status: 'active' },
  { ...staleMonthly, id: 'dup2', name: 'Disney+', category: 'streaming', price: 12, status: 'active' }
];
const hDup = analyzeSubscriptionHealth(dupStream, 'USD', 80, '2026-12-10');
check(hDup.overlaps.length === 1 && hDup.overlaps[0].category === 'streaming', 'detects duplicate category overlap');
check(hDup.overlaps[0].yearlyPotentialSave === 144, 'estimates minimum overlap savings ($144/yr)');
check(hDup.overBudget && hDup.urgentTrials === 1 && hDup.score < 90, 'health score reflects over-budget, trials & overlaps');
const hClean = analyzeSubscriptionHealth([cancelledSub], 'USD', 200, '2026-12-10');
check(hClean.score >= 95 && hClean.grade === 'A+', 'clean/saved portfolio scores A+');
const badges = savingsBadges(tot, allSubs);
check(badges.filter((b) => b.unlocked).length === 2, 'unlocks First Cut & $100/yr Saver badges for $480 cancelled savings');

console.log(failures === 0 ? 'ALL_SELFTESTS_PASSED' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
