import {
  MARKET_CONSTANTS,
  CEA_VERSIONS,
  CBAM_QUARTERS,
  INITIAL_ENTITIES,
  HOURLY_CURVE_PROFILES,
  INDUSTRIAL_FACILITIES,
  INITIAL_MARKET_LOTS,
  INITIAL_PORTFOLIO,
} from './data.js';

const state = {
  activeView: 'home',
  activeTabId: 'tab-billing',
  telemetryPulseIndex: 0,
  telemetryMultipliers: [1.0, 1.06, 0.94, 1.03],
  entities: INITIAL_ENTITIES.map((e) => ({ ...e })),
  selectedEntityId: INITIAL_ENTITIES[0].id,
  billingFilterUseCase: 'ALL',
  billingFilterState: 'ALL',
  billingSearch: '',

  // Module 2 state
  carbon: {
    facilityId: INDUSTRIAL_FACILITIES[0].id,
    ceaVersionId: 'v22',
    meterUnit: INDUSTRIAL_FACILITIES[0].meterUnit,
    meterReading: INDUSTRIAL_FACILITIES[0].monthlyMeterReading,
    powerFactor: INDUSTRIAL_FACILITIES[0].powerFactor,
    productionTonnes: INDUSTRIAL_FACILITIES[0].productionTonnes,
    euExportSharePct: INDUSTRIAL_FACILITIES[0].euExportSharePct,
    physicalReSharePct: INDUSTRIAL_FACILITIES[0].physicalReSharePct,
    cbamQuarterId: INDUSTRIAL_FACILITIES[0].cbamQuarter,
  },
  latestAssessment: null,

  // Module 3 state
  walletInr: 1250000,
  retiredCarbonTco2: 0,
  retiredRecMwh: 0,
  marketLots: INITIAL_MARKET_LOTS.map((l) => ({ ...l })),
  portfolio: INITIAL_PORTFOLIO.map((p) => ({ ...p })),
  selectedLotId: INITIAL_MARKET_LOTS[0].id,
  tradeMode: 'BUY',
  marketFilterInstrument: 'ALL',
  marketSearch: '',
  marketCbamOnly: false,
  ledger: [
    {
      id: 'TXN-2026-1001',
      type: 'BUY',
      lotTitle: 'Rajasthan 3.0x BESS-Backed Domestic REC',
      qty: 60,
      amountInr: 20400,
      timestamp: '2026-12-15 11:10 IST',
      note: 'Initial RCO / BESS portfolio seed',
    },
    {
      id: 'TXN-2026-1002',
      type: 'BUY',
      lotTitle: 'Verra VCS — Bhadla Hybrid RE Avoidance',
      qty: 40,
      amountInr: 6480,
      timestamp: '2026-12-15 16:40 IST',
      note: 'Voluntary offset reserve',
    },
  ],
  inspectedLotId: null,
};

const STATE_DEFAULTS = {
  Rajasthan: { discom: 'JVVNL', regulation: 'RERC Reg 159 VNM', yield: 132, cssWaiver: 75 },
  'Madhya Pradesh': { discom: 'MPWZ / MPMKVVCL', regulation: 'MPERC RG-39 + GEOA', yield: 128, cssWaiver: 75 },
  Delhi: { discom: 'BRPL / TPDDL', regulation: 'DERC LT GEOA 2026', yield: 118, cssWaiver: 100 },
  Maharashtra: { discom: 'MSEDCL', regulation: 'MERC 100 kW GEOA', yield: 124, cssWaiver: 40 },
  Karnataka: { discom: 'BESCOM', regulation: 'KERC DSPV 2026', yield: 122, cssWaiver: 85 },
};

const formatInr = (num) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Math.round(num));

const formatNum = (num, digits = 0) =>
  new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(num);

const formatEur = (num) =>
  new Intl.NumberFormat('en-IE', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(Math.round(num));

function announce(message) {
  const el = document.getElementById('live-announcer');
  if (el) {
    el.textContent = message;
  }
}

function getTelemetryMultiplier() {
  return state.telemetryMultipliers[state.telemetryPulseIndex] ?? 1.0;
}

function getActiveCeaFactor() {
  return CEA_VERSIONS[state.carbon.ceaVersionId]?.factor ?? 0.675;
}

function computeEntityMetrics(entity) {
  const pulse = getTelemetryMultiplier();
  const ceaFactor = getActiveCeaFactor();
  const hasBess = entity.bessApplicable !== false;
  const effectiveBessKwh = hasBess ? entity.bessKwh : 0;

  // Flat owners (pure VNM solar) can net-meter up to 100% of monthly load; C&I/BESS split 62% day / 38% peak
  const daytimeLoadCapKwh = hasBess ? entity.monthlyLoadKwh * 0.62 : entity.monthlyLoadKwh;
  const eveningLoadCapKwh = hasBess ? entity.monthlyLoadKwh * 0.38 : 0;

  const solarGenKwh = Math.round(entity.solarKw * entity.solarYieldPerKw * pulse);
  const solarOffsetKwh = Math.round(Math.min(daytimeLoadCapKwh, solarGenKwh));

  // Co-located BESS: 26 cycles/mo at 88% round-trip efficiency (0 for pure VNM flats)
  const bessMonthlyThroughputKwh = hasBess ? Math.round(effectiveBessKwh * 26 * 0.88) : 0;
  const bessPeakShaveKwh = Math.round(Math.min(eveningLoadCapKwh, bessMonthlyThroughputKwh));
  const bessGridAncillaryKwh = Math.max(0, bessMonthlyThroughputKwh - bessPeakShaveKwh);

  const baselineBillInr =
    entity.monthlyLoadKwh *
    entity.gridTariffInr *
    (1 + (entity.todSurchargePct / 100) * 0.38);

  // 1. Direct Daytime Solar Net Savings
  const solarNetSavingsInr = Math.max(
    0,
    solarOffsetKwh * (entity.gridTariffInr - entity.ppaRateInr)
  );

  // 2. Co-Located BESS Net Value Add (Evening peak displacement + CERC 3.0x BESS REC share + TRAS/SRAS ancillary)
  const eveningPeakTariffInr = entity.gridTariffInr * (1 + entity.todSurchargePct / 100);
  const bessDeliveredCostInr = Math.min(
    eveningPeakTariffInr - 1.5,
    entity.ppaRateInr * 0.45 + 2.1
  );
  const bessRecSharePerKwh =
    (MARKET_CONSTANTS.domesticRecPriceInr * MARKET_CONSTANTS.bessRecMultiplier * 0.5) / 1000;

  const bessPeakNetInr =
    bessPeakShaveKwh * (eveningPeakTariffInr - bessDeliveredCostInr + bessRecSharePerKwh);

  const ancillarySpreadPerKwh =
    MARKET_CONSTANTS.iexNightInr -
    MARKET_CONSTANTS.iexSolarInr +
    MARKET_CONSTANTS.srasMaxIncentiveInr +
    bessRecSharePerKwh -
    1.15;
  const bessAncillaryNetInr = bessGridAncillaryKwh * Math.max(0.8, ancillarySpreadPerKwh);
  const bessValueAddInr = Math.max(0, bessPeakNetInr + bessAncillaryNetInr);

  // 3. Remaining Daytime Surplus Export (after daytime offset & BESS charging)
  const solarForBessChargeKwh = Math.round(bessPeakShaveKwh / 0.88);
  const surplusExportKwh = Math.max(0, solarGenKwh - solarOffsetKwh - solarForBessChargeKwh);
  const surplusExportCreditInr =
    surplusExportKwh * Math.max(0.5, MARKET_CONSTANTS.iexGdamAvgInr - 2.0);

  const netSavingsInr = Math.max(
    0,
    solarNetSavingsInr + bessValueAddInr + surplusExportCreditInr
  );

  const netPayableInr = Math.max(0, baselineBillInr - netSavingsInr);
  const co2AvoidedTonnes = ((solarOffsetKwh + bessPeakShaveKwh) / 1000) * ceaFactor;

  return {
    solarGenKwh,
    solarOffsetKwh,
    surplusExportKwh,
    bessPeakShaveKwh,
    bessGridAncillaryKwh,
    bessValueAddInr,
    baselineBillInr,
    netSavingsInr,
    netPayableInr,
    co2AvoidedTonnes,
  };
}

function isRecInstrument(instrument) {
  return instrument === 'Domestic REC' || instrument === 'I-REC';
}

function renderGlobalKpis() {
  let totalSolarKw = 0;
  let totalBessKwh = 0;
  let totalSavingsInr = 0;
  let totalCo2Monthly = 0;
  let settledCount = 0;

  for (const ent of state.entities) {
    totalSolarKw += ent.solarKw;
    totalBessKwh += ent.bessKwh;
    const m = computeEntityMetrics(ent);
    totalSavingsInr += m.netSavingsInr;
    totalCo2Monthly += m.co2AvoidedTonnes;
    if (ent.settlementStatus === 'Settled') {
      settledCount += 1;
    }
  }

  const totalPortfolioUnits = state.portfolio.reduce((acc, item) => acc + item.qty, 0);
  const totalRetiredUnits = state.retiredCarbonTco2 + state.retiredRecMwh;

  document.getElementById('kpi-capacity').textContent = `${(totalSolarKw / 1000).toFixed(2)} MW / ${(
    totalBessKwh / 1000
  ).toFixed(2)} MWh`;
  document.getElementById('kpi-entities-count').textContent = `${state.entities.length} metered entities`;
  document.getElementById('kpi-monthly-savings').textContent = formatInr(totalSavingsInr);
  document.getElementById('kpi-settled-count').textContent = `${settledCount} of ${state.entities.length} settled (BBPS)`;
  document.getElementById('kpi-co2-avoided').textContent = `${(
    totalCo2Monthly + state.retiredCarbonTco2
  ).toFixed(1)} tCO2e`;
  document.getElementById('kpi-co2-retired-meta').textContent = `${state.retiredCarbonTco2.toFixed(
    1
  )} tCO2e + ${state.retiredRecMwh.toFixed(1)} MWh RECs | ${totalRetiredUnits.toFixed(1)} units retired`;
  document.getElementById('kpi-wallet-balance').textContent = formatInr(state.walletInr);
  document.getElementById('kpi-portfolio-units').textContent = `${formatNum(totalPortfolioUnits)} credits/RECs held`;
}

// ============================================================================
// TOP-LEVEL VIEW NAVIGATION (HOME / LITT OS / TRADE) & OS SUB-TABS
// ============================================================================
function activateView(viewName, osTabId = null) {
  state.activeView = viewName;

  const views = {
    home: document.getElementById('view-home'),
    cases: document.getElementById('view-cases'),
    os: document.getElementById('view-os'),
    trade: document.getElementById('view-trade'),
    contact: document.getElementById('view-contact'),
  };

  for (const [key, el] of Object.entries(views)) {
    if (el) el.hidden = key !== viewName;
  }

  const shellBar = document.getElementById('app-shell-bar');
  if (shellBar) {
    shellBar.hidden = viewName !== 'os' && viewName !== 'trade';
  }

  for (const pill of document.querySelectorAll('.nav-pill[data-view], .drawer-nav-item[data-view]')) {
    const isMatch = pill.dataset.view === viewName;
    pill.classList.toggle('is-active', isMatch);
    if (isMatch) {
      pill.setAttribute('aria-current', 'page');
    } else {
      pill.removeAttribute('aria-current');
    }
  }

  if (viewName === 'os' && osTabId) {
    activateTab(osTabId);
  }
}

function activateCaseStudy(caseId) {
  for (const btn of document.querySelectorAll('.case-tab-btn[data-case]')) {
    btn.classList.toggle('is-active', btn.dataset.case === caseId);
  }
  for (const panel of document.querySelectorAll('.case-panel')) {
    panel.hidden = panel.id !== caseId;
  }
}

function activateTab(tabId) {
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  const target = tabs.find((t) => t.id === tabId);
  if (!target) return;

  state.activeTabId = tabId;

  for (const tab of tabs) {
    const isSelected = tab === target;
    tab.setAttribute('aria-selected', String(isSelected));
    tab.tabIndex = isSelected ? 0 : -1;

    const panelId = tab.dataset.panel;
    const panel = panelId ? document.getElementById(panelId) : null;
    if (panel) {
      panel.hidden = !isSelected;
    }
  }
}

function applyTheme(theme) {
  const isLight = theme === 'light';
  document.documentElement.dataset.theme = isLight ? 'light' : 'dark';
  try {
    localStorage.setItem('litt-theme', isLight ? 'light' : 'dark');
  } catch {
    // ignore storage errors in private mode
  }
  const icon = document.getElementById('theme-toggle-icon');
  const label = document.getElementById('theme-toggle-label');
  const btn = document.getElementById('theme-toggle-btn');
  if (icon) icon.textContent = isLight ? '☾' : '☀';
  if (label) label.textContent = isLight ? 'Dark' : 'Light';
  if (btn) btn.setAttribute('aria-label', isLight ? 'Switch to dark theme' : 'Switch to light theme');
}

function setupThemeToggle() {
  let saved = 'dark';
  try {
    saved = localStorage.getItem('litt-theme') || 'dark';
  } catch {
    saved = 'dark';
  }
  applyTheme(saved);

  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    renderBillingInspector();
  });
}

