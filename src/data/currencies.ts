import type { CurrencyCode } from '../types.ts';

export interface CurrencyMeta {
  code: CurrencyCode;
  symbol: string;
  decimals: number;
  /** Approximate static USD per 1 unit of currency for offline budgeting estimates. */
  usdPerUnit: number;
  en: string;
  zh: string;
}

export const CURRENCIES: CurrencyMeta[] = [
  { code: 'USD', symbol: '$', decimals: 2, usdPerUnit: 1.0, en: 'US Dollar', zh: '美元' },
  { code: 'EUR', symbol: '€', decimals: 2, usdPerUnit: 1.08, en: 'Euro', zh: '欧元' },
  { code: 'GBP', symbol: '£', decimals: 2, usdPerUnit: 1.27, en: 'British Pound', zh: '英镑' },
  { code: 'CAD', symbol: 'CA$', decimals: 2, usdPerUnit: 0.72, en: 'Canadian Dollar', zh: '加元' },
  { code: 'AUD', symbol: 'A$', decimals: 2, usdPerUnit: 0.65, en: 'Australian Dollar', zh: '澳元' },
  { code: 'JPY', symbol: '¥', decimals: 0, usdPerUnit: 0.0067, en: 'Japanese Yen', zh: '日元' },
  { code: 'HKD', symbol: 'HK$', decimals: 2, usdPerUnit: 0.128, en: 'Hong Kong Dollar', zh: '港币' },
  { code: 'TWD', symbol: 'NT$', decimals: 0, usdPerUnit: 0.031, en: 'New Taiwan Dollar', zh: '新台币' },
  { code: 'SGD', symbol: 'S$', decimals: 2, usdPerUnit: 0.74, en: 'Singapore Dollar', zh: '新加坡元' },
  { code: 'KRW', symbol: '₩', decimals: 0, usdPerUnit: 0.00072, en: 'South Korean Won', zh: '韩元' },
  { code: 'CHF', symbol: 'CHF ', decimals: 2, usdPerUnit: 1.13, en: 'Swiss Franc', zh: '瑞士法郎' },
  { code: 'CNY', symbol: '¥', decimals: 2, usdPerUnit: 0.138, en: 'Chinese Yuan', zh: '人民币' }
];

export const CURRENCY_MAP = new Map<CurrencyCode, CurrencyMeta>(CURRENCIES.map((c) => [c.code, c]));

export function isCurrencyCode(v: unknown): v is CurrencyCode {
  return typeof v === 'string' && CURRENCY_MAP.has(v as CurrencyCode);
}

export function convertAmount(amount: number, from: CurrencyCode, to: CurrencyCode): number {
  if (from === to) return amount;
  const f = CURRENCY_MAP.get(from);
  const t = CURRENCY_MAP.get(to);
  if (!f || !t) return amount;
  return (amount * f.usdPerUnit) / t.usdPerUnit;
}

export function formatMoney(amount: number, code: CurrencyCode): string {
  const meta = CURRENCY_MAP.get(code) ?? CURRENCIES[0];
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const fixed = abs.toFixed(meta.decimals);
  const [whole, frac] = fixed.split('.');
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac !== undefined ? `${sign}${meta.symbol}${withCommas}.${frac}` : `${sign}${meta.symbol}${withCommas}`;
}
