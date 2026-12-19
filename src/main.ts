import './styles.css';
import presetsData from './data/presets.json';
import { CURRENCIES, CURRENCY_MAP, formatMoney } from './data/currencies.ts';
import type { BillingCycle, CategoryId, CurrencyCode, Lang, PresetService, Subscription } from './types.ts';
import {
  addCycle,
  addDays,
  analyzeSubscriptionHealth,
  buildCsv,
  buildIcs,
  categoryBreakdown,
  daysUntil,
  effectiveDueDate,
  monthlyEquivalent,
  monthlyForecast12,
  savingsBadges,
  todayIso,
  totalsSummary,
  trialAlerts,
  upcomingRenewals,
  yearlyEquivalent
} from './logic/calc.ts';
import {
  CATEGORY_ORDER,
  CYCLE_ORDER,
  STRINGS,
  categoryEmoji,
  categoryLabel,
  cycleLabel,
  cycleShort,
  monthShort
} from './i18n.ts';
import type { Strings } from './i18n.ts';
import { loadState, saveState } from './storage.ts';
import type { SaveState } from './storage.ts';
import {
  DEFAULT_PRICE_DISPLAY,
  buyPro,
  checkProEntitlement,
  fetchProProduct,
  listenEntitlementUpdates,
  restorePro
} from './services/iap.ts';
import { Haptics, ImpactStyle } from '@capacitor/haptics';

const PRESETS = presetsData as unknown as PresetService[];
const FREE_ACTIVE_LIMIT = 5;

type Tab = 'overview' | 'subs' | 'insights' | 'vault';
type SubStatusFilter = 'active' | 'trial' | 'cancelled';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function tapFeedback() {
  try {
    void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
  } catch {
    // web fallback
  }
}

function triggerDownload(filename: string, content: string, mime: string) {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // ignore in restricted environments
  }
}

class SubShieldApp {
  private root: HTMLElement;
  private sheetRoot: HTMLElement;
  private toastRoot: HTMLElement;
  private state!: SaveState;
  private tab: Tab = 'overview';
  private proPrice = DEFAULT_PRICE_DISPLAY;
  private subQuery = '';
  private subCat: CategoryId | 'all' = 'all';
  private subStatus: SubStatusFilter = 'active';
  private activeSheet: 'pro' | 'add' | 'detail' | 'budget' | 'goal' | null = null;
  private openSubId: string | null = null;
  private simPausedIds = new Set<string>();
  private toastTimer = 0;

  constructor() {
    this.root = document.getElementById('app')!;
    this.sheetRoot = document.getElementById('sheet-root')!;
    this.toastRoot = document.getElementById('toast-root')!;
    void this.init();
  }

  private get L(): Strings {
    return STRINGS[this.state.lang] as Strings;
  }

  private get lang(): Lang {
    return this.state.lang;
  }

  private today(): string {
    return todayIso();
  }

  private subTitle(s: Subscription): string {
    return this.lang === 'zh' && s.zhName ? s.zhName : s.name;
  }

  private async init() {
    this.state = await loadState();
    this.render();
    void this.syncIap();
  }

  private async syncIap() {
    listenEntitlementUpdates((entitled) => {
      if (entitled && !this.state.isPro) {
        this.state.isPro = true;
        this.persist();
        this.render();
      }
    });
    const [entitled, product] = await Promise.all([checkProEntitlement(), fetchProProduct()]);
    let dirty = false;
    if (product.displayPrice && product.displayPrice !== this.proPrice) {
      this.proPrice = product.displayPrice;
      dirty = true;
    }
    if (entitled && !this.state.isPro) {
      this.state.isPro = true;
      this.persist();
      dirty = true;
    }
    if (dirty) {
      this.render();
      if (this.activeSheet === 'pro') this.openProSheet();
    }
  }

  private persist() {
    void saveState(this.state);
  }