const INDUSTRY_PROFILES = {
  steel: {
    title: 'Steel Rolling Mills & Induction Furnaces',
    load: '500 kW – 5+ MW HT',
    route: 'GEOA / Group Captive (0% CSS)',
    why: 'Electricity makes up 35–40% of operating cost, while hot, dusty factory roofs cannot hold MW-scale solar panels.',
    pitch:
      'Cut ₹8.50–₹11.52/kWh HT bills by 30–40%, earn verified BEE CCTS carbon credits, and directly lower EU CBAM tax exposure on steel exports (CN 7208).',
    savings: '30–40% / mo',
    cbam: 'High (Direct EU CBAM + CCTS)',
    hubs: 'Industrial Estate (e.g., Pune)',
    jumpTab: 'tab-carbon',
    presetFacility: 'fac-pune-forge',
    presetEntity: 'ent-pune-forge',
  },
  textiles: {
    title: 'Textile Spinning, Weaving & Processing Mills',
    load: '250 kW – 3 MW',
    route: 'Group Captive SPV / GEOA or VNM (≤1 MW)',
    why: 'Continuous 2–3 shift loads make power 20–30% of conversion cost, and EU/US apparel brands increasingly audit Scope 2 green power.',
    pitch:
      'Lock in predictable ₹4.20–₹4.80/kWh remote solar + battery power, protect export margins, and deliver auditable green-power certificates to global buyers.',
    savings: '25–38% / mo',
    cbam: 'High (Global Brand Scope 2/3)',
    hubs: 'Non-Metro Textile Hub (e.g., Tiruppur)',
    jumpTab: 'tab-billing',
    presetEntity: 'ent-pune-forge',
  },
  cold: {
    title: 'Cold Storages & Agri-Warehouses',
    load: '100 kW – 1 MW',
    route: 'Virtual Net Metering (≤1 MW) or GEOA + Storage',
    why: 'Tin-shed roofs rarely support heavy solar panels, yet compressors run 24/7 — and thermal mass can pre-cool during cheap solar hours.',
    pitch:
      'Slash round-the-clock compressor bills, shave evening peak tariffs with co-located BESS/thermal storage, and monetize voluntary carbon credits.',
    savings: '28–42% / mo',
    cbam: 'Medium (CCTS Offset + VCM)',
    hubs: 'Non-Metro Agri-Logistics (e.g., Indore)',
    jumpTab: 'tab-carbon',
    presetFacility: 'fac-jaipur-cold',
    presetEntity: 'ent-indore-mp',
  },
  stone: {
    title: 'Stone Crushers & Oil Mills',
    load: '100 kW – 500 kW',
    route: 'Virtual Net Metering (≤1 MW) or Cluster GEOA',
    why: 'Quarry dust coats on-site rooftop panels and slashes output by 25–40%. Remote solar parks stay clean with zero site maintenance.',
    pitch:
      'Power high-torque daytime crusher & expeller loads with clean remote solar at 25–35% lower cost — zero dust cleaning, zero rooftop capex, plus green credits.',
    savings: '25–35% / mo',
    cbam: 'Domestic Carbon & RCO Credits',
    hubs: 'Non-Metro Industrial Cluster (e.g., Alwar)',
    jumpTab: 'tab-billing',
    presetEntity: 'ent-raj-sec',
  },
  cnc: {
    title: 'Auto-Ancillaries, CNC & Precision Forging MSMEs',
    load: '100 kW – 2 MW',
    route: 'VNM (≤1 MW) or GEOA (≥100 kW)',
    why: 'Industrial estate MSMEs pay India’s highest HT tariffs (₹8.35–₹11.52/kWh) on leased or narrow sheds while facing OEM ESG/CBAM checks.',
    pitch:
      'Offset monthly MSEDCL/BESCOM bills by up to 40% via Bharat Connect, earn carbon credits, and keep European auto-export contracts CBAM-compliant.',
    savings: '30–42% / mo',
    cbam: 'High (EU Auto Supply-Chain CBAM)',
    hubs: 'Industrial Estate (e.g., Peenya, Bengaluru)',
    jumpTab: 'tab-billing',
    presetEntity: 'ent-peenya-cnc',
  },
  flats: {
    title: 'Flats, Housing Societies (RWAs) & Commercial Offices',
    load: '5 kW – 1 MW',
    route: 'Virtual Net Metering (VNM)',
    why: 'Renters and apartment owners don’t control roof space, leaving millions of urban meters locked out of rooftop solar savings.',
    pitch:
      'Reserve remote solar digitally in 5 minutes — zero hardware, zero battery needed, and automatic monthly electricity bill credits via Bharat Connect (BBPS).',
    savings: '35–48% / mo',
    cbam: 'Verified Home & Office CO2 Reduction',
    hubs: 'Metro High-Rise (e.g., Mumbai)',
    jumpTab: 'tab-billing',
    presetEntity: 'ent-jpr-rwa',
  },
};

let activeIndustryKey = 'steel';

function renderIndustryDetail(key) {
  const item = INDUSTRY_PROFILES[key] || INDUSTRY_PROFILES.steel;
  activeIndustryKey = key;

  for (const pill of document.querySelectorAll('.industry-pill[data-industry]')) {
    pill.classList.toggle('is-active', pill.dataset.industry === key);
  }

  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  set('ind-load-badge', item.load);
  set('ind-route-badge', item.route);
  set('ind-title', item.title);
  set('ind-why', item.why);
  set('ind-pitch', item.pitch);
  set('ind-savings', item.savings);
  set('ind-cbam', item.cbam);
  set('ind-hubs', item.hubs);
}

