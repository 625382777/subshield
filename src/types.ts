export type Lang = 'en' | 'zh';

export type CategoryId =
  | 'streaming'
  | 'ai_work'
  | 'cloud_dev'
  | 'music_news'
  | 'gaming'
  | 'fitness_health'
  | 'shopping_delivery'
  | 'bills_utilities';

export type BillingCycle = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'semiannual' | 'yearly';

export type CurrencyCode =
  | 'USD'
  | 'EUR'
  | 'GBP'
  | 'CAD'
  | 'AUD'
  | 'JPY'
  | 'HKD'
  | 'TWD'
  | 'SGD'
  | 'KRW'
  | 'CHF'
  | 'CNY';

export interface PresetService {
  id: string;
  name: string;
  zh: string;
  category: CategoryId;
  emoji: string;
  color: string;
  defaultPrice: number;
  defaultCycle: BillingCycle;
  cancelHintEn: string;
  cancelHintZh: string;
}

export interface Subscription {
  id: string;
  name: string;
  zhName?: string;
  category: CategoryId;
  emoji: string;
  color: string;
  price: number;
  currency: CurrencyCode;
  cycle: BillingCycle;
  /** YYYY-MM-DD */
  nextDate: string;
  isTrial: boolean;
  /** YYYY-MM-DD */
  trialEndDate?: string;
  status: 'active' | 'cancelled';
  /** YYYY-MM-DD */
  cancelledAt?: string;
  notes?: string;
  cancelHintEn?: string;
  cancelHintZh?: string;
}