  private showToast(msg: string) {
    this.toastRoot.innerHTML = `<div class="toast">${esc(msg)}</div>`;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastRoot.innerHTML = '';
    }, 2400);
  }

  // ---------- shell
  private render() {
    document.documentElement.lang = this.lang === 'zh' ? 'zh-Hans' : 'en';
    const L = this.L;
    const sum = totalsSummary(this.state.subscriptions, this.state.baseCurrency);
    this.root.innerHTML = `
      <header class="topbar">
        <div class="brand">
          <div class="brand-logo">🛡️</div>
          <div>
            <div class="brand-name">${esc(L.appName)}</div>
            <div class="brand-tag">${esc(L.tagline)}</div>
          </div>
        </div>
        <div class="top-actions">
          <button class="chip-btn pro-pill ${this.state.isPro ? 'active' : ''}" id="btn-pro">${esc(
            this.state.isPro ? L.proPillActive : L.proPillFree
          )}</button>
          <button class="chip-btn" id="btn-lang">${esc(L.langToggle)}</button>
        </div>
      </header>
      <main class="screen" id="screen">
        <div class="screen-inner">${this.renderTab()}</div>
      </main>
      <nav class="tabbar">
        ${this.navBtn('overview', '📊', L.tabOverview, sum.trialCount)}
        ${this.navBtn('subs', '💳', L.tabSubs, sum.activeCount)}
        ${this.navBtn('insights', '📈', L.tabInsights, 0)}
        ${this.navBtn('vault', '🏦', L.tabVault, sum.cancelledCount)}
      </nav>
    `;
    this.bindShell();
    this.bindTab();
  }

  private navBtn(tab: Tab, icon: string, label: string, badge: number): string {
    return `<button class="tab-btn ${this.tab === tab ? 'active' : ''}" data-tab="${tab}">
      <span class="tab-icon">${icon}${badge > 0 ? `<span class="badge">${badge}</span>` : ''}</span>
      <span class="tab-label">${esc(label)}</span>
    </button>`;
  }

  private bindShell() {
    this.root.querySelector('#btn-pro')?.addEventListener('click', () => this.openProSheet());
    this.root.querySelector('#btn-lang')?.addEventListener('click', () => {
      this.state.lang = this.lang === 'en' ? 'zh' : 'en';
      this.persist();
      this.render();
      if (this.activeSheet === 'pro') this.openProSheet();
      else if (this.activeSheet === 'detail' && this.openSubId) this.openDetailSheet(this.openSubId);
      else if (this.activeSheet === 'add') this.openAddSheet();
      else if (this.activeSheet === 'budget') this.openBudgetSheet();
      else if (this.activeSheet === 'goal') this.openGoalSheet();
    });
    this.root.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as Tab;
        if (next === this.tab) return;
        this.tab = next;
        this.render();
      });
    });
  }

  private renderTab(): string {
    if (this.tab === 'overview') return this.renderOverview();
    if (this.tab === 'subs') return this.renderSubs();
    if (this.tab === 'insights') return this.renderInsights();
    return this.renderVault();
  }

  private bindTab() {
    if (this.tab === 'overview') this.bindOverview();
    else if (this.tab === 'subs') this.bindSubs();
    else if (this.tab === 'insights') this.bindInsights();
    else this.bindVault();
  }

  private dueText(daysLeft: number): { text: string; urgent: boolean } {
    const L = this.L;
    if (daysLeft < 0) return { text: L.overdue(daysLeft), urgent: true };
    if (daysLeft === 0) return { text: L.dueToday, urgent: true };
    if (daysLeft === 1) return { text: L.dueTomorrow, urgent: true };
    return { text: L.inDays(daysLeft), urgent: daysLeft <= 3 };
  }

  // ---------- overview tab
  private renderOverview(): string {
    const L = this.L;
    const base = this.state.baseCurrency;
    const now = this.today();
    const sum = totalsSummary(this.state.subscriptions, base);
    const trials = trialAlerts(this.state.subscriptions, now);
    const upcoming = upcomingRenewals(this.state.subscriptions, now, 30);

    const budget = this.state.monthlyBudget;
    let budgetHtml = `<button class="hero-budget-btn" id="btn-set-budget">🎯 ${esc(L.setBudget)}</button>`;
    if (budget && budget > 0) {
      const pct = Math.min(100, Math.round((sum.monthlyTotal / budget) * 100));
      const over = sum.monthlyTotal - budget;
      budgetHtml = `
        <div class="budget-box" id="btn-set-budget">
          <div class="budget-top">
            <span>${esc(L.budgetLabel(formatMoney(sum.monthlyTotal, base), formatMoney(budget, base)))}</span>
            <strong>${pct}%</strong>
          </div>
          <div class="budget-track"><div class="budget-fill ${over > 0 ? 'over' : ''}" style="width:${pct}%"></div></div>
          ${over > 0 ? `<div class="budget-warn">${esc(L.budgetOver(formatMoney(over, base)))}</div>` : ''}
        </div>`;
    }

    const trialsHtml = trials.length
      ? `<h2 class="sec-h">${esc(L.trialAlertsTitle)}</h2>
         <div class="card-stack">${trials
           .map((t) => {
             const dt = this.dueText(t.daysLeft);
             return `<article class="sub-card trial-card" data-sid="${esc(t.sub.id)}">
               <div class="sub-ico" style="background:${esc(t.sub.color)}">${t.sub.emoji}</div>
               <div class="sub-mid">
                 <div class="sub-name">${esc(this.subTitle(t.sub))} <span class="pill-badge warn">${esc(L.trialBadge)}</span></div>
                 <div class="sub-meta">${esc(t.dueDate)} · ${esc(formatMoney(t.sub.price, t.sub.currency))}${esc(cycleShort(t.sub.cycle, this.lang))}</div>
               </div>
               <div class="due-pill urgent">${esc(dt.text)}</div>
             </article>`;
           })
           .join('')}</div>`
      : '';

    const upHtml = upcoming.length
      ? `<h2 class="sec-h">${esc(L.upcomingTitle)}</h2>
         <div class="card-stack">${upcoming
           .map((u) => {
             const dt = this.dueText(u.daysLeft);
             return `<article class="sub-card" data-sid="${esc(u.sub.id)}">
               <div class="sub-ico" style="background:${esc(u.sub.color)}">${u.sub.emoji}</div>
               <div class="sub-mid">
                 <div class="sub-name">${esc(this.subTitle(u.sub))}${
                   u.sub.isTrial ? ` <span class="pill-badge warn">${esc(L.trialBadge)}</span>` : ''
                 }</div>
                 <div class="sub-meta">${esc(u.dueDate)} · ${esc(cycleLabel(u.sub.cycle, this.lang))}</div>
               </div>
               <div class="sub-right">
                 <div class="sub-amt">${esc(formatMoney(u.sub.price, u.sub.currency))}</div>
                 <div class="due-pill ${dt.urgent ? 'urgent' : ''}">${esc(dt.text)}</div>
               </div>
             </article>`;
           })
           .join('')}</div>`
      : sum.activeCount > 0
      ? `<div class="empty"><p>${esc(L.noUpcoming)}</p></div>`
      : `<div class="empty">
          <div class="empty-emoji">🛡️</div>
          <h3>${esc(L.emptyTitle)}</h3>
          <p>${esc(L.emptySub)}</p>
        </div>`;

    const health = analyzeSubscriptionHealth(this.state.subscriptions, base, this.state.monthlyBudget, now);
    const healthHtml =
      sum.activeCount > 0
        ? `<div class="health-card" id="health-score-card">
             <div>
               <div style="font-weight:800;font-size:14px">🛡️ ${esc(L.shieldScoreLbl(health.score, health.grade))}</div>
               <div style="font-size:12px;color:var(--ink-soft)">${esc(
                 health.overlaps.length > 0 ? L.shieldOverlapNote(health.overlaps.length) : L.shieldHealthyNote
               )}</div>
             </div>
             <span class="health-grade ${health.overlaps.length > 0 || health.overBudget ? 'warn' : ''}">${esc(health.grade)}</span>
           </div>`
        : '';

    return `
      <section class="hero">
        <div class="hero-top">
          <span class="hero-lbl">${esc(L.monthlySpend)}</span>
          <span class="quota-pill">${esc(L.activeQuota(sum.activeCount, this.state.isPro))}</span>
        </div>
        <div class="hero-num" id="hero-monthly">${esc(formatMoney(sum.monthlyTotal, base))}</div>
        <div class="hero-sub">
          <span>${esc(L.yearlyTotal(formatMoney(sum.yearlyTotal, base)))}</span>
          <span>·</span>
          <span>${esc(L.dailyRate(formatMoney(sum.dailyTotal, base)))}</span>
        </div>
        ${budgetHtml}
        <button class="btn primary block" id="btn-add-sub" style="margin-top:12px">${esc(L.addSub)}</button>
      </section>
      ${healthHtml}
      ${trialsHtml}
      ${upHtml}
    `;
  }

  private bindOverview() {
    this.root.querySelector('#btn-add-sub')?.addEventListener('click', () => this.openAddSheet());
    this.root.querySelector('#btn-set-budget')?.addEventListener('click', () => this.openBudgetSheet());
    this.root.querySelector('#health-score-card')?.addEventListener('click', () => {
      this.tab = 'insights';
      this.render();
    });
    this.root.querySelectorAll<HTMLElement>('.sub-card[data-sid]').forEach((el) => {
      el.addEventListener('click', () => this.openDetailSheet(el.dataset.sid!));
    });
  }

  // ---------- subs tab
  private renderSubs(): string {
    const L = this.L;
    const catPills = [
      `<button class="pill ${this.subCat === 'all' ? 'on' : ''}" data-cat="all">${esc(L.all)}</button>`,
      ...CATEGORY_ORDER.map(
        (c) =>
          `<button class="pill ${this.subCat === c ? 'on' : ''}" data-cat="${c}">${categoryEmoji(c)} ${esc(
            categoryLabel(c, this.lang)
          )}</button>`
      )
    ].join('');
    return `
      <div class="page-head-row">
        <h1>💳 ${esc(L.subsTitle)}</h1>
        <button class="btn primary sm" id="btn-add-sub-2">${esc(L.addSub)}</button>
      </div>
      <div class="search-wrap">
        <span class="search-ico">🔍</span>
        <input id="sub-search" class="search" type="search" autocomplete="off" placeholder="${esc(L.searchSubs)}" value="${esc(
          this.subQuery
        )}" />
      </div>
      <div class="pill-row">
        <button class="pill ${this.subStatus === 'active' ? 'on' : ''}" data-st="active">${esc(L.filterActive)}</button>
        <button class="pill ${this.subStatus === 'trial' ? 'on' : ''}" data-st="trial">${esc(L.filterTrials)}</button>
        <button class="pill ${this.subStatus === 'cancelled' ? 'on' : ''}" data-st="cancelled">${esc(L.filterCancelled)}</button>
      </div>
      <div class="pill-row" id="sub-cat-row">${catPills}</div>
      <div id="sub-list-area">${this.renderSubList()}</div>
    `;
  }

  private renderSubList(): string {
    const L = this.L;
    const base = this.state.baseCurrency;
    const now = this.today();
    const q = this.subQuery.trim().toLowerCase();
    const items = this.state.subscriptions.filter((s) => {
      if (this.subStatus === 'active' && s.status !== 'active') return false;
      if (this.subStatus === 'trial' && (s.status !== 'active' || !s.isTrial)) return false;
      if (this.subStatus === 'cancelled' && s.status !== 'cancelled') return false;
      if (this.subCat !== 'all' && s.category !== this.subCat) return false;
      if (q) {
        const hay = `${s.name} ${s.zhName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (items.length === 0) return `<div class="empty"><p>${esc(L.noSubsMatch)}</p></div>`;
    return `<div class="card-grid">${items
      .map((s) => {
        const due = effectiveDueDate(s, now);
        const dt = this.dueText(daysUntil(due, now));
        const mo = monthlyEquivalent(s, base);
        return `<article class="sub-card" data-sid="${esc(s.id)}">
          <div class="sub-ico" style="background:${esc(s.color)}">${s.emoji}</div>
          <div class="sub-mid">
            <div class="sub-name">${esc(this.subTitle(s))}${
              s.isTrial && s.status === 'active' ? ` <span class="pill-badge warn">${esc(L.trialBadge)}</span>` : ''
            }</div>
            <div class="sub-meta">${esc(categoryLabel(s.category, this.lang))} · ${esc(
              formatMoney(s.price, s.currency)
            )}${esc(cycleShort(s.cycle, this.lang))}</div>
          </div>
          <div class="sub-right">
            <div class="sub-amt">${esc(formatMoney(mo, base))}<small>${esc(L.perMonthShort)}</small></div>
            ${
              s.status === 'active'
                ? `<div class="due-pill ${dt.urgent ? 'urgent' : ''}">${esc(dt.text)}</div>`
                : `<div class="due-pill ok">${esc(L.filterCancelled)}</div>`
            }
          </div>
        </article>`;
      })
      .join('')}</div>`;
  }

  private bindSubCards() {
    this.root.querySelectorAll<HTMLElement>('.sub-card[data-sid]').forEach((el) => {
      el.addEventListener('click', () => this.openDetailSheet(el.dataset.sid!));
    });
  }

  private bindSubs() {
    this.bindSubCards();
    this.root.querySelector('#btn-add-sub-2')?.addEventListener('click', () => this.openAddSheet());
    this.root.querySelector<HTMLInputElement>('#sub-search')?.addEventListener('input', (e) => {
      this.subQuery = (e.target as HTMLInputElement).value;
      const area = this.root.querySelector('#sub-list-area');
      if (area) area.innerHTML = this.renderSubList();
      this.bindSubCards();
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-st]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.subStatus = btn.dataset.st as SubStatusFilter;
        this.render();
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('#sub-cat-row [data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.subCat = btn.dataset.cat as CategoryId | 'all';
        this.render();
      });
    });
  }

  // ---------- insights tab
  private renderInsights(): string {
    const L = this.L;
    const base = this.state.baseCurrency;
    const slices = categoryBreakdown(this.state.subscriptions, base);
    if (slices.length === 0) {
      return `
        <section class="page-head"><h1>📈 ${esc(L.insightsTitle)}</h1><p class="muted">${esc(L.insightsSub)}</p></section>
        <div class="empty"><div class="empty-emoji">📊</div><p>${esc(L.needTwoCats)}</p></div>
      `;
    }

    const shownSlices = this.state.isPro ? slices : slices.slice(0, 2);
    const catRows = shownSlices
      .map(
        (sl) => `<div class="cat-bar-row">
          <div class="cat-bar-top">
            <span>${categoryEmoji(sl.category)} ${esc(categoryLabel(sl.category, this.lang))} (${sl.count})</span>
            <strong>${esc(formatMoney(sl.monthly, base))}${esc(L.perMonthShort)} · ${sl.pct}%</strong>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(6, sl.pct)}%"></div></div>
        </div>`
      )
      .join('');

    let forecastHtml = '';
    if (this.state.isPro) {
      const fc = monthlyForecast12(this.state.subscriptions, base, this.today());
      const maxVal = Math.max(1, ...fc.map((m) => m.total));
      const peak = fc.reduce((a, b) => (b.total > a.total ? b : a), fc[0]);
      const bars = fc
        .map((m) => {
          const hPct = Math.max(8, Math.round((m.total / maxVal) * 100));
          const isPeak = m.ym === peak.ym && peak.total > 0;
          return `<div class="fc-col">
            <div class="fc-bar-wrap"><div class="fc-bar ${isPeak ? 'peak' : ''}" style="height:${hPct}%"></div></div>
            <div class="fc-val">${esc(formatMoney(m.total, base).replace(/\.\d+$/, ''))}</div>
            <div class="fc-lbl">${esc(monthShort(m.monthIndex, this.lang))}</div>
          </div>`;
        })
        .join('');
      forecastHtml = `
        <section class="panel" style="margin-top:14px">
          <h3 class="panel-h">${esc(L.forecastTitle)}</h3>
          <div class="peak-note">🔥 ${esc(L.peakMonthNote(peak.ym, formatMoney(peak.total, base)))}</div>
          <div class="fc-chart" id="fc-chart">${bars}</div>
        </section>`;
    } else {
      forecastHtml = `
        <section class="pro-lock-card" id="btn-unlock-insights">
          <div class="empty-emoji">🔒</div>
          <h3>${esc(L.unlockInsightsTitle)}</h3>
          <p>${esc(L.unlockInsightsSub)}</p>
          <span class="btn primary">${esc(L.unlockProBtn)} — ${esc(this.proPrice)}</span>
        </section>`;
    }

    const health = analyzeSubscriptionHealth(this.state.subscriptions, base, this.state.monthlyBudget, this.today());
    const overlapHtml =
      health.overlaps.length > 0
        ? `<section class="overlap-box" id="overlap-alerts">
             <div style="font-weight:800;font-size:14px;color:#92400e;margin-bottom:4px">${esc(L.overlapsTitle)}</div>
             ${health.overlaps
               .map(
                 (o) =>
                   `<button type="button" class="overlap-item" data-jump-cat="${esc(o.category)}" style="display:block;width:100%;text-align:left;background:none;border:none;padding:3px 0;color:inherit;font:inherit;cursor:pointer;">• ${esc(
                     L.overlapCard(categoryLabel(o.category, this.lang), o.count, formatMoney(o.yearlyPotentialSave, base))
                   )} →</button>`
               )
               .join('')}
           </section>`
        : '';

    const activeSubs = this.state.subscriptions.filter((s) => s.status === 'active');
    const activeIdSet = new Set(activeSubs.map((s) => s.id));
    for (const id of [...this.simPausedIds]) {
      if (!activeIdSet.has(id)) this.simPausedIds.delete(id);
    }
    const simSubs = this.state.subscriptions.map((s) =>
      this.simPausedIds.has(s.id) ? { ...s, status: 'cancelled' as const } : s
    );
    const simHealth = analyzeSubscriptionHealth(simSubs, base, this.state.monthlyBudget, this.today());
    const simYrSave = activeSubs
      .filter((s) => this.simPausedIds.has(s.id))
      .reduce((acc, s) => acc + yearlyEquivalent(s, base), 0);

    const simHtml =
      activeSubs.length > 0
        ? `<section class="panel" id="trim-simulator" style="margin-top:14px">
             <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
               <h3 class="panel-h" style="margin:0">${esc(L.simTitle)}</h3>
               ${this.simPausedIds.size > 0 ? `<button type="button" class="pill" id="btn-sim-reset">${esc(L.simClear)}</button>` : ''}
             </div>
             <p class="muted" style="margin:0 0 10px;font-size:12px;">${esc(L.simSub)}</p>
             <div class="pill-row" style="flex-wrap:wrap;gap:6px;">
               ${activeSubs
                 .map((s) => {
                   const paused = this.simPausedIds.has(s.id);
                   return `<button type="button" class="pill ${paused ? 'on' : ''}" data-sim-sub="${esc(s.id)}">${paused ? '✂️ ' : ''}${esc(this.subTitle(s))} (${esc(formatMoney(yearlyEquivalent(s, base), base))}${esc(cycleShort('yearly', this.lang))})</button>`;
                 })
                 .join('')}
             </div>
             <div id="sim-result" style="margin-top:10px;padding:10px 12px;border-radius:12px;background:#ecfdf5;color:#065f46;font-size:13px;font-weight:800;">
               ${esc(L.simResult(formatMoney(simYrSave, base), simHealth.score, simHealth.grade))}
             </div>
           </section>`
        : '';

    return `
      <section class="page-head">
        <h1>📈 ${esc(L.insightsTitle)}</h1>
        <p class="muted">${esc(L.insightsSub)}</p>
      </section>
      ${overlapHtml}
      <section class="panel">
        <h3 class="panel-h">${esc(L.categoriesTitle)}</h3>
        ${catRows}
      </section>
      ${simHtml}
      ${forecastHtml}
    `;
  }

  private bindInsights() {
    this.root.querySelector('#btn-unlock-insights')?.addEventListener('click', () => this.openProSheet());
    this.root.querySelectorAll<HTMLButtonElement>('[data-jump-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.subCat = btn.dataset.jumpCat as CategoryId;
        this.subStatus = 'active';
        this.tab = 'subs';
        this.render();
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-sim-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.simSub!;
        if (this.simPausedIds.has(sid)) this.simPausedIds.delete(sid);
        else this.simPausedIds.add(sid);
        tapFeedback();
        this.render();
      });
    });
    this.root.querySelector('#btn-sim-reset')?.addEventListener('click', () => {
      this.simPausedIds.clear();
      this.render();
    });
  }

  // ---------- vault & settings tab
  private renderVault(): string {
    const L = this.L;
    const base = this.state.baseCurrency;
    const sum = totalsSummary(this.state.subscriptions, base);
    const cancelled = this.state.subscriptions.filter((s) => s.status === 'cancelled');

    const cancelledList = cancelled.length
      ? `<div class="card-stack">${cancelled
          .map((s) => {
            const yr = yearlyEquivalent(s, base);
            return `<article class="sub-card">
              <div class="sub-ico" style="background:${esc(s.color)}">${s.emoji}</div>
              <div class="sub-mid">
                <div class="sub-name">${esc(this.subTitle(s))}</div>
                <div class="sub-meta">+${esc(formatMoney(yr, base))}${esc(cycleShort('yearly', this.lang))}</div>
              </div>
              <div class="vault-btns">
                <button class="pill" data-reactivate="${esc(s.id)}">${esc(L.reactivate)}</button>
                <button class="pill" data-del="${esc(s.id)}">✕</button>
              </div>
            </article>`;
          })
          .join('')}</div>`
      : `<div class="empty"><div class="empty-emoji">💰</div><p>${esc(L.vaultEmpty)}</p></div>`;

    const curOpts = CURRENCIES.map(
      (c) => `<option value="${c.code}" ${c.code === base ? 'selected' : ''}>${c.code} (${c.symbol.trim()})</option>`
    ).join('');

    const goal = this.state.savingsGoalYearly || 300;
    const goalPct = Math.min(100, Math.round((sum.savedYearly / goal) * 100));
    const badges = savingsBadges(sum, this.state.subscriptions);

    return `
      <section class="page-head"><h1>🏦 ${esc(L.vaultTitle)}</h1></section>
      <section class="vault-hero">
        <div class="hero-lbl">${esc(L.vaultSavedYear)}</div>
        <div class="hero-num" id="vault-saved">${esc(formatMoney(sum.savedYearly, base))}</div>
        <div class="hero-sub">${esc(L.vaultSavedNote(sum.cancelledCount, formatMoney(sum.savedMonthly, base)))}</div>
      </section>
      <section class="challenge-card" id="savings-challenge">
        <div class="budget-top" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <strong style="font-size:14px">🎯 ${esc(L.challengeTitle)}</strong>
          <button class="pill" id="btn-edit-goal">${esc(L.editGoalBtn)}</button>
        </div>
        <div style="font-size:12.5px;color:var(--ink-soft);margin-bottom:6px">${esc(
          L.challengeProgress(formatMoney(sum.savedYearly, base), formatMoney(goal, base), goalPct)
        )}</div>
        <div class="budget-track"><div class="budget-fill" style="width:${goalPct}%;background:#16a34a"></div></div>
        <div class="badge-grid">
          ${badges
            .map(
              (b) =>
                `<div class="ach-badge ${b.unlocked ? 'unlocked' : ''}"><span>${b.emoji}</span><span>${esc(
                  this.lang === 'zh' ? b.zh : b.en
                )}</span></div>`
            )
            .join('')}
        </div>
      </section>
      ${cancelledList}
      <section class="panel" style="margin-top:16px">
        <h3 class="panel-h">⚙️ ${esc(L.settingsTitle)}</h3>
        <div class="setting-row">
          <span>${esc(L.homeCurrency)}</span>
          <select id="sel-base-currency" class="select">${curOpts}</select>
        </div>
        <div class="setting-row">
          <span>${esc(L.monthlyBudgetLbl)}</span>
          <button class="pill" id="btn-edit-budget">${
            this.state.monthlyBudget ? esc(formatMoney(this.state.monthlyBudget, base)) : esc(L.noneSet)
          }</button>
        </div>
        <div class="vault-export-stack">
          <button class="btn ghost block" id="btn-export-csv">${this.state.isPro ? '📄 ' : '🔒 '}${esc(L.exportCsv)}</button>
          <button class="btn ghost block" id="btn-export-ics">${this.state.isPro ? '📆 ' : '🔒 '}${esc(L.exportIcs)}</button>
        </div>
        <p class="disclaimer">${esc(L.rateDisclaimer)}</p>
      </section>
    `;
  }

  private bindVault() {
    const L = this.L;
    this.root.querySelectorAll<HTMLButtonElement>('[data-reactivate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const activeCnt = this.state.subscriptions.filter((s) => s.status === 'active').length;
        if (!this.state.isPro && activeCnt >= FREE_ACTIVE_LIMIT) {
          this.openProSheet();
          return;
        }
        const sub = this.state.subscriptions.find((s) => s.id === btn.dataset.reactivate);
        if (!sub) return;
        sub.status = 'active';
        delete sub.cancelledAt;
        this.persist();
        this.render();
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.subscriptions = this.state.subscriptions.filter((s) => s.id !== btn.dataset.del);
        this.persist();
        this.render();
      });
    });
    this.root.querySelector<HTMLSelectElement>('#sel-base-currency')?.addEventListener('change', (e) => {
      const nextCur = (e.target as HTMLSelectElement).value as CurrencyCode;
      this.state.baseCurrency = nextCur;
      if (this.state.savingsGoalYearly === 300 || this.state.savingsGoalYearly === 1500 || this.state.savingsGoalYearly === 30000) {
        this.state.savingsGoalYearly = nextCur === 'JPY' ? 30000 : nextCur === 'CNY' || nextCur === 'HKD' ? 1500 : 300;
      }
      this.persist();
      this.render();
    });
    this.root.querySelector('#btn-edit-budget')?.addEventListener('click', () => this.openBudgetSheet());
    this.root.querySelector('#btn-edit-goal')?.addEventListener('click', () => this.openGoalSheet());
    this.root.querySelector('#btn-export-csv')?.addEventListener('click', () => {
      if (!this.state.isPro) {
        this.openProSheet();
        return;
      }
      triggerDownload('subshield-backup.csv', buildCsv(this.state.subscriptions), 'text/csv;charset=utf-8');
      this.showToast(L.exportedCsv);
    });
    this.root.querySelector('#btn-export-ics')?.addEventListener('click', () => {
      if (!this.state.isPro) {
        this.openProSheet();
        return;
      }
      triggerDownload('subshield-renewals.ics', buildIcs(this.state.subscriptions, this.today()), 'text/calendar;charset=utf-8');
      this.showToast(L.exportedIcs);
    });
  }

  private openGoalSheet() {
    this.activeSheet = 'goal';
    const L = this.L;
    const base = this.state.baseCurrency;
    const quickGoals =
      base === 'JPY'
        ? [30000, 60000, 120000]
        : base === 'CNY' || base === 'HKD'
        ? [1500, 3000, 6000]
        : [300, 600, 1200];
    this.sheetRoot.innerHTML = `
      <div class="sheet-backdrop" id="sheet-backdrop">
        <div class="sheet" role="dialog" aria-modal="true">
          <div class="sheet-grab"></div>
          <div class="sheet-head">
            <div class="sheet-title"><h2>🏆 ${esc(L.goalModalTitle)}</h2></div>
            <button class="icon-btn" id="sheet-close">✕</button>
          </div>
          <div class="sheet-body">
            <form id="goal-form" class="custom-form">
              <div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap">
                ${quickGoals
                  .map((v) => `<button type="button" class="pill" data-quick-goal="${v}">${esc(formatMoney(v, base).replace(/\.00$/, ''))}</button>`)
                  .join('')}
              </div>
              <input id="inp-goal" class="search plain" type="number" step="10" min="50" value="${this.state.savingsGoalYearly}" />
              <button class="btn primary block" type="submit" id="btn-save-goal">${esc(L.saveBtn)}</button>
            </form>
          </div>
        </div>
      </div>`;
    document.body.classList.add('sheet-open');
    this.bindSheetClose();
    this.sheetRoot.querySelectorAll<HTMLButtonElement>('[data-quick-goal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = this.sheetRoot.querySelector<HTMLInputElement>('#inp-goal');
        if (inp) inp.value = btn.dataset.quickGoal!;
      });
    });
    this.sheetRoot.querySelector<HTMLFormElement>('#goal-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = Number(this.sheetRoot.querySelector<HTMLInputElement>('#inp-goal')?.value);
      this.state.savingsGoalYearly = Number.isFinite(val) && val >= 50 ? Math.round(val) : 300;
      this.persist();
      this.closeSheet();
      this.render();
      this.showToast(L.goalSaved);
    });
  }

  // ---------- budget modal
  private openBudgetSheet() {
    this.activeSheet = 'budget';
    const L = this.L;
    this.sheetRoot.innerHTML = `
      <div class="sheet-backdrop" id="sheet-backdrop">
        <div class="sheet" role="dialog" aria-modal="true">
          <div class="sheet-grab"></div>
          <div class="sheet-head">
            <div class="sheet-title"><h2>🎯 ${esc(L.budgetModalTitle)}</h2></div>
            <button class="icon-btn" id="sheet-close">✕</button>
          </div>
          <div class="sheet-body">
            <form id="budget-form" class="custom-form">
              <input id="inp-budget" class="search plain" type="number" step="0.01" min="0" placeholder="${esc(
                L.budgetPh
              )}" value="${this.state.monthlyBudget ?? ''}" />
              <button class="btn primary block" type="submit" id="btn-save-budget">${esc(L.saveBtn)}</button>
            </form>
          </div>
        </div>
      </div>`;
    document.body.classList.add('sheet-open');
    this.bindSheetClose();
    this.sheetRoot.querySelector<HTMLFormElement>('#budget-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = Number(this.sheetRoot.querySelector<HTMLInputElement>('#inp-budget')?.value);
      this.state.monthlyBudget = Number.isFinite(val) && val > 0 ? val : null;
      this.persist();
      this.closeSheet();
      this.render();
      this.showToast(L.budgetSaved);
    });
  }

  // ---------- add / preset picker modal
  private openAddSheet() {
    const activeCount = this.state.subscriptions.filter((s) => s.status === 'active').length;
    if (!this.state.isPro && activeCount >= FREE_ACTIVE_LIMIT) {
      this.openProSheet();
      return;
    }
    this.activeSheet = 'add';
    this.openSubId = null;
    const L = this.L;
    let query = '';
    let selectedEmoji = '🛡️';
    let selectedColor = '#2563eb';
    let selectedZhName = '';
    let presetChosenName = '';
    let hintEn = '';
    let hintZh = '';

    const defaultDate = addCycle(this.today(), 'monthly');
    const trialDefault = addDays(this.today(), 7);

    const renderPresets = () => {
      const q = query.trim().toLowerCase();
      const hits = q
        ? PRESETS.filter(
            (p) =>
              p.name.toLowerCase().includes(q) ||
              p.zh.includes(q) ||
              p.category.includes(q) ||
              p.id.replace(/_/g, ' ').includes(q)
          )
        : PRESETS.slice(0, 16);
      return hits
        .map(
          (p) => `<button type="button" class="preset-chip" data-preset="${esc(p.id)}">
            <span class="preset-dot" style="background:${esc(p.color)}">${p.emoji}</span>
            <span class="preset-txt"><strong>${esc(this.lang === 'zh' ? p.zh : p.name)}</strong><small>$${
            p.defaultPrice
          }${esc(cycleShort(p.defaultCycle, this.lang))}</small></span>
          </button>`
        )
        .join('');
    };

    this.sheetRoot.innerHTML = `
      <div class="sheet-backdrop" id="sheet-backdrop">
        <div class="sheet" role="dialog" aria-modal="true">
          <div class="sheet-grab"></div>
          <div class="sheet-head">
            <div class="sheet-title"><h2>➕ ${esc(L.addTitle)}</h2></div>
            <button class="icon-btn" id="sheet-close">✕</button>
          </div>
          <div class="sheet-body">
            <div class="field-lbl">${esc(L.pickPreset)}</div>
            <input id="preset-search" class="search plain" type="search" autocomplete="off" placeholder="${esc(L.searchPresets)}" />
            <div class="preset-grid" id="preset-grid">${renderPresets()}</div>
            <hr class="sep" />
            <form id="sub-form" class="custom-form">
              <label class="field-lbl">${esc(L.nameLbl)}
                <input id="f-name" class="search plain" type="text" required placeholder="${esc(L.namePh)}" />
              </label>
              <div class="row2">
                <label class="field-lbl">${esc(L.priceLbl)}
                  <input id="f-price" class="search plain" type="number" step="0.01" min="0" required placeholder="9.99" />
                </label>
                <label class="field-lbl">${esc(L.currencyLbl)}
                  <select id="f-cur" class="select">${CURRENCIES.map((c) => {
                    const locked = !this.state.isPro && c.code !== this.state.baseCurrency;
                    return `<option value="${c.code}" ${c.code === this.state.baseCurrency ? 'selected' : ''}>${
                      locked ? '🔒 ' : ''
                    }${c.code} (${c.symbol.trim()})</option>`;
                  }).join('')}</select>
                </label>
              </div>
              <div class="row2">
                <label class="field-lbl">${esc(L.cycleLbl)}
                  <select id="f-cycle" class="select">${CYCLE_ORDER.map(
                    (c) => `<option value="${c}" ${c === 'monthly' ? 'selected' : ''}>${esc(cycleLabel(c, this.lang))}</option>`
                  ).join('')}</select>
                </label>
                <label class="field-lbl">${esc(L.categoryLbl)}
                  <select id="f-cat" class="select">${CATEGORY_ORDER.map(
                    (c) => `<option value="${c}">${categoryEmoji(c)} ${esc(categoryLabel(c, this.lang))}</option>`
                  ).join('')}</select>
                </label>
              </div>
              <label class="field-lbl">${esc(L.nextDateLbl)}
                <input id="f-date" class="search plain" type="date" value="${defaultDate}" />
              </label>
              <label class="switch">
                <input type="checkbox" id="f-trial" />
                <span class="slider"></span>
                <span class="switch-label">${esc(L.trialToggle)}</span>
              </label>
              <div id="trial-date-wrap" style="display:none">
                <label class="field-lbl">${esc(L.trialEndLbl)}
                  <input id="f-trial-date" class="search plain" type="date" value="${trialDefault}" />
                </label>
              </div>
              <label class="field-lbl">${esc(L.notesLbl)}
                <input id="f-notes" class="search plain" type="text" />
              </label>
              <button class="btn primary block" type="submit" id="f-save">${esc(L.saveBtn)}</button>
            </form>
          </div>
        </div>
      </div>`;
    document.body.classList.add('sheet-open');
    this.bindSheetClose();

    const bindPresets = () => {
      this.sheetRoot.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = PRESETS.find((x) => x.id === btn.dataset.preset);
          if (!p) return;
          selectedEmoji = p.emoji;
          selectedColor = p.color;
          selectedZhName = p.zh;
          presetChosenName = this.lang === 'zh' ? p.zh : p.name;
          hintEn = p.cancelHintEn;
          hintZh = p.cancelHintZh;
          (this.sheetRoot.querySelector('#f-name') as HTMLInputElement).value = presetChosenName;
          (this.sheetRoot.querySelector('#f-price') as HTMLInputElement).value = String(p.defaultPrice);
          (this.sheetRoot.querySelector('#f-cycle') as HTMLSelectElement).value = p.defaultCycle;
          (this.sheetRoot.querySelector('#f-cat') as HTMLSelectElement).value = p.category;
          (this.sheetRoot.querySelector('#f-date') as HTMLInputElement).value = addCycle(this.today(), p.defaultCycle);
          tapFeedback();
        });
      });
    };
    bindPresets();

    this.sheetRoot.querySelector<HTMLInputElement>('#preset-search')?.addEventListener('input', (e) => {
      query = (e.target as HTMLInputElement).value;
      const g = this.sheetRoot.querySelector('#preset-grid');
      if (g) g.innerHTML = renderPresets();
      bindPresets();
    });

    this.sheetRoot.querySelector<HTMLSelectElement>('#f-cur')?.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      if (!this.state.isPro && sel.value !== this.state.baseCurrency) {
        sel.value = this.state.baseCurrency;
        this.openProSheet();
      }
    });

    const trialCb = this.sheetRoot.querySelector<HTMLInputElement>('#f-trial');
    trialCb?.addEventListener('change', () => {
      const wrap = this.sheetRoot.querySelector<HTMLElement>('#trial-date-wrap');
      if (wrap) wrap.style.display = trialCb.checked ? 'block' : 'none';
    });

    this.sheetRoot.querySelector<HTMLFormElement>('#sub-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = this.sheetRoot.querySelector<HTMLInputElement>('#f-name')?.value.trim() ?? '';
      const price = Number(this.sheetRoot.querySelector<HTMLInputElement>('#f-price')?.value);
      const currency = (this.sheetRoot.querySelector<HTMLSelectElement>('#f-cur')?.value ?? this.state.baseCurrency) as CurrencyCode;
      const cycle = (this.sheetRoot.querySelector<HTMLSelectElement>('#f-cycle')?.value ?? 'monthly') as BillingCycle;
      const category = (this.sheetRoot.querySelector<HTMLSelectElement>('#f-cat')?.value ?? 'bills_utilities') as CategoryId;
      const nextDate = this.sheetRoot.querySelector<HTMLInputElement>('#f-date')?.value || defaultDate;
      const isTrial = Boolean(trialCb?.checked);
      const trialEndDate = isTrial
        ? this.sheetRoot.querySelector<HTMLInputElement>('#f-trial-date')?.value || trialDefault
        : undefined;
      const notes = this.sheetRoot.querySelector<HTMLInputElement>('#f-notes')?.value.trim() || undefined;

      if (!name || !Number.isFinite(price) || price < 0) {
        this.showToast(L.needNamePrice);
        return;
      }
      if (name !== presetChosenName) {
        selectedZhName = '';
        hintEn = '';
        hintZh = '';
      }
      if (!this.state.isPro && currency !== this.state.baseCurrency) {
        this.openProSheet();
        return;
      }

      const sub: Subscription = {
        id: `sub_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        name,
        ...(selectedZhName ? { zhName: selectedZhName } : {}),
        category,
        emoji: selectedEmoji,
        color: selectedColor,
        price,
        currency,
        cycle,
        nextDate,
        isTrial,
        ...(trialEndDate ? { trialEndDate } : {}),
        status: 'active',
        ...(notes ? { notes } : {}),
        ...(hintEn ? { cancelHintEn: hintEn } : {}),
        ...(hintZh ? { cancelHintZh: hintZh } : {})
      };
      this.state.subscriptions.unshift(sub);
      this.persist();
      tapFeedback();
      this.closeSheet();
      this.render();
      this.showToast(L.savedToast);
    });
  }

  // ---------- detail / edit / cancel sheet
  private openDetailSheet(id: string) {
    const sub = this.state.subscriptions.find((s) => s.id === id);
    if (!sub) return;
    this.activeSheet = 'detail';
    this.openSubId = id;
    const L = this.L;
    const base = this.state.baseCurrency;
    const mo = monthlyEquivalent(sub, base);
    const yr = yearlyEquivalent(sub, base);
    const hint = this.lang === 'zh' ? sub.cancelHintZh || sub.cancelHintEn : sub.cancelHintEn;

    this.sheetRoot.innerHTML = `
      <div class="sheet-backdrop" id="sheet-backdrop">
        <div class="sheet" role="dialog" aria-modal="true">
          <div class="sheet-grab"></div>
          <div class="sheet-head">
            <div class="sub-ico big" style="background:${esc(sub.color)}">${sub.emoji}</div>
            <div class="sheet-title">
              <h2>${esc(this.subTitle(sub))}</h2>
              <div class="rc-meta">${esc(L.perMonth)}: <strong>${esc(formatMoney(mo, base))}</strong> · ${esc(
                L.perYear
              )}: <strong>${esc(formatMoney(yr, base))}</strong></div>
            </div>
            <button class="icon-btn" id="sheet-close">✕</button>
          </div>
          <div class="sheet-body">
            ${
              hint
                ? `<div class="hint-box"><strong>💡 ${esc(L.cancelHintTitle)}:</strong> ${esc(hint)}</div>`
                : ''
            }
            ${
              sub.status === 'active' && daysUntil(sub.nextDate, this.today()) <= 0
                ? `<button class="btn ghost block" id="btn-roll-cycle" style="margin-bottom:8px">${esc(L.rollCycleBtn)}</button>`
                : ''
            }
            ${
              sub.status === 'active'
                ? `<button class="btn mint block" id="btn-cancel-sub" style="margin-bottom:12px">💰 ${esc(
                    L.cancelSaveBtn
                  )}</button>`
                : ''
            }
            <form id="edit-form" class="custom-form">
              <label class="field-lbl">${esc(L.nameLbl)}
                <input id="e-name" class="search plain" type="text" value="${esc(this.subTitle(sub))}" required />
              </label>
              <div class="row2">
                <label class="field-lbl">${esc(L.priceLbl)}
                  <input id="e-price" class="search plain" type="number" step="0.01" min="0" value="${sub.price}" required />
                </label>
                <label class="field-lbl">${esc(L.currencyLbl)}
                  <select id="e-cur" class="select">${CURRENCIES.map((c) => {
                    const locked = !this.state.isPro && c.code !== this.state.baseCurrency && c.code !== sub.currency;
                    return `<option value="${c.code}" ${c.code === sub.currency ? 'selected' : ''}>${
                      locked ? '🔒 ' : ''
                    }${c.code}</option>`;
                  }).join('')}</select>
                </label>
              </div>
              <div class="row2">
                <label class="field-lbl">${esc(L.cycleLbl)}
                  <select id="e-cycle" class="select">${CYCLE_ORDER.map(
                    (c) => `<option value="${c}" ${c === sub.cycle ? 'selected' : ''}>${esc(cycleLabel(c, this.lang))}</option>`
                  ).join('')}</select>
                </label>
                <label class="field-lbl">${esc(L.categoryLbl)}
                  <select id="e-cat" class="select">${CATEGORY_ORDER.map(
                    (c) => `<option value="${c}" ${c === sub.category ? 'selected' : ''}>${categoryEmoji(c)} ${esc(categoryLabel(c, this.lang))}</option>`
                  ).join('')}</select>
                </label>
              </div>
              <label class="field-lbl">${esc(L.nextDateLbl)}
                <input id="e-date" class="search plain" type="date" value="${sub.nextDate}" />
              </label>
              <label class="switch">
                <input type="checkbox" id="e-trial" ${sub.isTrial ? 'checked' : ''} />
                <span class="slider"></span>
                <span class="switch-label">${esc(L.trialToggle)}</span>
              </label>
              <div id="e-trial-wrap" style="display:${sub.isTrial ? 'block' : 'none'}">
                <label class="field-lbl">${esc(L.trialEndLbl)}
                  <input id="e-trial-date" class="search plain" type="date" value="${sub.trialEndDate || sub.nextDate}" />
                </label>
              </div>
              <label class="field-lbl">${esc(L.notesLbl)}
                <input id="e-notes" class="search plain" type="text" value="${esc(sub.notes ?? '')}" />
              </label>
              <button class="btn primary block" type="submit" id="e-save">${esc(L.saveBtn)}</button>
              <button class="btn ghost block" type="button" id="e-del">🗑️ ${esc(L.deleteBtn)}</button>
            </form>
          </div>
        </div>
      </div>`;
    document.body.classList.add('sheet-open');
    this.bindSheetClose();

    this.sheetRoot.querySelector('#btn-roll-cycle')?.addEventListener('click', () => {
      const today = this.today();
      let guard = 0;
      while (daysUntil(sub.nextDate, today) <= 0 && guard++ < 1000) {
        sub.nextDate = addCycle(sub.nextDate, sub.cycle);
      }
      this.persist();
      tapFeedback();
      this.closeSheet();
      this.render();
      this.showToast(L.rolledCycleToast(sub.nextDate));
    });

    this.sheetRoot.querySelector('#btn-cancel-sub')?.addEventListener('click', () => {
      sub.status = 'cancelled';
      sub.cancelledAt = this.today();
      this.persist();
      tapFeedback();
      this.closeSheet();
      this.render();
      this.showToast(L.cancelledToast(formatMoney(yr, base)));
    });

    this.sheetRoot.querySelector<HTMLSelectElement>('#e-cur')?.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      if (!this.state.isPro && sel.value !== this.state.baseCurrency) {
        sel.value = sub.currency;
        this.openProSheet();
      }
    });

    const tr = this.sheetRoot.querySelector<HTMLInputElement>('#e-trial');
    tr?.addEventListener('change', () => {
      const w = this.sheetRoot.querySelector<HTMLElement>('#e-trial-wrap');
      if (w) w.style.display = tr.checked ? 'block' : 'none';
    });

    this.sheetRoot.querySelector<HTMLFormElement>('#edit-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = this.sheetRoot.querySelector<HTMLInputElement>('#e-name')?.value.trim() ?? '';
      const price = Number(this.sheetRoot.querySelector<HTMLInputElement>('#e-price')?.value);
      if (!name || !Number.isFinite(price) || price < 0) {
        this.showToast(L.needNamePrice);
        return;
      }
      const prevShown = this.subTitle(sub);
      if (name !== prevShown) {
        sub.name = name;
        if (sub.zhName) sub.zhName = name;
      }
      sub.price = price;
      sub.currency = (this.sheetRoot.querySelector<HTMLSelectElement>('#e-cur')?.value ?? sub.currency) as CurrencyCode;
      sub.cycle = (this.sheetRoot.querySelector<HTMLSelectElement>('#e-cycle')?.value ?? sub.cycle) as BillingCycle;
      sub.category = (this.sheetRoot.querySelector<HTMLSelectElement>('#e-cat')?.value ?? sub.category) as CategoryId;
      sub.nextDate = this.sheetRoot.querySelector<HTMLInputElement>('#e-date')?.value || sub.nextDate;
      sub.isTrial = Boolean(tr?.checked);
      if (sub.isTrial) {
        sub.trialEndDate = this.sheetRoot.querySelector<HTMLInputElement>('#e-trial-date')?.value || sub.nextDate;
      } else {
        delete sub.trialEndDate;
      }
      const notesVal = this.sheetRoot.querySelector<HTMLInputElement>('#e-notes')?.value.trim() || '';
      if (notesVal) sub.notes = notesVal;
      else delete sub.notes;
      this.persist();
      this.closeSheet();
      this.render();
      this.showToast(L.savedToast);
    });

    this.sheetRoot.querySelector('#e-del')?.addEventListener('click', () => {
      this.state.subscriptions = this.state.subscriptions.filter((s) => s.id !== id);
      this.persist();
      this.closeSheet();
      this.render();
    });
  }

  // ---------- pro paywall modal
  private openProSheet() {
    this.activeSheet = 'pro';
    this.openSubId = null;
    const L = this.L;
    const feats = L.proFeatures
      .map(
        (f) => `<li class="pro-feat">
          <span class="pro-feat-ico">${f.icon}</span>
          <div><strong>${esc(f.title)}</strong><p>${esc(f.desc)}</p></div>
        </li>`
      )
      .join('');

    this.sheetRoot.innerHTML = `
      <div class="sheet-backdrop" id="sheet-backdrop">
        <div class="sheet pro-sheet" role="dialog" aria-modal="true">
          <div class="sheet-grab"></div>
          <div class="sheet-head">
            <div class="sheet-title">
              <h2>👑 ${esc(L.proTitle)}</h2>
              <div class="rc-meta">${esc(L.proSub)}</div>
            </div>
            <button class="icon-btn" id="sheet-close">✕</button>
          </div>
          <div class="sheet-body">
            ${this.state.isPro ? `<div class="pro-active-box">${esc(L.proAlready)}</div>` : ''}
            <ul class="pro-list">${feats}</ul>
            <div class="pro-cta-stack">
              ${
                this.state.isPro
                  ? `<div class="pill-badge ok" style="padding:10px 14px;font-size:14px;text-align:center">${esc(L.proActiveBadge)}</div>`
                  : `<button class="btn primary block" id="btn-buy-pro">${esc(L.buyProCta(this.proPrice))}</button>`
              }
              <button class="btn ghost block" id="btn-restore-pro">${esc(L.restorePurchases)}</button>
            </div>
          </div>
        </div>
      </div>`;
    document.body.classList.add('sheet-open');
    this.bindSheetClose();

    this.sheetRoot.querySelector<HTMLButtonElement>('#btn-buy-pro')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      const res = await buyPro();
      btn.disabled = false;
      if (res.status === 'purchased') {
        this.state.isPro = true;
        this.persist();
        tapFeedback();
        this.closeSheet();
        this.render();
        this.showToast(this.L.proPurchased);
      } else if (res.status === 'cancelled') {
        this.showToast(this.L.proCancelled);
      } else if (res.status === 'pending') {
        this.showToast(this.L.proPending);
      } else {
        this.showToast(res.error || this.L.proWebOnly);
      }
    });

    this.sheetRoot.querySelector<HTMLButtonElement>('#btn-restore-pro')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      const res = await restorePro();
      btn.disabled = false;
      if (res.restored) {
        this.state.isPro = true;
        this.persist();
        tapFeedback();
        this.closeSheet();
        this.render();
        this.showToast(this.L.proRestored);
      } else {
        this.showToast(res.error || this.L.proNothingRestore);
      }
    });
  }

  private bindSheetClose() {
    const close = () => this.closeSheet();
    this.sheetRoot.querySelector('#sheet-close')?.addEventListener('click', close);
    this.sheetRoot.querySelector('#sheet-backdrop')?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).id === 'sheet-backdrop') close();
    });
  }

  private closeSheet() {
    this.activeSheet = null;
    this.openSubId = null;
    this.sheetRoot.innerHTML = '';
    document.body.classList.remove('sheet-open');
  }
}

new SubShieldApp();