function setupNavigation() {
  document.getElementById('brand-home-btn')?.addEventListener('click', () => {
    activateView('home');
  });

  for (const pill of document.querySelectorAll('.nav-pill[data-view]')) {
    pill.addEventListener('click', () => {
      activateView(pill.dataset.view);
    });
  }

  // Smooth Mobile Slide-Over Hamburger Drawer
  const menuBtn = document.getElementById('mobile-menu-btn');
  const drawer = document.getElementById('mobile-drawer');
  const backdrop = document.getElementById('mobile-drawer-backdrop');
  const closeBtn = document.getElementById('mobile-drawer-close');
  let backdropHideTimer = null;

  const setDrawerOpen = (open) => {
    if (!menuBtn || !drawer || !backdrop) return;
    if (backdropHideTimer) {
      clearTimeout(backdropHideTimer);
      backdropHideTimer = null;
    }
    menuBtn.classList.toggle('is-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    drawer.setAttribute('aria-hidden', String(!open));
    document.body.classList.toggle('drawer-open', open);

    if (open) {
      backdrop.hidden = false;
      drawer.hidden = false;
      requestAnimationFrame(() => {
        backdrop.classList.add('is-open');
        drawer.classList.add('is-open');
      });
    } else {
      backdrop.classList.remove('is-open');
      drawer.classList.remove('is-open');
      backdropHideTimer = setTimeout(() => {
        if (!drawer.classList.contains('is-open')) {
          backdrop.hidden = true;
          drawer.hidden = true;
        }
      }, 390);
    }
  };

  menuBtn?.addEventListener('click', () => {
    setDrawerOpen(!drawer?.classList.contains('is-open'));
  });
  closeBtn?.addEventListener('click', () => setDrawerOpen(false));
  backdrop?.addEventListener('click', () => setDrawerOpen(false));

  for (const item of document.querySelectorAll('.drawer-nav-item[data-view]')) {
    item.addEventListener('click', () => {
      activateView(item.dataset.view);
      setDrawerOpen(false);
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawer?.classList.contains('is-open')) {
      setDrawerOpen(false);
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 960 && drawer?.classList.contains('is-open')) {
      setDrawerOpen(false);
    }
  });

  document.getElementById('cta-scroll-explore')?.addEventListener('click', () => {
    const target = document.getElementById('band-industries');
    if (target) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    }
  });

  document.getElementById('cta-open-os')?.addEventListener('click', () => {
    activateView('os', 'tab-billing');
  });

  document.getElementById('cta-open-trade')?.addEventListener('click', () => {
    activateView('trade');
  });

  for (const indPill of document.querySelectorAll('.industry-pill[data-industry]')) {
    indPill.addEventListener('click', () => {
      renderIndustryDetail(indPill.dataset.industry);
    });
  }

  document.getElementById('ind-simulate-btn')?.addEventListener('click', () => {
    const item = INDUSTRY_PROFILES[activeIndustryKey] || INDUSTRY_PROFILES.steel;
    if (item.presetEntity) {
      state.selectedEntityId = item.presetEntity;
      renderBillingModule();
    }
    if (item.presetFacility) {
      const facSel = document.getElementById('facility-select');
      if (facSel) facSel.value = item.presetFacility;
      loadFacilityPreset(item.presetFacility);
    }
    activateView('os', item.jumpTab || 'tab-billing');
    window.scrollTo({ top: 0, behavior: 'auto' });
  });

  renderIndustryDetail('steel');

  // Homepage Instant Savings Forecaster
  let calcMode = 'flat';
  const recalcHomeSavings = () => {
    const billEl = document.getElementById('home-bill-input');
    const sliderEl = document.getElementById('home-offset-slider');
    if (!billEl || !sliderEl) return;

    const bill = Math.max(500, Number(billEl.value) || 5000);
    const pct = Math.max(25, Math.min(100, Number(sliderEl.value) || 75));
    const lbl = document.getElementById('home-offset-label');
    if (lbl) lbl.textContent = `${pct}%`;

    const isFactory = calcMode === 'factory';
    const creditRate = isFactory ? 6.5 : 6.2; // ₹/kWh bill credit or net-metered value
    const capexPerKw = isFactory ? 42000 : 52000;
    const yieldPerKwMo = 130;

    const monthlySavings = Math.round(bill * (pct / 100));
    const annualSavings = monthlySavings * 12;
    const termSavings = annualSavings * 15;
    const kwhNeeded = Math.round(monthlySavings / creditRate);
    const kwNeeded = Math.max(0.5, kwhNeeded / yieldPerKwMo);
    const capexInr = Math.round(kwNeeded * capexPerKw);
    const co2Yr = (kwhNeeded * 12 * 0.675) / 1000;

    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    set('calc-monthly-save', `${formatInr(monthlySavings)} / mo`);
    set('calc-annual-save', `${formatInr(annualSavings)} / year • ${formatInr(termSavings)} over 15 years`);
    set('calc-solar-kw', `${kwNeeded.toFixed(1)} kW`);
    set('calc-kwh-mo', `${formatNum(kwhNeeded)} kWh`);
    set('calc-capex', formatInr(capexInr));
    set('calc-co2-yr', `${co2Yr.toFixed(1)} tCO2e / yr`);
  };

  for (const mBtn of document.querySelectorAll('.calc-mode-btn[data-calc-mode]')) {
    mBtn.addEventListener('click', () => {
      calcMode = mBtn.dataset.calcMode || 'flat';
      for (const b of document.querySelectorAll('.calc-mode-btn[data-calc-mode]')) {
        b.classList.toggle('is-active', b === mBtn);
      }
      const billEl = document.getElementById('home-bill-input');
      if (billEl) billEl.value = calcMode === 'factory' ? '250000' : '5000';
      recalcHomeSavings();
    });
  }
  document.getElementById('home-bill-input')?.addEventListener('input', recalcHomeSavings);
  document.getElementById('home-offset-slider')?.addEventListener('input', recalcHomeSavings);
  recalcHomeSavings();

  // Homepage 3-Tab FAQ switcher
  for (const fTab of document.querySelectorAll('[data-faq-tab]')) {
    fTab.addEventListener('click', () => {
      const targetId = fTab.dataset.faqTab;
      for (const t of document.querySelectorAll('[data-faq-tab]')) {
        t.classList.toggle('is-active', t === fTab);
      }
      for (const list of document.querySelectorAll('.faq-list')) {
        list.hidden = list.id !== targetId;
      }
    });
  }

  // Jump from Case Studies straight into filtered Multi-Entity Billing
  for (const jcBtn of document.querySelectorAll('[data-jump-case]')) {
    jcBtn.addEventListener('click', () => {
      const uc = jcBtn.dataset.jumpCase || 'ALL';
      state.billingFilterUseCase = uc;
      const sel = document.getElementById('billing-usecase-filter');
      if (sel) sel.value = uc;
      const firstMatch = state.entities.find((e) => uc === 'ALL' || e.useCase === uc);
      if (firstMatch) state.selectedEntityId = firstMatch.id;
      renderBillingModule();
      activateView('os', 'tab-billing');
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  }

  // Case study switcher
  for (const caseBtn of document.querySelectorAll('.case-tab-btn[data-case]')) {
    caseBtn.addEventListener('click', () => {
      activateCaseStudy(caseBtn.dataset.case);
    });
  }

  // Footer sitemap navigation
  for (const fBtn of document.querySelectorAll('[data-footer-view]')) {
    fBtn.addEventListener('click', () => {
      activateView(fBtn.dataset.footerView, fBtn.dataset.footerTab || null);
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  }
  for (const cBtn of document.querySelectorAll('[data-footer-case]')) {
    cBtn.addEventListener('click', () => {
      activateView('cases');
      activateCaseStudy(cBtn.dataset.footerCase);
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  }

  // Contact inquiry form (FormSubmit.co AJAX -> ghanshyam@littenergy.in on live domain; local-safe on 127.0.0.1)
  document.getElementById('contact-inquiry-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    const email = String(fd.get('email') || '').trim();
    const segment = String(fd.get('segment') || '').trim();
    const message = String(fd.get('message') || '').trim();
    const box = document.getElementById('contact-confirmation');
    const submitBtn = document.getElementById('contact-submit-btn');

    const isLocal =
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === 'localhost' ||
      window.location.protocol === 'file:';

    if (isLocal) {
      if (box) {
        box.textContent = `Thank you, ${name}! (Local preview mode — when hosted on littenergy.in, this posts directly to ghanshyam@littenergy.in.)`;
        box.hidden = false;
      }
      form.reset();
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending...';
    }

    try {
      const resp = await fetch('https://formsubmit.co/ajax/ghanshyam@littenergy.in', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          name,
          email,
          segment,
          message,
          _subject: `Litt Energy Inquiry — ${segment} (${name})`,
          _template: 'table',
          _captcha: 'false',
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      if (box) {
        box.textContent = `Thank you, ${name}! Your ${segment} inquiry was sent directly to Ghanshyam Singh (ghanshyam@littenergy.in).`;
        box.hidden = false;
      }
      form.reset();
    } catch {
      if (box) {
        box.textContent = `Could not reach mail relay right now — click "Open Email App ↗" to email ghanshyam@littenergy.in directly.`;
        box.hidden = false;
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send Inquiry';
      }
    }
  });

  for (const jumpBtn of document.querySelectorAll('[data-jump]')) {
    jumpBtn.addEventListener('click', () => {
      const target = jumpBtn.dataset.jump;
      if (target === 'billing') activateView('os', 'tab-billing');
      if (target === 'carbon') activateView('os', 'tab-carbon');
      if (target === 'trade') activateView('trade');
    });
  }

  const toggleMotionBtn = document.getElementById('toggle-flow-motion');
  const neonSvg = document.getElementById('neon-grid-svg');
  if (toggleMotionBtn && neonSvg) {
    toggleMotionBtn.addEventListener('click', () => {
      const paused = neonSvg.classList.toggle('is-paused');
      toggleMotionBtn.textContent = paused ? 'Play flow' : 'Pause flow';
    });
  }
}

function setupTabs() {
  const tablist = document.querySelector('[role="tablist"]');
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      activateTab(tab.id);
    });
  }

  tablist.addEventListener('keydown', (e) => {
    const currentIndex = tabs.findIndex((t) => t === document.activeElement);
    if (currentIndex === -1) return;

    let nextIndex = null;
    if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    if (e.key === 'Home') nextIndex = 0;
    if (e.key === 'End') nextIndex = tabs.length - 1;

    if (nextIndex !== null) {
      e.preventDefault();
      tabs[nextIndex].focus();
      activateTab(tabs[nextIndex].id);
    }
  });
}

// ============================================================================
// MODULE 1: MULTI-ENTITY BILLING & DIGITAL SOLAR CREDITS
// ============================================================================
function settleEntityById(entityId) {
  const entity = state.entities.find((e) => e.id === entityId);
  if (!entity) return;

  const now = new Date();
  const stamp = now.toISOString().slice(11, 16) + ' UTC';
  entity.settlementStatus = 'Settled';
  entity.settledAt = `BBPS Ref #${Math.floor(100000 + Math.random() * 899999)} (${stamp})`;

  renderBillingModule();
  renderGlobalKpis();
  announce(`Settled ${entity.name} via ${entity.settlementRail}.`);
}

function renderHourlyChart(entity, metrics) {
  const svg = document.getElementById('hourly-curve-svg');
  while (svg.firstChild) svg.removeChild(svg.firstChild);

  const svgNS = 'http://www.w3.org/2000/svg';
  const titleEl = document.createElementNS(svgNS, 'title');
  titleEl.textContent = `24-hour load, remote solar, and BESS peak shaving profile for ${entity.name}`;
  svg.appendChild(titleEl);

  const width = 560;
  const height = 190;
  const padLeft = 40;
  const padBottom = 26;
  const padTop = 14;
  const padRight = 12;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const isLight = document.documentElement.dataset.theme === 'light';
  const gridStroke = isLight ? '#e2e8f0' : 'rgba(52, 211, 153, 0.14)';
  const labelFill = isLight ? '#475569' : '#94a3b8';
  const loadStroke = isLight ? '#1e293b' : '#e2e8f0';

  const avgHourlyLoadKw = entity.monthlyLoadKwh / 720;
  const pulse = getTelemetryMultiplier();
  const peakSolarKw = entity.solarKw * 0.78 * pulse;
  const peakBessKw = entity.bessKwh * 0.35;

  const loadSeries = HOURLY_CURVE_PROFILES.loadShape.map((s) => avgHourlyLoadKw * s);
  const solarSeries = HOURLY_CURVE_PROFILES.solarShape.map((s) => peakSolarKw * s);
  const bessSeries = HOURLY_CURVE_PROFILES.bessDischargeShape.map((s) => peakBessKw * (s / 0.28));

  const maxY = Math.max(10, ...loadSeries, ...solarSeries, ...bessSeries) * 1.12;

  // Grid lines
  for (let i = 0; i <= 3; i += 1) {
    const val = (maxY / 3) * i;
    const y = padTop + plotH - (val / maxY) * plotH;
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', String(padLeft));
    line.setAttribute('x2', String(width - padRight));
    line.setAttribute('y1', y.toFixed(1));
    line.setAttribute('y2', y.toFixed(1));
    line.setAttribute('stroke', gridStroke);
    line.setAttribute('stroke-width', '1');
    svg.appendChild(line);

    const lbl = document.createElementNS(svgNS, 'text');
    lbl.setAttribute('x', String(padLeft - 6));
    lbl.setAttribute('y', (y + 3).toFixed(1));
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('font-size', '9');
    lbl.setAttribute('fill', labelFill);
    lbl.textContent = `${Math.round(val)}`;
    svg.appendChild(lbl);
  }

  const slotW = plotW / 24;
  for (let h = 0; h < 24; h += 1) {
    const xBase = padLeft + h * slotW;
    const barW = Math.max(4, slotW * 0.34);

    // Solar bar
    const sH = (solarSeries[h] / maxY) * plotH;
    if (sH > 0.5) {
      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', (xBase + 2).toFixed(1));
      rect.setAttribute('y', (padTop + plotH - sH).toFixed(1));
      rect.setAttribute('width', barW.toFixed(1));
      rect.setAttribute('height', sH.toFixed(1));
      rect.setAttribute('rx', '2');
      rect.setAttribute('fill', isLight ? '#059669' : '#34d399');
      rect.setAttribute('opacity', '0.88');
      svg.appendChild(rect);
    }

    // BESS discharge bar
    const bH = (bessSeries[h] / maxY) * plotH;
    if (bH > 0.5) {
      const rectB = document.createElementNS(svgNS, 'rect');
      rectB.setAttribute('x', (xBase + 2 + barW + 1).toFixed(1));
      rectB.setAttribute('y', (padTop + plotH - bH).toFixed(1));
      rectB.setAttribute('width', barW.toFixed(1));
      rectB.setAttribute('height', bH.toFixed(1));
      rectB.setAttribute('rx', '2');
      rectB.setAttribute('fill', isLight ? '#0284c7' : '#22d3ee');
      rectB.setAttribute('opacity', '0.92');
      svg.appendChild(rectB);
    }

    if (h % 4 === 0) {
      const xLbl = document.createElementNS(svgNS, 'text');
      xLbl.setAttribute('x', (xBase + slotW * 0.5).toFixed(1));
      xLbl.setAttribute('y', String(height - 7));
      xLbl.setAttribute('text-anchor', 'middle');
      xLbl.setAttribute('font-size', '9');
      xLbl.setAttribute('fill', labelFill);
      xLbl.textContent = `${String(h).padStart(2, '0')}:00`;
      svg.appendChild(xLbl);
    }
  }

  // Load curve polyline
  const points = loadSeries
    .map((val, h) => {
      const cx = padLeft + h * slotW + slotW * 0.5;
      const cy = padTop + plotH - (val / maxY) * plotH;
      return `${cx.toFixed(1)},${cy.toFixed(1)}`;
    })
    .join(' ');

  const polyline = document.createElementNS(svgNS, 'polyline');
  polyline.setAttribute('fill', 'none');
  polyline.setAttribute('stroke', loadStroke);
  polyline.setAttribute('stroke-width', '2.2');
  polyline.setAttribute('points', points);
  svg.appendChild(polyline);

  document.getElementById('hourly-chart-caption').textContent =
    `24-Hour Load vs. Digital Solar (${formatNum(metrics.solarOffsetKwh)} kWh/mo) & BESS Peak Dispatch (${formatNum(
      metrics.bessPeakShaveKwh
    )} kWh/mo)`;
}

function renderBillingInspector() {
  const entity =
    state.entities.find((e) => e.id === state.selectedEntityId) || state.entities[0];
  if (!entity) return;

  state.selectedEntityId = entity.id;
  const m = computeEntityMetrics(entity);

  document.getElementById('selected-entity-regime').textContent = `${entity.state} • ${entity.discom} • ${entity.regulation}`;
  document.getElementById('inspector-title').textContent = entity.name;
  document.getElementById('selected-entity-note').textContent = `${entity.meterType} | Tariff ₹${entity.gridTariffInr.toFixed(
    2
  )}/kWh (+${entity.todSurchargePct}% ToD) | ${entity.riskNote}`;

  const statusBadge = document.getElementById('selected-entity-status-badge');
  statusBadge.textContent = entity.settlementStatus;
  statusBadge.className = `badge ${
    entity.settlementStatus === 'Settled' ? 'badge-emerald' : 'badge-amber'
  }`;

  const solarSlider = document.getElementById('solar-kw-slider');
  const solarInput = document.getElementById('solar-kw-input');
  solarSlider.value = String(Math.min(2500, entity.solarKw));
  solarInput.value = String(entity.solarKw);

  const hasBess = entity.bessApplicable !== false;
  const bessCtrl = document.getElementById('bess-control-wrap');
  const bessNote = document.getElementById('bess-na-note');
  const bessShaveBox = document.getElementById('bess-shave-box');
  const bessValBox = document.getElementById('bess-value-box');
  if (bessCtrl) bessCtrl.hidden = !hasBess;
  if (bessNote) bessNote.hidden = hasBess;
  if (bessShaveBox) bessShaveBox.hidden = !hasBess;
  if (bessValBox) bessValBox.hidden = !hasBess;

  const bessSlider = document.getElementById('bess-kwh-slider');
  const bessInput = document.getElementById('bess-kwh-input');
  bessSlider.value = String(Math.min(2500, hasBess ? entity.bessKwh : 0));
  bessInput.value = String(hasBess ? entity.bessKwh : 0);

  document.getElementById('detail-solar-offset').textContent = `${formatNum(m.solarOffsetKwh)} kWh`;
  document.getElementById('detail-bess-shave').textContent = `${formatNum(m.bessPeakShaveKwh)} kWh`;
  document.getElementById('detail-bess-savings').textContent = `+${formatInr(m.bessValueAddInr)}`;
  document.getElementById('detail-baseline-bill').textContent = formatInr(m.baselineBillInr);
  document.getElementById('detail-net-savings').textContent = formatInr(m.netSavingsInr);
  document.getElementById('detail-net-payable').textContent = formatInr(m.netPayableInr);
  document.getElementById('detail-co2-avoided').textContent = `${m.co2AvoidedTonnes.toFixed(2)} tCO2e`;
  document.getElementById('detail-rail').textContent = entity.settlementRail;

  const tsEl = document.getElementById('detail-settled-timestamp');
  const settleBtn = document.getElementById('settle-selected-btn');
  if (entity.settlementStatus === 'Settled') {
    tsEl.textContent = `Settled: ${entity.settledAt}`;
    settleBtn.textContent = 'Settled via Bharat Connect (BBPS)';
    settleBtn.disabled = true;
  } else {
    tsEl.textContent = `Payable ${formatInr(m.netPayableInr)} • Ready for BBPS`;
    settleBtn.textContent = 'Settle Bill (Bharat Connect / BBPS)';
    settleBtn.disabled = false;
  }

  renderHourlyChart(entity, m);
}

function getEntityTypeIconSvg(useCase) {
  if (useCase === 'flats') {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M10 21v-4h4v4"/></svg>';
  }
  if (useCase === 'multicity') {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><circle cx="12" cy="6" r="3"/><path d="M8.5 16l2.5-7M15.5 16L13 9M9 18h6"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21V10l6 4V10l6 4V6l6 4v11H3z"/><path d="M7 21v-3M12 21v-3M17 21v-3"/></svg>';
}

function renderBillingTable() {
  const list = document.getElementById('entities-list');
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);

  const query = state.billingSearch.trim().toLowerCase();
  const filtered = state.entities.filter((ent) => {
    const matchesUseCase =
      state.billingFilterUseCase === 'ALL' || ent.useCase === state.billingFilterUseCase;
    const matchesState = state.billingFilterState === 'ALL' || ent.state === state.billingFilterState;
    const matchesQuery =
      !query ||
      ent.name.toLowerCase().includes(query) ||
      ent.discom.toLowerCase().includes(query) ||
      ent.category.toLowerCase().includes(query) ||
      (ent.locationTier || '').toLowerCase().includes(query);
    return matchesUseCase && matchesState && matchesQuery;
  });

  document.getElementById('visible-entity-badge').textContent = `${filtered.length} ${
    filtered.length === 1 ? 'entity' : 'entities'
  }`;

  for (const ent of filtered) {
    const m = computeEntityMetrics(ent);
    const hasBess = ent.bessApplicable !== false;
    const card = document.createElement('article');
    card.className = 'entity-card';
    card.setAttribute('role', 'listitem');
    card.tabIndex = 0;
    card.dataset.entityId = ent.id;
    if (ent.id === state.selectedEntityId) {
      card.classList.add('is-selected');
    }

    const selectEntity = () => {
      state.selectedEntityId = ent.id;
      renderBillingModule();
    };
    card.addEventListener('click', selectEntity);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectEntity();
      }
    });

    const top = document.createElement('div');
    top.className = 'entity-card-top';

    const titleRow = document.createElement('div');
    titleRow.className = 'entity-title-row';

    const iconWrap = document.createElement('span');
    iconWrap.className = `entity-type-icon type-${ent.useCase || 'industrial'}`;
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.innerHTML = getEntityTypeIconSvg(ent.useCase);

    const titleWrap = document.createElement('div');
    const h4 = document.createElement('h4');
    h4.className = 'entity-card-title';
    h4.textContent = ent.name;
    const meta = document.createElement('div');
    meta.className = 'entity-card-meta';
    meta.textContent = `${ent.locationTier || ent.state} • ${ent.discom} • ₹${ent.gridTariffInr.toFixed(2)}/kWh`;
    titleWrap.append(h4, meta);

    titleRow.append(iconWrap, titleWrap);

    const statusBadge = document.createElement('span');
    statusBadge.className = `badge ${ent.settlementStatus === 'Settled' ? 'badge-emerald' : 'badge-amber'}`;
    statusBadge.textContent = ent.settlementStatus;
    top.append(titleRow, statusBadge);

    const stats = document.createElement('div');
    stats.className = 'entity-card-stats';

    const stat1 = document.createElement('div');
    stat1.innerHTML = hasBess
      ? `<span class="entity-stat-label">Solar / Battery</span><span class="entity-stat-val tabular">${formatNum(ent.solarKw)} kW / ${formatNum(ent.bessKwh)} kWh</span>`
      : `<span class="entity-stat-label">Remote Solar (VNM)</span><span class="entity-stat-val tabular">${formatNum(ent.solarKw)} kW (No Battery)</span>`;

    const stat2 = document.createElement('div');
    stat2.innerHTML = `<span class="entity-stat-label">Net Bill</span><span class="entity-stat-val tabular strong-text">${formatInr(m.netPayableInr)}</span>`;

    const stat3 = document.createElement('div');
    stat3.innerHTML = `<span class="entity-stat-label">Monthly Savings</span><span class="entity-stat-val tabular accent-text">${formatInr(m.netSavingsInr)}</span>`;

    stats.append(stat1, stat2, stat3);

    const foot = document.createElement('div');
    foot.className = 'entity-card-foot';
    const catSpan = document.createElement('span');
    catSpan.textContent = `${ent.category} • Load ${formatNum(ent.monthlyLoadKwh)} kWh/mo`;

    const settleRowBtn = document.createElement('button');
    settleRowBtn.type = 'button';
    settleRowBtn.className = `btn btn-sm ${ent.settlementStatus === 'Settled' ? 'btn-secondary' : 'btn-primary'}`;
    settleRowBtn.textContent = ent.settlementStatus === 'Settled' ? 'Settled' : 'Settle Bill';
    settleRowBtn.disabled = ent.settlementStatus === 'Settled';
    settleRowBtn.setAttribute('aria-label', `Settle bill for ${ent.name}`);
    settleRowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.selectedEntityId = ent.id;
      settleEntityById(ent.id);
    });

    foot.append(catSpan, settleRowBtn);
    card.append(top, stats, foot);
    list.appendChild(card);
  }
}

