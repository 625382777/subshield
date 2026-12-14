import { Capacitor, registerPlugin } from '@capacitor/core';

export const PRO_PRODUCT_ID = 'com.luckstone.subshield.pro';
export const DEFAULT_PRICE_DISPLAY = '$3.99';

export interface ProductInfo {
  available: boolean;
  id: string;
  displayName?: string;
  description?: string;
  displayPrice?: string;
}

export interface PurchaseResult {
  status: 'purchased' | 'cancelled' | 'pending' | 'unavailable';
  productId?: string;
  transactionId?: string;
  error?: string;
}

interface StoreKitNativePlugin {
  getProduct(options: { productId: string }): Promise<ProductInfo>;
  purchase(options: {
    productId: string;
  }): Promise<{ status: 'purchased' | 'cancelled' | 'pending'; productId?: string; transactionId?: string }>;
  restorePurchases(): Promise<{ entitledProductIds: string[] }>;
  getEntitlements(): Promise<{ entitledProductIds: string[] }>;
  addListener(
    eventName: 'entitlementUpdated',
    listenerFunc: (data: { entitledProductIds: string[] }) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const StoreKit = registerPlugin<StoreKitNativePlugin>('StoreKit');

export function isNativeIos(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

export async function fetchProProduct(): Promise<ProductInfo> {
  if (isNativeIos()) {
    try {
      const info = await StoreKit.getProduct({ productId: PRO_PRODUCT_ID });
      return { ...info, displayPrice: info.displayPrice || DEFAULT_PRICE_DISPLAY };
    } catch {
      return { available: false, id: PRO_PRODUCT_ID, displayPrice: DEFAULT_PRICE_DISPLAY };
    }
  }
  if (import.meta.env.VITE_QA_BUILD === '1') {
    const qa = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('qa') === '1';
    return {
      available: qa,
      id: PRO_PRODUCT_ID,
      displayName: 'SubShield Pro',
      displayPrice: DEFAULT_PRICE_DISPLAY
    };
  }
  return {
    available: false,
    id: PRO_PRODUCT_ID,
    displayName: 'SubShield Pro',
    displayPrice: DEFAULT_PRICE_DISPLAY
  };
}

export async function checkProEntitlement(): Promise<boolean> {
  if (isNativeIos()) {
    try {
      const res = await StoreKit.getEntitlements();
      return Array.isArray(res.entitledProductIds) && res.entitledProductIds.includes(PRO_PRODUCT_ID);
    } catch {
      return false;
    }
  }
  return false;
}

export async function buyPro(): Promise<PurchaseResult> {
  if (isNativeIos()) {
    try {
      return await StoreKit.purchase({ productId: PRO_PRODUCT_ID });
    } catch (e) {
      return { status: 'unavailable', error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (import.meta.env.VITE_QA_BUILD === '1') {
    const qa = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('qa') === '1';
    if (qa) {
      return { status: 'purchased', productId: PRO_PRODUCT_ID, transactionId: 'qa_mock_tx_1' };
    }
  }
  return { status: 'unavailable', error: 'Purchases are only available in the iOS App Store app.' };
}

export async function restorePro(): Promise<{ restored: boolean; error?: string }> {
  if (isNativeIos()) {
    try {
      const res = await StoreKit.restorePurchases();
      const has = Array.isArray(res.entitledProductIds) && res.entitledProductIds.includes(PRO_PRODUCT_ID);
      return { restored: has };
    } catch (e) {
      return { restored: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (import.meta.env.VITE_QA_BUILD === '1') {
    const qa = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('qa') === '1';
    if (qa) {
      return { restored: true };
    }
  }
  return { restored: false };
}

export function listenEntitlementUpdates(cb: (isPro: boolean) => void): void {
  if (!isNativeIos()) return;
  void StoreKit.addListener('entitlementUpdated', (data) => {
    if (Array.isArray(data.entitledProductIds) && data.entitledProductIds.includes(PRO_PRODUCT_ID)) {
      cb(true);
    }
  }).catch(() => undefined);
}
