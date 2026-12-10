import { Preferences } from '@capacitor/preferences';
import { isCurrencyCode } from './data/currencies.ts';
import type { BillingCycle, CategoryId, CurrencyCode, Lang, Subscription } from './types.ts';

export interface SaveState {
  lang: Lang;
  baseCurrency: CurrencyCode;
  monthlyBudget: number | null;
  savingsGoalYearly: number;
  isPro: boolean;
  subscriptions: Subscription[];
}

const SAVE_KEY = 'subshield_v1';

const CYCLES = new Set<BillingCycle>(['weekly', 'biweekly', 'monthly', 'quarterly', 'semiannual', 'yearly']);
const CATS = new Set<CategoryId>([
  'streaming',
  'ai_work',
  'cloud_dev',
  'music_news',
  'gaming',
  'fitness_health',
  'shopping_delivery',
  'bills_utilities'
]);

export function defaultState(): SaveState {
  const navLang = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return {
    lang: navLang.toLowerCase().startsWith('zh') ? 'zh' : 'en',
    baseCurrency: 'USD',
    monthlyBudget: null,
    savingsGoalYearly: 300,
    isPro: false,
    subscriptions: []
  };
}

function sanitizeSub(raw: unknown): Subscription | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Partial<Subscription>;
  if (typeof s.id !== 'string' || !s.id || typeof s.name !== 'string' || !s.name.trim()) return null;
  const price = Number(s.price);
  if (!Number.isFinite(price) || price < 0) return null;
  if (typeof s.nextDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.nextDate)) return null;
  return {
    id: s.id,
    name: s.name.trim(),
    ...(typeof s.zhName === 'string' && s.zhName.trim() ? { zhName: s.zhName.trim() } : {}),
    category: CATS.has(s.category as CategoryId) ? (s.category as CategoryId) : 'bills_utilities',
    emoji: typeof s.emoji === 'string' && s.emoji ? s.emoji : '🛡️',
    color: typeof s.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(s.color) ? s.color : '#2563eb',
    price,
    currency: isCurrencyCode(s.currency) ? s.currency : 'USD',
    cycle: CYCLES.has(s.cycle as BillingCycle) ? (s.cycle as BillingCycle) : 'monthly',
    nextDate: s.nextDate,
    isTrial: Boolean(s.isTrial),
    ...(typeof s.trialEndDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.trialEndDate)
      ? { trialEndDate: s.trialEndDate }
      : {}),
    status: s.status === 'cancelled' ? 'cancelled' : 'active',
    ...(typeof s.cancelledAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.cancelledAt)
      ? { cancelledAt: s.cancelledAt }
      : {}),
    ...(typeof s.notes === 'string' && s.notes.trim() ? { notes: s.notes.trim() } : {}),
    ...(typeof s.cancelHintEn === 'string' && s.cancelHintEn.trim() ? { cancelHintEn: s.cancelHintEn.trim() } : {}),
    ...(typeof s.cancelHintZh === 'string' && s.cancelHintZh.trim() ? { cancelHintZh: s.cancelHintZh.trim() } : {})
  };
}

function sanitize(raw: unknown): SaveState {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<SaveState>;
  const budget = typeof r.monthlyBudget === 'number' && r.monthlyBudget > 0 ? r.monthlyBudget : null;
  const goal = typeof r.savingsGoalYearly === 'number' && r.savingsGoalYearly > 0 ? Math.round(r.savingsGoalYearly) : 300;
  return {
    lang: r.lang === 'zh' || r.lang === 'en' ? r.lang : base.lang,
    baseCurrency: isCurrencyCode(r.baseCurrency) ? r.baseCurrency : base.baseCurrency,
    monthlyBudget: budget,
    savingsGoalYearly: goal,
    isPro: Boolean(r.isPro),
    subscriptions: Array.isArray(r.subscriptions)
      ? r.subscriptions.map(sanitizeSub).filter((x): x is Subscription => x !== null)
      : []
  };
}

export async function loadState(): Promise<SaveState> {
  try {
    const { value } = await Preferences.get({ key: SAVE_KEY });
    if (value) return sanitize(JSON.parse(value));
  } catch {
    // fallback to localStorage
  }
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) return sanitize(JSON.parse(raw));
  } catch {
    // ignore corrupt JSON
  }
  return defaultState();
}

export async function saveState(state: SaveState): Promise<void> {
  const value = JSON.stringify(state);
  try {
    await Preferences.set({ key: SAVE_KEY, value });
  } catch {
    // web fallback below
  }
  try {
    localStorage.setItem(SAVE_KEY, value);
  } catch {
    // ignore quota errors
  }
}