function renderBillingModule() {
  renderBillingTable();
  renderBillingInspector();
}

function setupBillingEvents() {
  document.getElementById('billing-usecase-filter')?.addEventListener('change', (e) => {
    state.billingFilterUseCase = e.target.value;
    renderBillingTable();
  });

  document.getElementById('billing-state-filter').addEventListener('change', (e) => {
    state.billingFilterState = e.target.value;
    renderBillingTable();
  });

  document.getElementById('billing-search-input').addEventListener('input', (e) => {
    state.billingSearch = e.target.value;
    renderBillingTable();
  });

  const updateSelectedAllocation = (field, rawVal, { clampAndSyncInput = false } = {}) => {
    const ent = state.entities.find((e) => e.id === state.selectedEntityId);
    if (!ent) return;
    const minVal = field === 'solarKw' ? 10 : 0;
    const num = Number.parseFloat(rawVal);

    if (!Number.isFinite(num)) {
      if (clampAndSyncInput) {
        renderBillingModule();
        renderGlobalKpis();
      }
      return;
    }

    if (clampAndSyncInput) {
      ent[field] = Math.max(minVal, Math.min(5000, num));
      renderBillingModule();
      renderGlobalKpis();
      return;
    }

    if (num >= minVal && num <= 5000) {
      ent[field] = num;
      const activeInputId = field === 'solarKw' ? 'solar-kw-input' : 'bess-kwh-input';
      const activeEl = document.activeElement;
      if (activeEl && activeEl.id === activeInputId) {
        const sliderId = field === 'solarKw' ? 'solar-kw-slider' : 'bess-kwh-slider';
        document.getElementById(sliderId).value = String(Math.min(2500, num));
        renderBillingTable();
        const m = computeEntityMetrics(ent);
        document.getElementById('detail-solar-offset').textContent = `${formatNum(m.solarOffsetKwh)} kWh`;
        document.getElementById('detail-bess-shave').textContent = `${formatNum(m.bessPeakShaveKwh)} kWh`;
        document.getElementById('detail-bess-savings').textContent = `+${formatInr(m.bessValueAddInr)}`;
        document.getElementById('detail-baseline-bill').textContent = formatInr(m.baselineBillInr);
        document.getElementById('detail-net-savings').textContent = formatInr(m.netSavingsInr);
        document.getElementById('detail-net-payable').textContent = formatInr(m.netPayableInr);
        document.getElementById('detail-co2-avoided').textContent = `${m.co2AvoidedTonnes.toFixed(2)} tCO2e`;
        if (ent.settlementStatus !== 'Settled') {
          document.getElementById('detail-settled-timestamp').textContent = `Payable ${formatInr(
            m.netPayableInr
          )} • Ready for BBPS`;
        }
        renderHourlyChart(ent, m);
        renderGlobalKpis();
      } else {
        renderBillingModule();
        renderGlobalKpis();
      }
    }
  };

  document.getElementById('solar-kw-slider').addEventListener('input', (e) => {
    updateSelectedAllocation('solarKw', e.target.value, { clampAndSyncInput: true });
  });
  const solarInput = document.getElementById('solar-kw-input');
  solarInput.addEventListener('input', (e) => {
    updateSelectedAllocation('solarKw', e.target.value, { clampAndSyncInput: false });
  });
  solarInput.addEventListener('change', (e) => {
    updateSelectedAllocation('solarKw', e.target.value, { clampAndSyncInput: true });
  });
  solarInput.addEventListener('blur', (e) => {
    updateSelectedAllocation('solarKw', e.target.value, { clampAndSyncInput: true });
  });

  document.getElementById('bess-kwh-slider').addEventListener('input', (e) => {
    updateSelectedAllocation('bessKwh', e.target.value, { clampAndSyncInput: true });
  });
  const bessInput = document.getElementById('bess-kwh-input');
  bessInput.addEventListener('input', (e) => {
    updateSelectedAllocation('bessKwh', e.target.value, { clampAndSyncInput: false });
  });
  bessInput.addEventListener('change', (e) => {
    updateSelectedAllocation('bessKwh', e.target.value, { clampAndSyncInput: true });
  });
  bessInput.addEventListener('blur', (e) => {
    updateSelectedAllocation('bessKwh', e.target.value, { clampAndSyncInput: true });
  });

  document.getElementById('settle-selected-btn').addEventListener('click', () => {
    settleEntityById(state.selectedEntityId);
  });

  document.getElementById('simulate-iot-btn').addEventListener('click', () => {
    state.telemetryPulseIndex = (state.telemetryPulseIndex + 1) % state.telemetryMultipliers.length;
    const mult = getTelemetryMultiplier();
    const label =
      mult > 1
        ? `High-Irradiance Pulse (${mult.toFixed(2)}x)`
        : mult < 1
        ? `Cloud Transient (${mult.toFixed(2)}x • BESS compensating)`
        : `Nominal (1.00x irradiance)`;
    document.getElementById('iot-pulse-status').textContent = `Telemetry: ${label} • ABT synced`;
    renderBillingModule();
    renderGlobalKpis();
    announce(`IoT telemetry pulse updated: ${label}. All entity offsets recalculated.`);
  });

  const addDialog = document.getElementById('add-entity-dialog');
  document.getElementById('open-add-entity-btn').addEventListener('click', () => {
    addDialog.showModal();
  });

  document.getElementById('add-entity-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    const st = String(fd.get('state') || 'Rajasthan');
    const category = String(fd.get('category') || 'Industrial HT');
    const monthlyLoadKwh = Number(fd.get('monthlyLoadKwh')) || 75000;
    const gridTariffInr = Number(fd.get('gridTariffInr')) || 8.8;
    const solarKw = Number(fd.get('solarKw')) || 350;
    const bessKwh = Number(fd.get('bessKwh')) || 200;
    const todSurchargePct = Number(fd.get('todSurchargePct')) || 15;

    if (!name) return;

    const defaults = STATE_DEFAULTS[st] || STATE_DEFAULTS.Rajasthan;
    const isFlat = category === 'Residential RWA';
    const newEntity = {
      id: `ent-${Date.now()}`,
      name,
      state: st,
      discom: defaults.discom,
      category,
      useCase: isFlat ? 'flats' : category === 'Commercial' ? 'multicity' : 'industrial',
      locationTier: isFlat ? 'Metro' : 'Industrial Estate',
      bessApplicable: !isFlat,
      regulation: defaults.regulation,
      meterType: 'ABT Smart Gateway (RS-485)',
      monthlyLoadKwh,
      gridTariffInr,
      todSurchargePct: isFlat ? 0 : todSurchargePct,
      solarKw,
      bessKwh: isFlat ? 0 : bessKwh,
      solarYieldPerKw: defaults.yield,
      ppaRateInr: 4.15,
      cssWaiverPct: defaults.cssWaiver,
      riskNote: 'Newly onboarded single-window VNM/GEOA entity',
      settlementRail: 'Bharat Connect (BBPS)',
      settlementStatus: 'Pending',
      settledAt: null,
    };

    state.entities.unshift(newEntity);
    state.selectedEntityId = newEntity.id;
    state.billingFilterState = 'ALL';
    document.getElementById('billing-state-filter').value = 'ALL';
    form.reset();
    addDialog.close();
    renderBillingModule();
    renderGlobalKpis();
    announce(`Added entity "${name}" (${st} / ${defaults.discom}) to billing ledger.`);
  });
}

// ============================================================================
// MODULE 2: INDUSTRIAL & FACTORY CARBON CREDIT ENGINE
// ============================================================================
function computeCarbonModel() {
  const c = state.carbon;
  const cea = CEA_VERSIONS[c.ceaVersionId] || CEA_VERSIONS.v22;
  const cbamQ = CBAM_QUARTERS[c.cbamQuarterId] || CBAM_QUARTERS.q3;

  const pf = Math.max(0.6, Math.min(1.0, Number(c.powerFactor) || 0.85));
  const reading = Math.max(100, Number(c.meterReading) || 100000);
  const tonnes = Math.max(1, Number(c.productionTonnes) || 100);
  const exportPct = Math.max(0, Math.min(100, Number(c.euExportSharePct) || 0));
  const rePct = Math.max(0, Math.min(100, Number(c.physicalReSharePct) || 0));

  const isKvah = c.meterUnit === 'kVAh';
  const activeKwh = isKvah ? reading * pf : reading;
  const apparentKvah = isKvah ? reading : reading / pf;
  const overstatementPct = (1 / pf - 1) * 100;

  const activeMwhMonthly = activeKwh / 1000;
  const baselineScope2Tco2Monthly = activeMwhMonthly * cea.factor;
  const erroneousKvahTco2Monthly = (apparentKvah / 1000) * cea.factor;

  const physicalReMwhMonthly = activeMwhMonthly * (rePct / 100);
  const avoidedTco2Monthly = physicalReMwhMonthly * cea.factor;
  const avoidedTco2Annual = avoidedTco2Monthly * 12;

  const geiDropPerTonne = avoidedTco2Monthly / tonnes;
  const cbamProtectedTco2Annual = avoidedTco2Annual * (exportPct / 100);
  const cbamSavingsEurAnnual = cbamProtectedTco2Annual * cbamQ.eurPerTonne;
  const cbamSavingsInrAnnual = cbamSavingsEurAnnual * MARKET_CONSTANTS.inrPerEur;

  const recMonthlyCostInr = physicalReMwhMonthly * MARKET_CONSTANTS.domesticRecPriceInr;
  const irecMonthlyCostInr =
    physicalReMwhMonthly * MARKET_CONSTANTS.irecPriceUsd * MARKET_CONSTANTS.inrPerUsd;

  return {
    cea,
    cbamQ,
    pf,
    isKvah,
    activeKwh,
    apparentKvah,
    overstatementPct,
    baselineScope2Tco2Monthly,
    erroneousKvahTco2Monthly,
    physicalReMwhMonthly,
    avoidedTco2Monthly,
    avoidedTco2Annual,
    geiDropPerTonne,
    cbamProtectedTco2Annual,
    cbamSavingsEurAnnual,
    cbamSavingsInrAnnual,
    recMonthlyCostInr,
    irecMonthlyCostInr,
  };
}

function renderCarbonModule() {
  const m = computeCarbonModel();
  const c = state.carbon;

  document.getElementById('active-cea-badge').textContent = `${m.cea.factor.toFixed(
    3
  )} tCO2/MWh (${m.cea.id.toUpperCase()})`;

  document.getElementById('carbon-active-kwh').textContent = `${formatNum(Math.round(m.activeKwh))} kWh`;
  document.getElementById('carbon-baseline-tco2').textContent = `${m.baselineScope2Tco2Monthly.toFixed(
    2
  )} tCO2e/mo`;
  document.getElementById('carbon-avoided-tco2').textContent = `${m.avoidedTco2Monthly.toFixed(
    2
  )} tCO2e/mo`;
  document.getElementById('carbon-cbam-savings-eur').textContent = `${formatEur(
    m.cbamSavingsEurAnnual
  )} / yr`;

  document.getElementById('phy-gei-drop').textContent = `${m.geiDropPerTonne.toFixed(3)} tCO2e/t`;
  document.getElementById('phy-annual-tco2').textContent = `${m.avoidedTco2Annual.toFixed(1)} tCO2e/yr`;
  document.getElementById('phy-cbam-inr').textContent = `${formatInr(m.cbamSavingsInrAnnual)} / yr`;
  document.getElementById('rec-equiv-cost').textContent = `${formatInr(m.recMonthlyCostInr)} / mo`;
  document.getElementById('irec-equiv-cost').textContent = `${formatInr(m.irecMonthlyCostInr)} / mo`;

  const banner = document.getElementById('kvah-warning-banner');
  if (m.isKvah) {
    banner.className = 'diagnostic-alert is-warning';
    banner.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = `kVAh Billing Trap Detected (+${m.overstatementPct.toFixed(2)}% Overstatement Risk): `;
    const span = document.createElement('span');
    span.textContent = `Converting ${formatNum(Math.round(m.apparentKvah))} kVAh at ${m.pf.toFixed(
      2
    )} PF yields ${formatNum(Math.round(m.activeKwh))} active kWh (${m.baselineScope2Tco2Monthly.toFixed(
      2
    )} tCO2e/mo vs. erroneous ${m.erroneousKvahTco2Monthly.toFixed(
      2
    )} tCO2e/mo if unadjusted).`;
    banner.append(strong, span);
  } else {
    banner.className = 'diagnostic-alert is-safe';
    banner.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = 'Active Energy (kWh) Verified: ';
    const span = document.createElement('span');
    span.textContent = `Using active kWh avoids the DISCOM kVAh trap (+${m.overstatementPct.toFixed(
      2
    )}% overstatement at ${m.pf.toFixed(2)} PF). Unbundled RECs/I-RECs still yield €0 CBAM and 0.000 CCTS GEI credit.`;
    banner.append(strong, span);
  }

  document.getElementById('physical-re-slider').value = String(c.physicalReSharePct);
  document.getElementById('physical-re-input').value = String(c.physicalReSharePct);
}

function loadFacilityPreset(facilityId) {
  const fac = INDUSTRIAL_FACILITIES.find((f) => f.id === facilityId);
  if (!fac) return;

  state.carbon.facilityId = fac.id;
  state.carbon.meterUnit = fac.meterUnit;
  state.carbon.meterReading = fac.monthlyMeterReading;
  state.carbon.powerFactor = fac.powerFactor;
  state.carbon.productionTonnes = fac.productionTonnes;
  state.carbon.euExportSharePct = fac.euExportSharePct;
  state.carbon.physicalReSharePct = fac.physicalReSharePct;
  state.carbon.cbamQuarterId = fac.cbamQuarter;

  document.getElementById('meter-unit-select').value = fac.meterUnit;
  document.getElementById('carbon-reading-input').value = String(fac.monthlyMeterReading);
  document.getElementById('power-factor-input').value = String(fac.powerFactor);
  document.getElementById('production-tonnes-input').value = String(fac.productionTonnes);
  document.getElementById('eu-export-input').value = String(fac.euExportSharePct);
  document.getElementById('cbam-quarter-select').value = fac.cbamQuarter;

  renderCarbonModule();
}

function setupCarbonEvents() {
  loadFacilityPreset(state.carbon.facilityId);

  document.getElementById('facility-select').addEventListener('change', (e) => {
    loadFacilityPreset(e.target.value);
    announce(`Loaded industrial facility preset.`);
  });

  document.getElementById('cea-version-select').addEventListener('change', (e) => {
    state.carbon.ceaVersionId = e.target.value;
    renderCarbonModule();
    renderBillingModule();
    renderGlobalKpis();
    announce(`Switched CEA Grid Emission Factor to ${CEA_VERSIONS[e.target.value].label}.`);
  });

  document.getElementById('meter-unit-select').addEventListener('change', (e) => {
    state.carbon.meterUnit = e.target.value;
    renderCarbonModule();
    announce(`Billing unit switched to ${e.target.value}.`);
  });

  document.getElementById('carbon-reading-input').addEventListener('input', (e) => {
    state.carbon.meterReading = Number(e.target.value) || 0;
    renderCarbonModule();
  });

  document.getElementById('power-factor-input').addEventListener('input', (e) => {
    state.carbon.powerFactor = Number(e.target.value) || 0.85;
    renderCarbonModule();
  });

  document.getElementById('production-tonnes-input').addEventListener('input', (e) => {
    state.carbon.productionTonnes = Number(e.target.value) || 1;
    renderCarbonModule();
  });

  document.getElementById('eu-export-input').addEventListener('input', (e) => {
    state.carbon.euExportSharePct = Number(e.target.value) || 0;
    renderCarbonModule();
  });

  document.getElementById('cbam-quarter-select').addEventListener('change', (e) => {
    state.carbon.cbamQuarterId = e.target.value;
    renderCarbonModule();
  });

  const updateReShare = (val) => {
    state.carbon.physicalReSharePct = Math.max(0, Math.min(100, Number(val) || 0));
    renderCarbonModule();
  };

  document.getElementById('physical-re-slider').addEventListener('input', (e) => updateReShare(e.target.value));
  document.getElementById('physical-re-input').addEventListener('input', (e) => updateReShare(e.target.value));

  document.getElementById('generate-assessment-btn').addEventListener('click', () => {
    const fac = INDUSTRIAL_FACILITIES.find((f) => f.id === state.carbon.facilityId) || INDUSTRIAL_FACILITIES[0];
    const m = computeCarbonModel();
    const serial = `LITT-MRV-${Math.floor(1000 + Math.random() * 8999)}`;

    state.latestAssessment = {
      serial,
      facilityName: fac.name,
      ceaLabel: m.cea.label,
      avoidedMonthlyTco2: m.avoidedTco2Monthly,
      avoidedAnnualTco2: m.avoidedTco2Annual,
      cbamSavingsEurAnnual: m.cbamSavingsEurAnnual,
      geiDropPerTonne: m.geiDropPerTonne,
      pushed: false,
    };

    const body = document.getElementById('assessment-report-body');
    body.innerHTML = '';
    const p1 = document.createElement('p');
    const b1 = document.createElement('strong');
    b1.textContent = `Assessment ${serial} — ${fac.name}`;
    p1.append(b1);

    const p2 = document.createElement('p');
    p2.textContent = `Using ${m.cea.label}, ${state.carbon.physicalReSharePct}% physical GEOA/BESS delivery avoids ${m.avoidedTco2Monthly.toFixed(
      2
    )} tCO2e/month (${m.avoidedTco2Annual.toFixed(
      1
    )} tCO2e/yr), cuts CCTS Scope 2 GEI by ${m.geiDropPerTonne.toFixed(
      3
    )} tCO2e/t, and protects ${formatEur(m.cbamSavingsEurAnnual)}/yr in EU CBAM exposure.`;

    body.append(p1, p2);
    const badge = document.getElementById('assessment-status-badge');
    badge.textContent = `Verified (${serial})`;
    badge.className = 'badge badge-emerald';

    document.getElementById('push-to-marketplace-btn').disabled = false;
    announce(`Generated Verified CCTS/CBAM Assessment ${serial}.`);
  });

  document.getElementById('push-to-marketplace-btn').addEventListener('click', () => {
    const a = state.latestAssessment;
    if (!a || a.pushed) return;

    const newLotId = `LOT-MRV-${Date.now().toString().slice(-4)}`;
    const qty = Math.max(10, Math.round(a.avoidedMonthlyTco2));
    const newLot = {
      id: newLotId,
      title: `${a.facilityName.split('(')[0].trim()} — Verified Physical Offset`,
      instrument: 'Physical RE + BESS',
      registry: 'SLDC / GOAR + ACVA MRV',
      vintage: 'Q4 2026',
      unit: 'tCO2e (Physical Scope 2)',
      priceInr: 2380,
      priceUsd: 27.67,
      priceBasis: 'Indicative Bilateral MRV Price',
      isSimulated: true,
      availableQty: qty,
      multiplier: 'CBAM + CCTS Eligible',
      cbamEligible: true,
      cctsGeiEligible: true,
      rcoEligible: true,
      location: 'Facility-Matched GEOA Corridor',
      methodology: `${a.ceaLabel} • Assessment ${a.serial}`,
      summary: `Pushed directly from Module 2 Assessment ${a.serial} (indicative bilateral MRV price): ${qty} tCO2e/mo verified physical Scope 2 reduction.`,
      sourceUrl: 'https://beeindia.gov.in/',
    };

    state.marketLots.unshift(newLot);
    state.selectedLotId = newLotId;
    a.pushed = true;
    document.getElementById('push-to-marketplace-btn').disabled = true;

    renderMarketplaceModule();
    activateView('trade');
    announce(`Pushed ${qty} tCO2e physical offset lot (${newLotId}) into Trade Desk.`);
  });
}

// ============================================================================
// MODULE 3: INTEGRATED CARBON CREDIT & GREEN ATTRIBUTE MARKETPLACE
// ============================================================================
function getFilteredLots() {
  const q = state.marketSearch.trim().toLowerCase();
  return state.marketLots.filter((lot) => {
    const matchInstr =
      state.marketFilterInstrument === 'ALL' || lot.instrument === state.marketFilterInstrument;
    const matchCbam = !state.marketCbamOnly || lot.cbamEligible || lot.cctsGeiEligible;
    const matchQuery =
      !q ||
      lot.title.toLowerCase().includes(q) ||
      lot.registry.toLowerCase().includes(q) ||
      lot.methodology.toLowerCase().includes(q) ||
      lot.summary.toLowerCase().includes(q);
    return matchInstr && matchCbam && matchQuery;
  });
}

function openLotDetailDialog(lotId) {
  const lot = state.marketLots.find((l) => l.id === lotId);
  if (!lot) return;

  state.inspectedLotId = lotId;
  document.getElementById('lot-detail-title').textContent = `${lot.id} • ${lot.title}`;
  const container = document.getElementById('lot-detail-content');
  container.innerHTML = '';

  const rows = [
    ['Registry & Standard', lot.registry],
    ['Instrument Type', lot.instrument],
    ['Vintage & Unit', `${lot.vintage} • ${lot.unit}`],
    [lot.priceBasis || 'Reference Price', `${formatInr(lot.priceInr)} ($${lot.priceUsd.toFixed(2)})`],
    ['Available Supply', `${formatNum(lot.availableQty)} units`],
    ['Multiplier / Eligibility', `${lot.multiplier} | CBAM: ${lot.cbamEligible ? 'Yes' : 'No'} | CCTS GEI: ${lot.cctsGeiEligible ? 'Yes' : 'No'}`],
    ['Location', lot.location],
    ['Methodology', lot.methodology],
    ['Notes', lot.summary],
  ];

  const dl = document.createElement('dl');
  dl.className = 'order-summary';
  for (const [k, v] of rows) {
    const wrap = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    wrap.append(dt, dd);
    dl.appendChild(wrap);
  }
  if (lot.sourceUrl) {
    const srcWrap = document.createElement('div');
    const srcDt = document.createElement('dt');
    srcDt.textContent = 'Primary Source';
    const srcDd = document.createElement('dd');
    const a = document.createElement('a');
    a.href = lot.sourceUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.className = 'source-link-inline';
    a.textContent = 'Open official reference ↗';
    srcDd.appendChild(a);
    srcWrap.append(srcDt, srcDd);
    dl.appendChild(srcWrap);
  }
  container.appendChild(dl);

  document.getElementById('lot-detail-dialog').showModal();
}

function renderMarketLots() {
  const grid = document.getElementById('market-lots-grid');
  while (grid.firstChild) grid.removeChild(grid.firstChild);

  const lots = getFilteredLots();
  document.getElementById('visible-lots-badge').textContent = `${lots.length} ${
    lots.length === 1 ? 'lot' : 'lots'
  } available`;

  for (const lot of lots) {
    const card = document.createElement('article');
    card.className = 'lot-card';
    card.dataset.lotId = lot.id;
    card.tabIndex = 0;
    if (lot.featured) {
      card.classList.add('is-featured');
    }
    if (lot.id === state.selectedLotId) {
      card.classList.add('is-selected');
    }

    const selectThisLot = () => {
      state.selectedLotId = lot.id;
      renderMarketplaceModule();
    };
    card.addEventListener('click', selectThisLot);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectThisLot();
      }
    });

    const top = document.createElement('div');
    const reg = document.createElement('span');
    reg.className = 'lot-registry';
    reg.textContent = `${lot.registry} • ${lot.vintage}`;

    const h4 = document.createElement('h4');
    h4.className = 'lot-title';
    h4.textContent = lot.title;

    const badges = document.createElement('div');
    badges.className = 'lot-badges';

    if (lot.featured) {
      const bFlag = document.createElement('span');
      bFlag.className = 'badge badge-flagship';
      bFlag.textContent = '★ Flagship • Litt Physical';
      badges.appendChild(bFlag);
    }

    const b1 = document.createElement('span');
    b1.className = 'badge badge-sky';
    b1.textContent = lot.multiplier;
    badges.appendChild(b1);

    if (lot.cbamEligible) {
      const b2 = document.createElement('span');
      b2.className = 'badge badge-emerald';
      b2.textContent = 'CBAM Physical';
      badges.appendChild(b2);
    }
    if (lot.cctsGeiEligible) {
      const b3 = document.createElement('span');
      b3.className = 'badge badge-emerald';
      b3.textContent = 'CCTS GEI';
      badges.appendChild(b3);
    }
    if (lot.isSimulated) {
      const bSim = document.createElement('span');
      bSim.className = 'badge badge-amber';
      bSim.textContent = 'Indicative';
      badges.appendChild(bSim);
    }

    top.append(reg, h4, badges);

    const priceRow = document.createElement('div');
    priceRow.className = 'lot-price-row';
    const priceWrap = document.createElement('div');
    const price = document.createElement('span');
    price.className = 'lot-price tabular';
    price.textContent = `${formatInr(lot.priceInr)} ($${lot.priceUsd.toFixed(2)})`;
    const basis = document.createElement('span');
    basis.className = 'subline';
    basis.textContent = lot.priceBasis || 'Reference Price';
    priceWrap.append(price, basis);
    const avail = document.createElement('span');
    avail.className = 'subline tabular';
    avail.textContent = `${formatNum(lot.availableQty)} avail.`;
    priceRow.append(priceWrap, avail);

    const actions = document.createElement('div');
    actions.className = 'lot-actions';

    const inspectBtn = document.createElement('button');
    inspectBtn.type = 'button';
    inspectBtn.className = 'btn btn-secondary btn-sm';
    inspectBtn.textContent = 'Details';
    inspectBtn.setAttribute('aria-label', `Inspect metadata for ${lot.title}`);
    inspectBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openLotDetailDialog(lot.id);
    });

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'btn btn-primary btn-sm';
    selectBtn.textContent = lot.id === state.selectedLotId ? 'Selected' : 'Trade Lot';
    selectBtn.setAttribute('aria-label', `Select ${lot.title} for trade`);
    selectBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      selectThisLot();
    });

    actions.append(inspectBtn, selectBtn);
    card.append(top, priceRow, actions);
    grid.appendChild(card);
  }
}

function renderPortfolioTable() {
  const list = document.getElementById('portfolio-list');
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);

  const totalUnits = state.portfolio.reduce((acc, p) => acc + p.qty, 0);
  document.getElementById('portfolio-total-badge').textContent = `${formatNum(totalUnits)} units held`;

  if (state.portfolio.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'subline';
    empty.textContent = 'No holdings yet. Buy any credit or REC lot to populate your portfolio.';
    list.appendChild(empty);
    return;
  }

  for (const item of state.portfolio) {
    const row = document.createElement('div');
    row.className = 'portfolio-row';
    row.setAttribute('role', 'listitem');
    row.dataset.portfolioLotId = item.lotId;

    const info = document.createElement('div');
    info.className = 'portfolio-info';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const sub = document.createElement('span');
    sub.className = 'subline';
    sub.textContent = `${item.registry} • ${item.instrument}`;
    info.append(title, sub);

    const nums = document.createElement('div');
    nums.className = 'portfolio-nums tabular';
    nums.innerHTML = `<span><strong>${formatNum(item.qty)}</strong> units</span><span>@ ${formatInr(item.currentPriceInr)}</span><span class="accent-text"><strong>${formatInr(item.qty * item.currentPriceInr)}</strong></span>`;

    const btns = document.createElement('div');
    btns.className = 'portfolio-btns';

    const sellBtn = document.createElement('button');
    sellBtn.type = 'button';
    sellBtn.className = 'btn btn-secondary btn-sm';
    sellBtn.textContent = 'Sell';
    sellBtn.addEventListener('click', () => {
      state.selectedLotId = item.lotId;
      setTradeMode('SELL');
    });

    const retireBtn = document.createElement('button');
    retireBtn.type = 'button';
    retireBtn.className = 'btn btn-primary btn-sm';
    retireBtn.textContent = 'Retire';
    retireBtn.addEventListener('click', () => {
      state.selectedLotId = item.lotId;
      setTradeMode('RETIRE');
    });

    btns.append(sellBtn, retireBtn);
    row.append(info, nums, btns);
    list.appendChild(row);
  }
}

function clearTradeValidationMsg() {
  const errEl = document.getElementById('trade-validation-msg');
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = '';
  }
}

function setTradeMode(mode) {
  state.tradeMode = mode;
  clearTradeValidationMsg();
  const radios = document.querySelectorAll('input[name="tradeMode"]');
  for (const r of radios) {
    r.checked = r.value === mode;
  }
  renderTradeDesk();
}

function renderTradeDesk() {
  const select = document.getElementById('trade-lot-select');
  while (select.firstChild) select.removeChild(select.firstChild);

  const sourceLots =
    state.tradeMode === 'BUY'
      ? state.marketLots
      : state.marketLots.filter((l) => state.portfolio.some((p) => p.lotId === l.id && p.qty > 0));

  if (sourceLots.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No held lots available';
    select.appendChild(opt);
  } else {
    if (!sourceLots.some((l) => l.id === state.selectedLotId)) {
      state.selectedLotId = sourceLots[0].id;
    }
    for (const lot of sourceLots) {
      const opt = document.createElement('option');
      opt.value = lot.id;
      opt.textContent = `${lot.title} (${formatInr(lot.priceInr)})`;
      opt.selected = lot.id === state.selectedLotId;
      select.appendChild(opt);
    }
  }

  const activeLot = sourceLots.find((l) => l.id === state.selectedLotId);
  const held = activeLot ? state.portfolio.find((p) => p.lotId === activeLot.id) : null;
  const qty = Math.max(0, Number.parseInt(document.getElementById('trade-qty-input').value, 10) || 0);

  const modeBadge = document.getElementById('trade-mode-badge');
  const benField = document.getElementById('beneficiary-field');
  const submitBtn = document.getElementById('execute-trade-btn');

  if (state.tradeMode === 'BUY') {
    modeBadge.textContent = 'BUY ORDER';
    modeBadge.className = 'badge badge-sky';
    benField.hidden = true;
    submitBtn.textContent = 'Execute Buy Order';
  } else if (state.tradeMode === 'SELL') {
    modeBadge.textContent = 'SELL ORDER';
    modeBadge.className = 'badge badge-amber';
    benField.hidden = true;
    submitBtn.textContent = 'Execute Sell Order';
  } else {
    modeBadge.textContent = 'RETIREMENT';
    modeBadge.className = 'badge badge-emerald';
    benField.hidden = false;
    submitBtn.textContent = 'Retire Credits & Issue Certificate';
  }

  if (activeLot) {
    document.getElementById('order-unit-price').textContent = formatInr(activeLot.priceInr);
    const avail = state.tradeMode === 'BUY' ? activeLot.availableQty : held?.qty ?? 0;
    document.getElementById('order-avail-qty').textContent = `${formatNum(avail)} units`;
    document.getElementById('order-total-value').textContent =
      state.tradeMode === 'RETIRE' ? '₹0 (Permanent Retirement)' : formatInr(qty * activeLot.priceInr);
    submitBtn.disabled = false;
  } else {
    document.getElementById('order-unit-price').textContent = '₹0';
    document.getElementById('order-avail-qty').textContent = '0 units';
    document.getElementById('order-total-value').textContent = '₹0';
    submitBtn.disabled = true;
  }

  document.getElementById('market-wallet-display').textContent = formatInr(state.walletInr);
}

function renderLedger() {
  const ul = document.getElementById('transaction-ledger');
  while (ul.firstChild) ul.removeChild(ul.firstChild);

  for (const tx of state.ledger.slice(0, 8)) {
    const li = document.createElement('li');
    li.className = 'ledger-item';
    const top = document.createElement('div');
    const b = document.createElement('strong');
    b.textContent = `${tx.type} • ${tx.qty} units — ${tx.lotTitle}`;
    top.appendChild(b);

    const sub = document.createElement('div');
    sub.className = 'subline';
    sub.textContent = `${tx.id} • ${
      tx.type === 'RETIRE' ? tx.note : `${formatInr(tx.amountInr)} • ${tx.note}`
    } • ${tx.timestamp}`;

    li.append(top, sub);
    ul.appendChild(li);
  }
}

function renderMarketplaceModule() {
  renderMarketLots();
  renderPortfolioTable();
  renderTradeDesk();
  renderLedger();
}

function showRetirementCertificate(cert) {
  const box = document.getElementById('retire-cert-content');
  box.innerHTML = '';

  const heading = document.createElement('p');
  const strong = document.createElement('strong');
  strong.textContent = `Certificate Serial: ${cert.serial}`;
  heading.appendChild(strong);

  const dl = document.createElement('dl');
  const entries = [
    ['Beneficiary Entity', cert.beneficiary],
    ['Retired Instrument', cert.lotTitle],
    ['Registry', cert.registry],
    ['Quantity Retired', `${formatNum(cert.qty)} units (${cert.unit})`],
    ['Timestamp', cert.timestamp],
    ['Status', 'Permanently Cancelled / Retired on Registry'],
  ];

  for (const [k, v] of entries) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }

  box.append(heading, dl);
  document.getElementById('retire-cert-dialog').showModal();
}

function setupMarketplaceEvents() {
  document.getElementById('market-instrument-filter').addEventListener('change', (e) => {
    state.marketFilterInstrument = e.target.value;
    renderMarketLots();
  });

  document.getElementById('market-search-input').addEventListener('input', (e) => {
    state.marketSearch = e.target.value;
    renderMarketLots();
  });

  document.getElementById('filter-cbam-only').addEventListener('change', (e) => {
    state.marketCbamOnly = e.target.checked;
    renderMarketLots();
  });

  for (const r of document.querySelectorAll('input[name="tradeMode"]')) {
    r.addEventListener('change', (e) => {
      setTradeMode(e.target.value);
    });
  }

  document.getElementById('trade-lot-select').addEventListener('change', (e) => {
    state.selectedLotId = e.target.value;
    clearTradeValidationMsg();
    renderTradeDesk();
  });

  document.getElementById('trade-qty-input').addEventListener('input', () => {
    renderTradeDesk();
  });

  document.getElementById('lot-detail-select-btn').addEventListener('click', () => {
    if (state.inspectedLotId) {
      state.selectedLotId = state.inspectedLotId;
      renderMarketplaceModule();
    }
    document.getElementById('lot-detail-dialog').close();
  });

  document.getElementById('trade-order-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const errEl = document.getElementById('trade-validation-msg');
    errEl.hidden = true;
    errEl.textContent = '';

    const lot = state.marketLots.find((l) => l.id === state.selectedLotId);
    const qty = Number.parseInt(document.getElementById('trade-qty-input').value, 10);
    if (!lot || !Number.isInteger(qty) || qty <= 0) {
      errEl.textContent = 'Select a valid lot and enter a positive integer quantity.';
      errEl.hidden = false;
      return;
    }

    const stamp = new Date().toISOString().slice(11, 16) + ' UTC';
    const txnId = `TXN-2026-${Math.floor(1000 + Math.random() * 8999)}`;

    if (state.tradeMode === 'BUY') {
      const total = qty * lot.priceInr;
      if (qty > lot.availableQty) {
        errEl.textContent = `Requested quantity (${qty}) exceeds available market lot (${lot.availableQty}).`;
        errEl.hidden = false;
        return;
      }
      if (total > state.walletInr) {
        errEl.textContent = `Order value (${formatInr(total)}) exceeds available treasury (${formatInr(
          state.walletInr
        )}).`;
        errEl.hidden = false;
        return;
      }

      state.walletInr -= total;
      lot.availableQty -= qty;

      const existing = state.portfolio.find((p) => p.lotId === lot.id);
      if (existing) {
        existing.qty += qty;
      } else {
        state.portfolio.push({
          lotId: lot.id,
          title: lot.title,
          instrument: lot.instrument,
          registry: lot.registry,
          unit: lot.unit,
          qty,
          avgCostInr: lot.priceInr,
          currentPriceInr: lot.priceInr,
        });
      }

      state.ledger.unshift({
        id: txnId,
        type: 'BUY',
        lotTitle: lot.title,
        qty,
        amountInr: total,
        timestamp: stamp,
        note: `Acquired on ${lot.registry}`,
      });

      announce(`Bought ${qty} units of ${lot.title} for ${formatInr(total)}.`);
    } else if (state.tradeMode === 'SELL') {
      const holding = state.portfolio.find((p) => p.lotId === lot.id);
      if (!holding || qty > holding.qty) {
        errEl.textContent = `Sell quantity (${qty}) exceeds held portfolio (${holding?.qty ?? 0}).`;
        errEl.hidden = false;
        return;
      }

      const proceeds = qty * lot.priceInr;
      state.walletInr += proceeds;
      lot.availableQty += qty;
      holding.qty -= qty;
      if (holding.qty === 0) {
        state.portfolio = state.portfolio.filter((p) => p.lotId !== lot.id);
      }

      state.ledger.unshift({
        id: txnId,
        type: 'SELL',
        lotTitle: lot.title,
        qty,
        amountInr: proceeds,
        timestamp: stamp,
        note: `Liquidated to treasury`,
      });

      announce(`Sold ${qty} units of ${lot.title} for ${formatInr(proceeds)}.`);
    } else {
      const holding = state.portfolio.find((p) => p.lotId === lot.id);
      if (!holding || qty > holding.qty) {
        errEl.textContent = `Retire quantity (${qty}) exceeds held portfolio (${holding?.qty ?? 0}).`;
        errEl.hidden = false;
        return;
      }

      const beneficiary =
        document.getElementById('trade-beneficiary-input').value.trim() ||
        'Pune Auto Forge Plant';

      holding.qty -= qty;
      if (holding.qty === 0) {
        state.portfolio = state.portfolio.filter((p) => p.lotId !== lot.id);
      }
      if (isRecInstrument(lot.instrument)) {
        state.retiredRecMwh += qty;
      } else {
        state.retiredCarbonTco2 += qty;
      }

      const certSerial = `LITT-RET-2026-${Math.floor(10000 + Math.random() * 89999)}`;
      state.ledger.unshift({
        id: certSerial,
        type: 'RETIRE',
        lotTitle: lot.title,
        qty,
        amountInr: 0,
        timestamp: stamp,
        note: `Beneficiary: ${beneficiary}`,
      });

      showRetirementCertificate({
        serial: certSerial,
        beneficiary,
        lotTitle: lot.title,
        registry: lot.registry,
        unit: lot.unit,
        qty,
        timestamp: stamp,
      });

      announce(`Retired ${qty} units of ${lot.title} for ${beneficiary} (${certSerial}).`);
    }

    renderMarketplaceModule();
    renderGlobalKpis();
  });
}

// ============================================================================
// DIALOG CLOSE HELPERS & BOOTSTRAP
// ============================================================================
function setupDialogs() {
  for (const btn of document.querySelectorAll('[data-close-dialog]')) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.closeDialog;
      const dlg = id ? document.getElementById(id) : null;
      if (dlg && dlg.open) {
        dlg.close();
      }
    });
  }

  // Fallback light-dismiss where closedBy is unsupported
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    }
  }
}

function init() {
  setupThemeToggle();
  setupNavigation();
  setupTabs();
  setupDialogs();
  setupBillingEvents();
  setupCarbonEvents();
  setupMarketplaceEvents();

  renderBillingModule();
  renderCarbonModule();
  renderMarketplaceModule();
  renderGlobalKpis();
  activateView('home');
}

init();
