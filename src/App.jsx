import {
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  createContext,
  useContext,
  useSyncExternalStore,
  Fragment,
} from 'react';
import { createPortal } from 'react-dom';
import { projectLifecycle, LIFECYCLE_CONSTANTS } from './ukLifecycle.js';
import { legalStatePensionAge } from './ukLifecyclePerson.js';
import { justMeInputs } from './justMe.js';
import {
  SPENDING_ITEM_NEW,
  itemRetirement,
  itemWorking,
  spendingTotals,
  startingItems,
  withSpendingItems,
} from './spending.js';
import { solveCoverGap } from './ukProtection.js';
import { NI_THRESHOLDS } from './ukNationalInsurance.js';
import {
  optimalEmployeePensionContribution,
  taperedAnnualAllowance,
  estimatePensionWithdrawalTax,
} from './ukPension.js';
import { runMonteCarlo } from './ukMonteCarlo.js';
import { createMonteCarloPool } from './mcPool.js';
import {
  DB_NEW_SCHEME,
  DEFAULTS,
  LIFE_POLICY_NEW,
  PERSON_KEYS,
  inputsFromJson,
  inputsToJson,
} from './inputs.js';
import { FanChart } from './FanChart.jsx';
import { fmtGBPLarge, fmtWhole } from './formatters.js';
import { illustrativeAnnuityRate } from './ukAnnuity.js';
import { DB_CONSTANTS, dbPaymentFactor } from './ukDefinedBenefit.js';
import { lifeExpectancy, survivalToAge } from './ukMortality.js';
import { parseChangelog, parseRoadmap, inlineTokens } from './changelog.js';
import { Tour, TourButton } from './Tour.jsx';
import { tourSteps, shouldOfferTour, markTourSeen } from './tour.js';
import changelogMarkdown from '../CHANGELOG.md?raw';
import roadmapMarkdown from '../ROADMAP.md?raw';
import packageJson from '../package.json';

// ── Formatters ────────────────────────────────────────────────────────────────
const fmtGBP = (n) => `£${fmtWhole(Math.abs(n))}`;
const fmtPct = (n) => `${n.toFixed(1)}%`;
const fmtAge = (n) => `${n} yrs`;
const fmtYrs = (n) => `${n} yr${n === 1 ? '' : 's'}`;

// ── Constants ─────────────────────────────────────────────────────────────────
// ── Settings layout ───────────────────────────────────────────────────────────
// Four groups across the top — You, Partner (with a partner), Household and
// Assumptions — each with its own tabs. You and Partner hold only that
// person's inputs; Household what you share; Assumptions the economy, markets
// and the simulation.
const PERSON_TABS = ['Personal', 'Pension', 'State pension', 'Savings'];
const SETTINGS_GROUPS = [
  { scope: 'self', label: 'You', tabs: PERSON_TABS },
  { scope: 'partner', label: 'Partner', tabs: PERSON_TABS, couple: true },
  {
    scope: 'household',
    label: 'Household',
    tabs: ['Spending', 'Home & debts', 'Events', 'Retirement', 'Couple', 'Protection'],
  },
  { scope: 'assumptions', label: 'Assumptions', tabs: ['Economy', 'Investments', 'Monte Carlo'] },
];
// Tabs shown only when planning with a partner.
const COUPLE_TABS = new Set(['Couple', 'Protection']);
function tabsFor(scope, couple) {
  const group = SETTINGS_GROUPS.find((g) => g.scope === scope) ?? SETTINGS_GROUPS[0];
  return group.tabs.filter((t) => couple || !COUPLE_TABS.has(t));
}
// You and Partner share a tab (switching person keeps it); the other groups
// remember their own.
const tabGroup = (scope) => (scope === 'partner' ? 'self' : scope);
const FIRST_TABS = { self: 'Personal', household: 'Spending', assumptions: 'Economy' };

// One-line description of each settings tab, shown as a hover tooltip on its button.
const TAB_HELP = {
  Personal: 'Age, sex, retirement age, salary, working-hours changes and death-in-service',
  Pension:
    'Workplace pension contributions, pension pot, access age, tax-free lump sum and defined benefit schemes',
  'State pension': 'National Insurance years, state pension age, deferral and Class 3 top-up',
  Savings: 'ISA and GIA balances, the amount invested in the GIA, and student loan',
  Spending: 'Living costs while working, retirement spending, essential spending and guardrails',
  'Home & debts': 'Mortgage and other debts',
  Events: 'One-off windfalls and expenses at chosen ages',
  Retirement: 'How long to plan for, a lifetime annuity, and working longer if off track',
  Couple: 'Partnership, wills, spending on your own and your share of joint debts',
  Protection: 'Life cover policies and what the survivor would need',
  Economy: 'Inflation, wage growth, the Bank of England base rate and tax thresholds',
  Investments: 'Equity and bond returns, equity allocation and the glide path',
  'Monte Carlo': 'Trials, volatility, bear markets and crisis persistence',
};

// ── Couple mode ───────────────────────────────────────────────────────────────
// The partner's inputs laid over the shared ones, so editors and helpers
// written for one person work unchanged for the partner.
const partnerView = (p) => ({ ...p, ...p.partner });

const PLAN_OPTIONS = [
  { value: '', label: 'None' },
  { value: 'plan1', label: 'Plan 1 (pre-2012)' },
  { value: 'plan2', label: 'Plan 2 (post-2012)' },
  { value: 'plan4', label: 'Plan 4 (Scotland)' },
  { value: 'postgrad', label: 'Postgraduate' },
];

// Default palette
const SERIES_DEFAULT = [
  { key: 'pension', name: 'Pension (pre-tax)', color: '#4f8ef7', stackId: 'pos' },
  { key: 'isa', name: 'ISA', color: '#34d399', stackId: 'pos' },
  { key: 'gia', name: 'GIA', color: '#e8b84b', stackId: 'pos' },
  { key: 'mortgage', name: 'Mortgage', color: '#f43f5e', stackId: 'neg' },
  { key: 'unsecuredDebt', name: 'Unsecured Debt', color: '#fb923c', stackId: 'neg' },
  { key: 'studentLoan', name: 'Student Loan', color: '#a78bfa', stackId: 'neg' },
];

// Wong (2011) colourblind-safe palette — distinguishable for deuteranopia,
// protanopia, and tritanopia. Assets above axis; debts below.
const SERIES_HC = [
  { key: 'pension', name: 'Pension (pre-tax)', color: '#0072B2', stackId: 'pos' }, // blue
  { key: 'isa', name: 'ISA', color: '#009E73', stackId: 'pos' }, // bluish green
  { key: 'gia', name: 'GIA', color: '#F0E442', stackId: 'pos' }, // yellow
  { key: 'mortgage', name: 'Mortgage', color: '#D55E00', stackId: 'neg' }, // vermillion
  { key: 'unsecuredDebt', name: 'Unsecured Debt', color: '#CC79A7', stackId: 'neg' }, // pink
  { key: 'studentLoan', name: 'Student Loan', color: '#56B4E9', stackId: 'neg' }, // sky blue
];

// The calendar year the projection starts from — taken from the system clock so
// year labels (and the student-loan start year) stay correct as time passes.
// This is distinct from TAX_YEAR, the frozen 2026/27 tax regime the model uses.
const CURRENT_YEAR = new Date().getFullYear();

const LIFE_POLICY_TYPES = [
  { value: 'level', label: 'Level term' },
  { value: 'decreasing', label: 'Decreasing term' },
  { value: 'wholeOfLife', label: 'Whole of life' },
];
const LIFE_POLICY_LIVES = [
  { value: 'self', label: 'Your life' },
  { value: 'partner', label: "Your partner's life" },
  { value: 'joint', label: 'Joint (pays on the first death)' },
];

// Life cover policies for the engine (enabled ones, clamped).
function buildLifePolicies(p) {
  return (p.lifePolicies ?? [])
    .filter((pol) => pol.enabled !== false)
    .map((pol) => ({
      label: pol.label ?? '',
      type: pol.type,
      lifeOf: pol.lifeOf,
      sumAssured: Math.max(0, pol.sumAssured),
      termYears: clampInt(pol.termYears, 1, 60),
      monthlyPremium: Math.max(0, pol.monthlyPremium),
      inTrust: pol.inTrust !== false,
      payTo: pol.payTo === 'mortgage' ? 'mortgage' : 'savings',
    }));
}

// Guardrail sensitivity presets → (band, step) for the engine. Band is how far
// spending may drift from the sustainable rate before acting; step is the size
// of each annual cut/raise.
const GUARDRAIL_PRESETS = {
  gentle: { band: 0.25, step: 0.05 },
  standard: { band: 0.2, step: 0.1 },
  responsive: { band: 0.15, step: 0.1 },
};

// The legal state pension age for someone of `currentAge` now.
const legalSpaFor = (currentAge) => legalStatePensionAge(CURRENT_YEAR - currentAge);

// Fill in each person's state pension age from the law unless they chose one.
function withLegalStatePensionAge(s) {
  const fix = (v) => {
    const age = v.statePensionAgeOverride ?? legalSpaFor(v.currentAge);
    return v.statePensionAge === age ? v : { ...v, statePensionAge: age };
  };
  const self = fix(s);
  const partner = s.partner ? fix(s.partner) : s.partner;
  return self === s && partner === s.partner ? s : { ...self, partner };
}

// Engine options for the planned annuity (null when off). Essential sizing
// covers the essential-expenses figure, capped at the target (essentials above
// the target would be contradictory). rate null → illustrative table rate at
// the actual purchase age, resolved by the engine.
function buildAnnuity(p) {
  if (!p.annuityEnabled) return null;
  return {
    purchaseAge: p.annuityPurchaseAge,
    sizing: p.annuitySizing,
    amountReal:
      p.annuitySizing === 'essential'
        ? Math.min(p.essentialExpenses, p.targetNetExpenses)
        : p.annuityIncome,
    inflationLinked: p.annuityInflationLinked,
    rate: p.annuityRatePct == null ? null : p.annuityRatePct / 100,
    // Couple mode: whose pension buys it.
    owner: p.householdMode === 'couple' ? p.annuityOwner : 'self',
  };
}

// Engine inputs for one person, from their settings (p, or partnerView(p)).
function personProfile(v) {
  return {
    currentAge: v.currentAge,
    retirementAge: v.retirementAge,
    grossIncome: v.grossIncome,
    employeePensionRate: effectiveEmployeePensionRate(v),
    employerPensionRate: v.employerPensionPct / 100,
    employerMatch: v.employerMatch,
    employerMatchThreshold: v.employerMatchThreshold / 100,
    niContributionYears: v.niContributionYears,
    statePensionAge: v.statePensionAge,
    statePensionDeferralYears: v.statePensionDeferralYears,
    topUpStatePension: v.topUpStatePension,
    pensionAccessAge: v.pensionAccessAge,
    dbPensions: buildDbPensions(v),
    studentLoanPlan: v.studentLoanPlan || null,
    employmentChanges: v.employmentChanges,
    deathInServiceMultiple: v.deathInServiceMultiple ?? 0,
    takePCLS: v.takePCLS ?? true,
  };
}

// One person's own pots: pension, ISA, GIA and any student loan.
function personPots(v) {
  const pots = {
    pensionBalance: v.pensionBalance,
    isaBalance: v.isaBalance,
    giaBalance: v.giaBalance,
    giaCostBasis: Math.min(v.giaCostBasis, v.giaBalance),
  };
  if (v.studentLoanPlan && v.studentLoanBalance > 0) {
    pots.studentLoan = {
      balance: v.studentLoanBalance,
      repaymentStartYear: CURRENT_YEAR - v.studentLoanYears,
    };
  }
  return pots;
}

// How far household spending moves from living costs toward the retirement
// target while one of you has retired and the other still works.
const SPENDING_SHIFT = { working: 0, halfway: 0.5, retirement: 1 };

// Household spending (today's £) while one of you has retired and the other works.
// With itemised spending, each item moves on its own (spendingWhileOneWorksReal).
const spendingWhileOneWorksAmount = (p) =>
  p.spendingWhileOneWorksReal ??
  p.annualLivingExpenses +
    (SPENDING_SHIFT[p.spendingWhileOneWorks] ?? 0.5) *
      (p.targetNetExpenses - p.annualLivingExpenses);

// The projection's profile: you, plus — in couple mode — your partner and the
// household rules. `death` adds a "what if one of us dies?" scenario.
function buildProfile(p, death = null) {
  const profile = {
    ...personProfile(p),
    currentYear: CURRENT_YEAR,
    annualLivingExpenses: p.annualLivingExpenses,
    windfalls: p.windfalls,
    oneOffExpenses: p.oneOffExpenses,
  };
  if (p.householdMode !== 'couple') return profile;
  const pv = partnerView(p);
  return {
    ...profile,
    partner: { ...personProfile(pv), pots: personPots(pv) },
    partnership: p.partnership,
    willsToEachOther: p.willsToEachOther,
    survivorSpendingShare: p.survivorSpendingPct / 100,
    spendingShiftAtFirstRetirement: SPENDING_SHIFT[p.spendingWhileOneWorks] ?? 0.5,
    spendingWhileOneWorksReal: p.spendingWhileOneWorksReal ?? null,
    death,
    lifePolicies: buildLifePolicies(p),
  };
}

// The manual employee contribution percentage, floored at the employer's match
// threshold when matching is on: contributing less than the required minimum
// would forfeit the whole employer contribution, so we never let it go lower.
function manualEmployeePensionPct(p) {
  return p.employerMatch
    ? Math.max(p.employeePensionPct, p.employerMatchThreshold)
    : p.employeePensionPct;
}

// The employee salary-sacrifice rate the projection actually uses: either the
// (floored) manual slider value, or — in Auto mode — the tax-optimal rate solved
// from the current salary and employer contribution.
function effectiveEmployeePensionRate(p) {
  if (p.employeePensionAuto) {
    const db = dbFirstYear(p);
    return optimalEmployeePensionContribution(p.grossIncome, p.employerPensionPct / 100, {
      employerMatch: p.employerMatch,
      employerMatchThreshold: p.employerMatchThreshold / 100,
      netPayContributions: db.memberContribution,
      otherPensionInput: db.pensionInput,
    }).employeeRate;
  }
  return manualEmployeePensionPct(p) / 100;
}

// ── Defined benefit schemes ──────────────────────────────────────────────────
const DB_STATUS_OPTIONS = [
  { value: 'active', label: 'Still building it up' },
  { value: 'deferred', label: 'Left the scheme' },
  { value: 'inPayment', label: 'Already being paid' },
];

const DB_REVALUATION_OPTIONS = [
  { value: 'cpi+1.5', label: 'CPI + 1.5% (e.g. NHS 2015)' },
  { value: 'cpi+1.6', label: 'CPI + 1.6% (e.g. Teachers 2015)' },
  { value: 'cpi', label: 'CPI (e.g. LGPS)' },
  { value: 'earnings', label: 'With your pay (final salary)' },
];
const DB_REVALUATION = {
  'cpi+1.5': { basis: 'cpi', margin: 0.015 },
  'cpi+1.6': { basis: 'cpi', margin: 0.016 },
  cpi: { basis: 'cpi', margin: 0 },
  earnings: { basis: 'earnings' },
};

const DB_INCREASE_OPTIONS = [
  { value: 'cpi', label: 'In line with CPI' },
  { value: 'cpi-5', label: 'CPI, capped at 5%' },
  { value: 'cpi-2.5', label: 'CPI, capped at 2.5%' },
  { value: 'none', label: 'None (level)' },
];
const DB_INCREASE_CAP = { cpi: null, 'cpi-5': 0.05, 'cpi-2.5': 0.025, none: 0 };

const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));

// Enabled scheme cards → the engine's dbPensions (see ukDefinedBenefit.js).
function buildDbPensions(p) {
  return (p.dbPensions ?? [])
    .filter((s) => s.enabled !== false)
    .map((s) => ({
      label: s.label ?? '',
      status: s.status,
      pension: Math.max(0, s.pension),
      accrualRate: 1 / Math.max(10, s.accrualDenominator),
      memberContributionRate: Math.min(0.5, Math.max(0, s.memberContributionPct) / 100),
      inServiceRevaluation: DB_REVALUATION[s.inServiceRevaluation] ?? DB_REVALUATION.cpi,
      normalPensionAge: clampInt(s.normalPensionAge, 50, 75),
      ...(s.status === 'inPayment'
        ? {}
        : { paymentAge: clampInt(s.paymentAge, Math.max(50, p.currentAge), 80) }),
      earlyReductionPerYear: Math.min(0.2, Math.max(0, s.earlyReductionPct) / 100),
      lateIncreasePerYear: Math.min(0.2, Math.max(0, s.lateIncreasePct) / 100),
      deferredIncreaseCap: DB_INCREASE_CAP[s.deferredIncreases] ?? null,
      paymentIncreaseCap: DB_INCREASE_CAP[s.paymentIncreases] ?? null,
      lumpSum: s.lumpSum === 'max' ? 'max' : 'none',
      commutationFactor: Math.min(40, Math.max(1, s.commutationFactor)),
      automaticLumpSum: Math.max(0, s.automaticLumpSum ?? 0),
      survivorPensionShare: Math.min(1, Math.max(0, s.survivorPensionPct ?? 50) / 100),
      survivorPensionForUnmarriedPartner: (s.survivorUnmarried ?? 'yes') === 'yes',
    }));
}

// First-year DB figures at today's salary, for the DC contribution helpers:
// member contributions (net pay, so they lower taxable pay) and the pension
// input amount (16 × the year's build-up), which uses annual allowance.
function dbFirstYear(p) {
  let memberContribution = 0;
  let pensionInput = 0;
  for (const s of buildDbPensions(p)) {
    if (s.status !== 'active' || s.paymentAge <= p.currentAge) continue;
    memberContribution += s.memberContributionRate * p.grossIncome;
    pensionInput += DB_CONSTANTS.pensionInputFactor * s.accrualRate * p.grossIncome;
  }
  return {
    memberContribution: Math.round(memberContribution * 100) / 100,
    pensionInput: Math.round(pensionInput * 100) / 100,
  };
}

// First-year annual-allowance check for the MANUAL employee contribution: does
// employee + employer exceed the (tapered) £60k allowance at today's salary? The
// projection flags this per year but doesn't apply the charge; this surfaces it
// in the Pension tab. Returns { breached, total, allowance } (all £, first year).
function manualAllowanceStatus(p) {
  try {
    const employee = Math.round(p.grossIncome * (manualEmployeePensionPct(p) / 100) * 100) / 100;
    // Manual mode floors the employee at the match threshold, so a matched
    // employer is always paid in full; a fixed employer is always paid.
    const employer = Math.round(p.grossIncome * (p.employerPensionPct / 100) * 100) / 100;
    // Any DB scheme's build-up uses the same allowance, and its member
    // contributions (net pay) lower threshold income.
    const db = dbFirstYear(p);
    const total = Math.round((employee + employer + db.pensionInput) * 100) / 100;
    const thresholdIncome = Math.max(0, p.grossIncome - employee - db.memberContribution);
    const allowance = taperedAnnualAllowance(thresholdIncome, thresholdIncome + total);
    return { breached: total > allowance + 0.005, total, allowance, db: db.pensionInput > 0 };
  } catch {
    return { breached: false, total: 0, allowance: 0 };
  }
}

// ── Small components ──────────────────────────────────────────────────────────

// ── Theme ─────────────────────────────────────────────────────────────────────
const THEMES = [
  { value: 'dark', label: 'Dark', title: 'Dark — deep navy' },
  { value: 'hc', label: 'HC', title: 'High contrast — colourblind friendly' },
  { value: 'light', label: 'Light', title: 'Light' },
  { value: 'device', label: 'Auto', title: 'Follow device preference' },
];

// Module-level — not a hook, so direct DOM mutation is fine here.
// Called synchronously before setColorMode() so CSS variables are updated
// before any child useEffect (e.g. the canvas draw) reads them.
function applyDataTheme(value) {
  document.documentElement.dataset.theme =
    value === 'device'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : value;
}

// Layout by screen shape. Phones get a compact layout that keeps the chart in
// view while editing: 'landscape' (short and wide — chart beside the inputs) or
// 'portrait' (chart pinned above them). Everything else is 'desktop'.
function readLayout() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const layout = h <= 500 && w > h ? 'landscape' : w < 768 ? 'portrait' : 'desktop';
  return { layout, viewportWidth: w, viewportHeight: h };
}

function useLayout() {
  const [state, setState] = useState(readLayout);
  useEffect(() => {
    const onResize = () => {
      const next = readLayout();
      setState((prev) =>
        prev.layout === next.layout &&
        prev.viewportWidth === next.viewportWidth &&
        prev.viewportHeight === next.viewportHeight
          ? prev
          : next
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return state;
}

// True inside the compact (phone) layout. Lets deeply nested inputs adapt —
// step buttons on sliders, collapsed explanations — without prop drilling.
const CompactContext = createContext(false);

// Short GBP for tight spaces: £2.36m, £603k, £39.7k, £8,250.
function fmtGBPShort(n) {
  const a = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (a >= 1_000_000) return `${sign}£${(a / 1_000_000).toFixed(2)}m`;
  if (a >= 100_000) return `${sign}£${Math.round(a / 1_000)}k`;
  if (a >= 10_000) return `${sign}£${(a / 1_000).toFixed(1)}k`;
  return `${sign}£${fmtWhole(a)}`;
}

// Panel over the compact layout, rising from the bottom or (side = 'right')
// sliding in from the right. `modal` sheets dim the page and close on a tap
// outside; non-modal ones (the year detail) leave the chart usable, so another
// year can be tapped while one is open.
function Sheet({ title, onClose, modal = true, side = 'bottom', maxHeight = '88%', children }) {
  const right = side === 'right';
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      onClick={modal ? onClose : undefined}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        flexDirection: right ? 'row' : 'column',
        justifyContent: 'flex-end',
        background: modal ? 'rgba(0, 0, 0, 0.45)' : 'transparent',
        pointerEvents: modal ? 'auto' : 'none',
      }}
    >
      <div
        role="dialog"
        aria-modal={modal}
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        style={{
          pointerEvents: 'auto',
          width: right ? '42%' : '100%',
          maxWidth: right ? 420 : 760,
          margin: right ? 0 : '0 auto',
          maxHeight: right ? '100%' : maxHeight,
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-bright)',
          borderBottom: right ? '1px solid var(--border-bright)' : 'none',
          borderRight: right ? 'none' : '1px solid var(--border-bright)',
          borderRadius: right ? '12px 0 0 12px' : '12px 12px 0 0',
          boxShadow: 'var(--shadow-chart)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            padding: '8px 8px 8px 16px',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          <span
            style={{
              fontSize: 11,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              color: 'var(--text-secondary)',
              fontWeight: 600,
              fontFamily: 'var(--font-body)',
            }}
          >
            {title}
          </span>
          <button
            onClick={onClose}
            aria-label="Close"
            style={{ ...compactIconButton, marginLeft: 'auto' }}
          >
            ✕
          </button>
        </div>
        <div style={{ overflowY: 'auto', padding: 14 }}>{children}</div>
      </div>
    </div>,
    document.body
  );
}

const compactIconButton = {
  minWidth: 34,
  height: 30,
  padding: '0 8px',
  background: 'transparent',
  border: '1px solid var(--border-bright)',
  borderRadius: 6,
  color: 'var(--text-secondary)',
  fontFamily: 'var(--font-mono)',
  fontSize: 14,
  lineHeight: 1,
  cursor: 'pointer',
};

// One-line headline figures under the compact header; tapping opens the full
// results sheet.
// `tag` is a short note shown above "Results", such as which view is on.
function CompactSummary({ items, onOpen, tag }) {
  return (
    <button
      data-tour="results"
      onClick={onOpen}
      aria-label="Show full results"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        padding: '5px 12px',
        background: 'var(--bg-card)',
        border: 'none',
        borderBottom: '1px solid var(--border)',
        cursor: 'pointer',
        flexShrink: 0,
        textAlign: 'left',
      }}
    >
      <span style={{ display: 'flex', gap: 14, flex: 1, minWidth: 0, overflow: 'hidden' }}>
        {items.map(({ label, value, color }) => (
          <span key={label} style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span
              style={{
                fontSize: 9,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: 'var(--text-muted)',
                fontFamily: 'var(--font-body)',
                whiteSpace: 'nowrap',
              }}
            >
              {label}
            </span>
            <span
              style={{
                fontSize: 13,
                fontFamily: 'var(--font-mono)',
                fontWeight: 600,
                color: color ?? 'var(--text-primary)',
                whiteSpace: 'nowrap',
              }}
            >
              {value}
            </span>
          </span>
        ))}
      </span>
      <span
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          flexShrink: 0,
        }}
      >
        {tag && (
          <span
            style={{
              fontSize: 9,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: 'var(--accent-gold)',
              fontFamily: 'var(--font-body)',
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}
          >
            {tag}
          </span>
        )}
        <span
          style={{
            fontSize: 11,
            color: 'var(--accent-gold)',
            fontFamily: 'var(--font-body)',
            whiteSpace: 'nowrap',
          }}
        >
          Results ›
        </span>
      </span>
    </button>
  );
}

// ── Version and changelog ─────────────────────────────────────────────────────
const APP_VERSION = packageJson.version;
const CHANGELOG = parseChangelog(changelogMarkdown);
const ROADMAP = parseRoadmap(roadmapMarkdown);
const REPO_URL = 'https://github.com/sambloom92/savings-planner';

// A line of changelog text: bold, code, links and pull request references.
function InlineText({ text }) {
  return inlineTokens(text).map((t, i) => {
    if (t.type === 'bold') return <strong key={i}>{t.text}</strong>;
    if (t.type === 'code')
      return (
        <code key={i} style={{ fontFamily: 'var(--font-mono)', fontSize: '0.92em' }}>
          {t.text}
        </code>
      );
    if (t.type === 'link' || t.type === 'pr')
      return (
        <a
          key={i}
          href={t.type === 'pr' ? `${REPO_URL}/pull/${t.number}` : t.href}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'var(--accent-gold)' }}
        >
          {t.text}
        </a>
      );
    return <Fragment key={i}>{t.text}</Fragment>;
  });
}

// Every release, newest first, from CHANGELOG.md.
function ReleaseNotes() {
  return (
    <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, lineHeight: 1.55 }}>
      <p style={{ color: 'var(--text-muted)', fontSize: 12, margin: '0 0 16px' }}>
        Every change, newest first. A major version means saved scenarios from before it won't load;
        minor versions add features or change results; patches fix things.
      </p>
      {CHANGELOG.map((release) => (
        <section key={release.version} style={{ marginBottom: 18 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 4 }}>
            <a
              href={`${REPO_URL}/releases/tag/v${release.version}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                color: 'var(--accent-gold)',
                textDecoration: 'none',
              }}
            >
              v{release.version}
            </a>
            {release.date && (
              <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{release.date}</span>
            )}
            {release.version === APP_VERSION && (
              <span style={{ color: '#34d399', fontSize: 11 }}>this version</span>
            )}
          </div>
          {release.sections.map((section) => (
            <div key={section.title} style={{ marginBottom: 6 }}>
              <div
                style={{
                  color: 'var(--text-muted)',
                  fontSize: 10,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  margin: '6px 0 2px',
                }}
              >
                {section.title}
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)' }}>
                {section.items.map((item, i) => (
                  <li key={i} style={{ marginBottom: 3 }}>
                    <InlineText text={item.text} />
                    {item.children.length > 0 && (
                      <ul style={{ margin: '2px 0 0', paddingLeft: 16 }}>
                        {item.children.map((child, j) => (
                          <li key={j}>
                            <InlineText text={child} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

// What might come next, from ROADMAP.md.
function RoadmapNotes() {
  return (
    <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, lineHeight: 1.55 }}>
      <p style={{ color: 'var(--text-muted)', fontSize: 12, margin: '0 0 16px' }}>
        Ideas for what comes next. Have one? It&apos;s a single file to edit:{' '}
        <a
          href={`${REPO_URL}/blob/main/ROADMAP.md`}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'var(--accent-gold)' }}
        >
          ROADMAP.md
        </a>
        .
      </p>
      {ROADMAP.map((section) => (
        <section key={section.title} style={{ marginBottom: 16 }}>
          <div
            style={{
              color: 'var(--accent-gold)',
              fontSize: 11,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              fontWeight: 600,
              marginBottom: 4,
            }}
          >
            {section.title}
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)' }}>
            {section.items.map((item, i) => (
              <li key={i} style={{ marginBottom: 5 }}>
                <InlineText text={item.text} />
                {item.children.length > 0 && (
                  <ul style={{ margin: '2px 0 0', paddingLeft: 16 }}>
                    {item.children.map((child, j) => (
                      <li key={j}>
                        <InlineText text={child} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// The footer panel: What's new (the changelog) and the Roadmap, as two tabs.
function InfoPanelContent({ tab, onTab }) {
  return (
    <>
      <div role="tablist" aria-label="About" style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
        {[
          { value: 'changelog', label: "What's new" },
          { value: 'roadmap', label: 'Roadmap' },
        ].map(({ value, label }) => {
          const active = tab === value;
          return (
            <button
              key={value}
              role="tab"
              aria-selected={active}
              onClick={() => onTab(value)}
              style={{
                padding: '4px 12px',
                background: active ? 'var(--accent-gold)' : 'var(--bg-input)',
                color: active ? 'var(--accent-gold-text)' : 'var(--text-secondary)',
                border: '1px solid var(--border-bright)',
                borderRadius: 5,
                cursor: 'pointer',
                fontFamily: 'var(--font-body)',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      {tab === 'roadmap' ? <RoadmapNotes /> : <ReleaseNotes />}
    </>
  );
}

// Footer link to the roadmap.
function RoadmapButton({ onClick }) {
  return (
    <button
      onClick={onClick}
      title="Roadmap: ideas for what comes next"
      style={{
        background: 'transparent',
        border: 'none',
        padding: 0,
        cursor: 'pointer',
        color: 'var(--text-muted)',
        fontFamily: 'var(--font-mono)',
        fontSize: 11,
        letterSpacing: '0.06em',
      }}
    >
      Roadmap
    </button>
  );
}

// A centred dialog over the desktop layout (phones use Sheet).
function Dialog({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(680px, 100%)',
          maxHeight: '82vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-bright)',
          borderRadius: 12,
          boxShadow: '0 20px 60px rgba(0,0,0,0.45)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 20px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <span
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 18,
              color: 'var(--text-primary)',
            }}
          >
            {title}
          </span>
          <button
            onClick={onClose}
            aria-label="Close"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted)',
              fontSize: 20,
              cursor: 'pointer',
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>
        <div style={{ overflowY: 'auto', padding: '16px 20px' }}>{children}</div>
      </div>
    </div>,
    document.body
  );
}

// Footer button: the version, opening the changelog. A dot marks a version
// newer than the one last seen on this device.
function VersionButton({ onClick, unseen }) {
  return (
    <button
      onClick={onClick}
      title="What's new: the changelog"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        background: 'transparent',
        border: 'none',
        padding: 0,
        cursor: 'pointer',
        color: 'var(--text-muted)',
        fontFamily: 'var(--font-mono)',
        fontSize: 11,
        letterSpacing: '0.06em',
      }}
    >
      v{APP_VERSION} · What&apos;s new
      {unseen && (
        <span
          aria-label="new"
          style={{ width: 6, height: 6, borderRadius: 3, background: 'var(--accent-gold)' }}
        />
      )}
    </button>
  );
}

// Couple mode: whose settings the sidebar is editing.
function ScopeSwitch({ scope, onChange, couple }) {
  return (
    <div
      role="tablist"
      aria-label="Settings"
      data-tour="settings-groups"
      style={{
        display: 'flex',
        gap: 4,
        padding: '6px 10px',
        borderBottom: '1px solid var(--border)',
        flexShrink: 0,
      }}
    >
      {SETTINGS_GROUPS.filter((g) => couple || !g.couple).map(({ scope: value, label }) => {
        const active = scope === value;
        return (
          <button
            key={value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(value)}
            style={{
              flex: 1,
              padding: '5px 0',
              background: active ? 'var(--accent-gold)' : 'var(--bg-input)',
              color: active ? 'var(--accent-gold-text)' : 'var(--text-secondary)',
              border: '1px solid var(--border-bright)',
              borderRadius: 5,
              cursor: 'pointer',
              fontFamily: 'var(--font-body)',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

// Section picker for the compact inputs pane: previous / dropdown / next.
function SectionPicker({ value, onChange, tabs }) {
  const i = tabs.indexOf(value);
  const step = (d) => onChange(tabs[(i + d + tabs.length) % tabs.length]);
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '6px 10px',
        borderBottom: '1px solid var(--border)',
        flexShrink: 0,
      }}
    >
      <button onClick={() => step(-1)} aria-label="Previous section" style={compactIconButton}>
        ‹
      </button>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Section"
        style={{
          flex: 1,
          minWidth: 0,
          height: 30,
          padding: '0 8px',
          background: 'var(--bg-input)',
          border: '1px solid var(--border-bright)',
          borderRadius: 6,
          color: 'var(--accent-gold)',
          fontFamily: 'var(--font-body)',
          fontSize: 13,
          fontWeight: 600,
        }}
      >
        {tabs.map((tab) => (
          <option key={tab} value={tab}>
            {tab}
          </option>
        ))}
      </select>
      <button onClick={() => step(1)} aria-label="Next section" style={compactIconButton}>
        ›
      </button>
    </div>
  );
}

const PencilIcon = () => (
  <svg
    width="9"
    height="9"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ display: 'block' }}
  >
    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
  </svg>
);

// Desktop popover placement.
const TIP_WIDTH = 240;
const TIP_GAP = 6; // between icon and popover
const TIP_MARGIN = 8; // kept clear of the window edges

// ⓘ help. On desktop, hover previews it and a click pins it open; the popover
// opens on whichever side of the icon has room, stays inside the window,
// scrolls when it is still too long, and can be hovered into for scrolling or
// selecting text. On phones a tap opens the text in a bottom sheet. `title`
// names the sheet and the icon's accessible label.
function HelpTip({ text, title }) {
  const compact = useContext(CompactContext);
  const [open, setOpen] = useState(null); // null | 'hover' | 'pinned'
  const iconRef = useRef(null);
  const tipRef = useRef(null);
  const closeTimer = useRef(null);

  const close = useCallback(() => {
    clearTimeout(closeTimer.current);
    setOpen(null);
  }, []);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  // A hover preview closes shortly after the pointer leaves both the icon and
  // the popover (the delay bridges the gap between them); a pinned one stays.
  const scheduleClose = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen((o) => (o === 'hover' ? null : o)), 150);
  };

  // Place the popover before it paints: measure its full height, then open it
  // below the icon if it fits, else above if that fits, else on the roomier
  // side capped to that space (it then scrolls). Styles are written directly
  // so measuring and placing happen in one pass.
  useLayoutEffect(() => {
    const icon = iconRef.current;
    const tip = tipRef.current;
    if (!open || compact || !icon || !tip) return;
    const r = icon.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(TIP_WIDTH, vw - 2 * TIP_MARGIN);
    tip.style.width = `${width}px`;
    tip.style.maxHeight = 'none';
    const natural = tip.offsetHeight;
    const below = vh - r.bottom - TIP_GAP - TIP_MARGIN;
    const above = r.top - TIP_GAP - TIP_MARGIN;
    const placeBelow = natural <= below || (natural > above && below >= above);
    const room = Math.max(60, placeBelow ? below : above);
    const height = Math.min(natural, room);
    tip.style.maxHeight = `${room}px`;
    tip.style.top = `${placeBelow ? r.bottom + TIP_GAP : r.top - TIP_GAP - height}px`;
    tip.style.left = `${Math.min(Math.max(TIP_MARGIN, r.left - 220), vw - width - TIP_MARGIN)}px`;
    tip.style.visibility = 'visible';
  }, [open, compact, text]);

  // While a popover is open: Escape, a click elsewhere, scrolling anything but
  // the popover (which would leave it behind) or resizing closes it.
  useEffect(() => {
    if (!open || compact) return;
    const inside = (t) => iconRef.current?.contains(t) || tipRef.current?.contains(t);
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    const onOutside = (e) => {
      if (!inside(e.target)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutside);
    window.addEventListener('scroll', onOutside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('scroll', onOutside, true);
      window.removeEventListener('resize', close);
    };
  }, [open, compact, close]);

  return (
    <>
      <button
        type="button"
        ref={iconRef}
        aria-label={title ? `About ${title}` : 'More information'}
        aria-expanded={open !== null}
        onMouseEnter={() => {
          if (compact) return; // taps also fire mouse events; phones use the click
          clearTimeout(closeTimer.current);
          setOpen((o) => o ?? 'hover');
        }}
        onMouseLeave={() => {
          if (!compact) scheduleClose();
        }}
        onClick={() => {
          clearTimeout(closeTimer.current);
          setOpen((o) => (compact ? 'pinned' : o === 'pinned' ? null : 'pinned'));
        }}
        style={{
          background: 'none',
          border: 'none',
          margin: 0,
          marginLeft: compact ? 1 : 5,
          // A larger tap target on phones; the glyph itself stays small.
          padding: compact ? '4px 6px' : 0,
          cursor: 'help',
          color: 'var(--text-muted)',
          fontFamily: 'inherit',
          fontSize: compact ? 12 : 10,
          opacity: open ? 1 : 0.6,
          userSelect: 'none',
          lineHeight: 1,
        }}
      >
        ⓘ
      </button>
      {compact && open && (
        <Sheet title={title ?? 'About this'} onClose={close}>
          <div
            style={{
              fontSize: 13,
              lineHeight: 1.65,
              color: 'var(--text-secondary)',
              whiteSpace: 'pre-line',
            }}
          >
            {text}
          </div>
        </Sheet>
      )}
      {!compact &&
        open &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            onMouseEnter={() => clearTimeout(closeTimer.current)}
            onMouseLeave={scheduleClose}
            style={{
              position: 'fixed',
              visibility: 'hidden', // shown once placed (see the layout effect)
              overflowY: 'auto',
              background: 'var(--bg-card)',
              border: `1px solid ${open === 'pinned' ? 'var(--accent-gold)' : 'var(--border-bright)'}`,
              borderRadius: 7,
              padding: '9px 12px',
              fontSize: 11,
              color: 'var(--text-secondary)',
              lineHeight: 1.65,
              zIndex: 9999,
              whiteSpace: 'pre-line',
              boxShadow: 'var(--shadow-tooltip)',
            }}
          >
            {text}
          </div>,
          document.body
        )}
    </>
  );
}

// Delay before a value typed into a slider's box is applied.
const TYPING_APPLY_MS = 700;

const stepButtonStyle = {
  width: 28,
  height: 26,
  padding: 0,
  background: 'var(--bg-input)',
  border: '1px solid var(--border-bright)',
  borderRadius: 5,
  color: 'var(--text-secondary)',
  fontFamily: 'var(--font-mono)',
  fontSize: 14,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};

function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
  color,
  allowInput,
  help,
  // Optional muted caption shown under the track (e.g. "69% of target"). Purely
  // informational — never part of the editable input, so `format` can stay a
  // plain, round-trippable numeric string.
  annotation,
  // Optional inverse of `format` for the manual input box, for sliders whose
  // display is scaled/units (e.g. a fraction shown as "pp"). Defaults to
  // stripping non-numeric characters and parsing.
  parse,
}) {
  const compact = useContext(CompactContext);
  const [inputStr, setInputStr] = useState(null);
  const inputRef = useRef(null);
  const typingTimer = useRef(null);
  useEffect(() => () => clearTimeout(typingTimer.current), []);

  const clamped = Math.max(min, Math.min(max, value));
  const pct = Math.max(0, Math.min(100, ((clamped - min) / (max - min)) * 100));
  const accent = color ?? 'var(--accent-gold)';

  function parseValue(str) {
    return parse ? parse(str) : parseFloat(str.replace(/[^0-9.-]/g, ''));
  }

  function parseCommit(str) {
    clearTimeout(typingTimer.current);
    const n = parseValue(str);
    // Manual entry is intentionally not clamped to [min, max] — the box lets
    // users go beyond the slider's range; the thumb just pins at the end.
    if (Number.isFinite(n)) onChange(n);
    setInputStr(null);
  }

  // While typing, apply the value after a short pause so the chart follows
  // without needing Enter; Enter or leaving the box still applies at once.
  function handleTyping(str) {
    setInputStr(str);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => {
      const n = parseValue(str);
      if (Number.isFinite(n)) onChange(n);
    }, TYPING_APPLY_MS);
  }

  // −/+ buttons (compact layouts): one slider step, kept within the slider's
  // range unless a typed value is already outside it.
  const stepSize = step ?? 1; // matches the range input's own default
  const decimals = (String(stepSize).split('.')[1] ?? '').length;
  function nudge(dir) {
    let next = Number((value + dir * stepSize).toFixed(decimals));
    if (value >= min && value <= max) next = Math.max(min, Math.min(max, next));
    if (next !== value) onChange(next);
  }

  return (
    <div style={{ marginBottom: 20 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 6,
        }}
      >
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            color: 'var(--text-secondary)',
            fontSize: 11,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            fontWeight: 500,
          }}
        >
          {label}
          {help && <HelpTip text={help} title={label} />}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {compact && (
            <button
              onClick={() => nudge(-1)}
              aria-label={`Decrease ${label}`}
              style={stepButtonStyle}
            >
              −
            </button>
          )}
          {allowInput && inputStr !== null ? (
            <input
              ref={inputRef}
              type="text"
              value={inputStr}
              inputMode={min < 0 ? 'text' : 'decimal'}
              onChange={(e) => handleTyping(e.target.value)}
              onFocus={(e) => e.target.select()}
              onBlur={(e) => parseCommit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  parseCommit(e.target.value);
                  e.target.blur();
                }
                if (e.key === 'Escape') {
                  clearTimeout(typingTimer.current);
                  setInputStr(null);
                  e.target.blur();
                }
              }}
              style={{
                width: 90,
                textAlign: 'right',
                padding: '2px 6px',
                background: 'var(--bg-input)',
                border: '1px solid var(--accent-gold)',
                borderRadius: 4,
                color: 'var(--text-primary)',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                outline: 'none',
              }}
            />
          ) : (
            <>
              <span
                onClick={
                  allowInput
                    ? () => {
                        setInputStr(format(value));
                        setTimeout(() => inputRef.current?.select(), 0);
                      }
                    : undefined
                }
                style={{
                  color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: allowInput ? 'text' : 'default',
                }}
              >
                {format(value)}
              </span>
              {allowInput && (
                <span
                  onClick={() => {
                    setInputStr(format(value));
                    setTimeout(() => inputRef.current?.select(), 0);
                  }}
                  style={{
                    color: 'var(--text-muted)',
                    opacity: 0.45,
                    cursor: 'text',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <PencilIcon />
                </span>
              )}
            </>
          )}
          {compact && (
            <button
              onClick={() => nudge(1)}
              aria-label={`Increase ${label}`}
              style={stepButtonStyle}
            >
              +
            </button>
          )}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={clamped}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{
          background: `linear-gradient(to right, ${accent} ${pct}%, var(--border-bright) ${pct}%)`,
        }}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 3 }}>
        <span style={{ color: 'var(--text-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}>
          {format(min)}
        </span>
        <span style={{ color: 'var(--text-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}>
          {format(max)}
        </span>
      </div>
      {annotation && (
        <div
          style={{
            color: 'var(--text-muted)',
            fontSize: 11,
            fontFamily: 'var(--font-body)',
            marginTop: 4,
          }}
        >
          {annotation(value)}
        </div>
      )}
    </div>
  );
}

function Select({ label, value, options, onChange, help }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ marginBottom: 6, display: 'flex', alignItems: 'center' }}>
        <span
          style={{
            color: 'var(--text-secondary)',
            fontSize: 11,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            fontWeight: 500,
          }}
        >
          {label}
        </span>
        {help && <HelpTip text={help} title={label} />}
      </div>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: '100%',
          padding: '7px 10px',
          background: 'var(--bg-input)',
          border: '1px solid var(--border-bright)',
          borderRadius: 6,
          color: 'var(--text-primary)',
          fontFamily: 'var(--font-mono)',
          fontSize: 12,
          cursor: 'pointer',
          outline: 'none',
          appearance: 'none',
          backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%238b9ab5'/%3E%3C/svg%3E")`,
          backgroundRepeat: 'no-repeat',
          backgroundPosition: 'right 10px center',
          paddingRight: 28,
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Toggle({ label, value, optA, optB, optC, onChange, help, note }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ marginBottom: 6, display: 'flex', alignItems: 'center' }}>
        <span
          style={{
            color: 'var(--text-secondary)',
            fontSize: 11,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            fontWeight: 500,
          }}
        >
          {label}
        </span>
        {help && <HelpTip text={help} title={label} />}
      </div>
      <div
        style={{
          display: 'flex',
          borderRadius: 6,
          overflow: 'hidden',
          border: '1px solid var(--border-bright)',
        }}
      >
        {[optA, optB, optC].filter(Boolean).map((opt) => (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            style={{
              flex: 1,
              padding: '7px 10px',
              background: value === opt.value ? 'var(--accent-gold)' : 'var(--bg-input)',
              color: value === opt.value ? 'var(--accent-gold-text)' : 'var(--text-secondary)',
              border: 'none',
              cursor: 'pointer',
              fontFamily: 'var(--font-body)',
              fontSize: 12,
              fontWeight: value === opt.value ? 600 : 400,
              transition: 'all 0.15s',
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {note && (
        <div
          style={{
            marginTop: 6,
            fontSize: 11,
            color: 'var(--text-muted)',
            fontFamily: 'var(--font-body)',
          }}
        >
          {note}
        </div>
      )}
    </div>
  );
}

function InfoBox({ children, tone, collapsible = false }) {
  const compact = useContext(CompactContext);
  const [open, setOpen] = useState(false);
  const warn = tone === 'warn';
  // On phones, long background explanations fold away behind a toggle so the
  // inputs stay close together; status messages are never collapsible.
  if (compact && collapsible && !open) {
    return (
      <button
        onClick={() => setOpen(true)}
        style={{
          display: 'block',
          marginBottom: 20,
          padding: '6px 10px',
          background: 'var(--bg-input)',
          border: '1px solid var(--border)',
          borderRadius: 6,
          color: 'var(--text-secondary)',
          fontFamily: 'var(--font-body)',
          fontSize: 11,
          cursor: 'pointer',
        }}
      >
        ⓘ How this works ›
      </button>
    );
  }
  return (
    <div
      style={{
        background: warn ? 'rgba(244, 63, 94, 0.08)' : 'var(--bg-input)',
        border: `1px solid ${warn ? 'rgba(244, 63, 94, 0.5)' : 'var(--border)'}`,
        borderRadius: 6,
        padding: '8px 12px',
        marginBottom: 20,
        fontSize: 11,
        color: warn ? '#f87171' : 'var(--text-secondary)',
        fontFamily: 'var(--font-mono)',
        lineHeight: 1.65,
      }}
    >
      {children}
    </div>
  );
}

function SecHead({ children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, marginTop: 8 }}>
      <div
        style={{
          width: 3,
          height: 12,
          background: 'var(--accent-gold)',
          borderRadius: 2,
          flexShrink: 0,
        }}
      />
      <span
        style={{
          fontSize: 10,
          letterSpacing: '0.15em',
          textTransform: 'uppercase',
          color: 'var(--text-secondary)',
          fontWeight: 600,
        }}
      >
        {children}
      </span>
    </div>
  );
}

// Compact spending fan for the guardrails readout: percentile bands of the
// guardrail-allowed real spend across trials, with floor / target / ceiling
// reference lines. Always in today's money (the budget is a real figure), so it
// ignores the real/nominal toggle by design.
function SpendingFan({ data, target, floor, ceilingPct, mobile }) {
  if (!data || data.length < 2) return null;
  const W = 480;
  const H = mobile ? 150 : 180;
  const padL = 8;
  const padR = 92;
  const padT = 12;
  const padB = 22;
  const kGBP = (v) => `£${Math.round(v / 1000)}k`;
  const ages = data.map((d) => d.age);
  const ageMin = ages[0];
  const ageMax = ages[ages.length - 1];
  const ceilVal = (ceilingPct / 100) * target;
  const yMax = Math.max(target, ceilVal) * 1.04;
  const yMin = Math.max(0, floor * 0.96);
  const xOf = (age) => padL + ((age - ageMin) / (ageMax - ageMin || 1)) * (W - padL - padR);
  const yOf = (v) => padT + ((yMax - v) / (yMax - yMin || 1)) * (H - padT - padB);
  const band = (loKey, hiKey) => {
    const top = data.map((d) => `${xOf(d.age).toFixed(1)},${yOf(d[hiKey]).toFixed(1)}`);
    const bot = data.map((d) => `${xOf(d.age).toFixed(1)},${yOf(d[loKey]).toFixed(1)}`).reverse();
    return `M${top.join(' L')} L${bot.join(' L')} Z`;
  };
  const poly = (key) =>
    `M${data.map((d) => `${xOf(d.age).toFixed(1)},${yOf(d[key]).toFixed(1)}`).join(' L')}`;
  const gold = '#d4af37';
  const xTicks = [ageMin, Math.round((ageMin + ageMax) / 2), ageMax];
  const refs = [
    { v: target, color: 'var(--text-secondary)', label: `Target ${kGBP(target)}` },
    { v: floor, color: '#f43f5e', label: `Floor ${kGBP(floor)}` },
  ];
  if (ceilingPct > 100) refs.push({ v: ceilVal, color: gold, label: `Ceiling ${kGBP(ceilVal)}` });
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', height: 'auto', display: 'block' }}
      role="img"
      aria-label="Distribution of guardrail-adjusted retirement spending by age"
    >
      <path d={band('p10', 'p90')} fill="rgba(212,175,55,0.13)" />
      <path d={band('p25', 'p75')} fill="rgba(212,175,55,0.28)" />
      <path d={poly('p50')} fill="none" style={{ stroke: gold }} strokeWidth="1.5" />
      {refs.map((r) => (
        <g key={r.label}>
          <line
            x1={padL}
            x2={W - padR}
            y1={yOf(r.v)}
            y2={yOf(r.v)}
            stroke={r.color}
            strokeWidth="1"
            strokeDasharray="3 3"
            opacity="0.8"
          />
          <text
            x={W - padR + 5}
            y={yOf(r.v) + 3}
            style={{ fill: r.color, fontSize: 10, fontFamily: 'var(--font-mono)' }}
          >
            {r.label}
          </text>
        </g>
      ))}
      {xTicks.map((age) => (
        <text
          key={age}
          x={xOf(age)}
          y={H - 6}
          textAnchor={age === ageMin ? 'start' : age === ageMax ? 'end' : 'middle'}
          style={{ fill: 'var(--text-muted)', fontSize: 10, fontFamily: 'var(--font-mono)' }}
        >
          {age}
        </text>
      ))}
    </svg>
  );
}

// Shared explanation for the "≈ after tax" pension figures.
const PENSION_AFTER_TAX_HELP =
  'Pension balances are shown before the income tax due when you withdraw them. ' +
  'The ≈ after-tax figure is a rough guide, not a forecast: it assumes basic-rate (20%) tax on the taxable part of the pot. ' +
  'That is all of it once the tax-free lump sum has been taken; otherwise 75%, because the other 25% can still come out tax-free (up to the £268,275 Lump Sum Allowance). ' +
  'Your real rate depends on your other income and how fast you draw: 0% on withdrawals covered by an unused personal allowance, 40% or more on large ones. ' +
  'A full state pension uses almost all of the personal allowance, so once it starts most withdrawals are taxed at 20% or more. ' +
  "Spending, shortfalls and success rates don't use this estimate: they already include the exact tax on every withdrawal.";

function StatCard({ label, value, color, subtitle, note, help }) {
  return (
    <div
      style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        borderTop: `2px solid ${color}`,
        borderRadius: 10,
        padding: '14px 18px',
        minWidth: 0,
      }}
    >
      <div
        style={{
          color: 'var(--text-muted)',
          fontSize: 10,
          letterSpacing: '0.12em',
          textTransform: 'uppercase',
          marginBottom: 5,
          fontFamily: 'var(--font-body)',
          display: 'flex',
          alignItems: 'center',
        }}
      >
        {label}
        {help && <HelpTip text={help} title={label} />}
      </div>
      <div
        style={{
          color,
          fontFamily: 'var(--font-mono)',
          fontSize: 18,
          fontWeight: 500,
          letterSpacing: '-0.02em',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {value}
      </div>
      {subtitle && (
        <div
          style={{
            color: 'var(--text-muted)',
            fontSize: 11,
            marginTop: 3,
            fontFamily: 'var(--font-body)',
          }}
        >
          {subtitle}
        </div>
      )}
      {note && (
        <div
          style={{
            color: 'var(--text-muted)',
            fontSize: 11,
            marginTop: 2,
            fontFamily: 'var(--font-body)',
          }}
        >
          {note}
        </div>
      )}
    </div>
  );
}

// ── Tab content ───────────────────────────────────────────────────────────────
// ── Life-event editors (windfalls & one-off expenses) ────────────────────────
const eventInputStyle = {
  width: '100%',
  padding: '5px 8px',
  background: 'var(--bg-input)',
  border: '1px solid var(--border)',
  borderRadius: 5,
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-mono)',
  fontSize: 12,
  outline: 'none',
  boxSizing: 'border-box',
};

const eventSectionTitleStyle = {
  fontSize: 11,
  letterSpacing: '0.1em',
  textTransform: 'uppercase',
  fontWeight: 600,
  marginBottom: 6,
};

const eventIntroStyle = {
  fontSize: 11,
  color: 'var(--text-muted)',
  fontFamily: 'var(--font-body)',
  lineHeight: 1.6,
  marginBottom: 12,
};

// Shared bordered card for a single life event: label + ON/OFF toggle + remove,
// with the event's value inputs supplied as children. Used by every editor in
// Household › Events (windfalls, one-off expenses) and each person's working-hours changes.
function EventCard({
  accent,
  enabled,
  label,
  placeholder,
  onLabel,
  onToggle,
  onRemove,
  removeTitle = 'Remove event',
  children,
}) {
  return (
    <div
      style={{
        border: '1px solid var(--border)',
        borderLeft: `2px solid ${enabled ? accent : 'var(--border)'}`,
        borderRadius: 8,
        padding: '10px 12px',
        marginBottom: 10,
        background: 'var(--bg-card)',
        opacity: enabled ? 1 : 0.45,
        transition: 'opacity 0.15s',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 8,
          gap: 8,
        }}
      >
        <input
          type="text"
          placeholder={placeholder}
          value={label ?? ''}
          onChange={(e) => onLabel(e.target.value)}
          style={{ ...eventInputStyle, width: 150, fontFamily: 'var(--font-body)' }}
        />
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {onToggle && (
            <button
              onClick={onToggle}
              title={
                enabled
                  ? 'Exclude this event from the projection'
                  : 'Include this event in the projection'
              }
              style={{
                background: enabled ? accent : 'transparent',
                border: `1px solid ${enabled ? accent : 'var(--border-bright)'}`,
                borderRadius: 10,
                color: enabled ? 'var(--accent-gold-text)' : 'var(--text-muted)',
                fontFamily: 'var(--font-mono)',
                fontSize: 9,
                fontWeight: 700,
                letterSpacing: '0.08em',
                padding: '2px 8px',
                cursor: 'pointer',
                opacity: 1,
              }}
            >
              {enabled ? 'ON' : 'OFF'}
            </button>
          )}
          <button
            onClick={onRemove}
            title={removeTitle}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              fontSize: 14,
              padding: '2px 6px',
            }}
          >
            ✕
          </button>
        </span>
      </div>
      {children}
    </div>
  );
}

function AddEventButton({ onClick, label }) {
  return (
    <button
      onClick={onClick}
      style={{
        width: '100%',
        padding: '8px 0',
        background: 'transparent',
        border: '1px dashed var(--border-bright)',
        borderRadius: 7,
        color: 'var(--text-secondary)',
        fontFamily: 'var(--font-mono)',
        fontSize: 11,
        letterSpacing: '0.06em',
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

// A labelled age input constrained to [minAge, maxAge], with the calendar year shown.
function AgeField({ p, value, minAge, maxAge, onChange, flex = 1 }) {
  const lo = minAge ?? p.currentAge;
  const hi = maxAge ?? p.maxAge;
  return (
    <label style={{ flex, fontSize: 10, color: 'var(--text-secondary)' }}>
      AGE{' '}
      <span style={{ color: 'var(--text-muted)' }}>
        ({CURRENT_YEAR + Math.max(0, (value ?? lo) - p.currentAge)})
      </span>
      <input
        type="number"
        min={lo}
        max={hi}
        step={1}
        value={value ?? lo}
        onChange={(e) => {
          const n = parseInt(e.target.value, 10);
          if (!isNaN(n)) onChange(n);
        }}
        onBlur={(e) => {
          const n = parseInt(e.target.value, 10);
          if (!isNaN(n)) onChange(Math.max(lo, Math.min(hi, n)));
        }}
        style={{ ...eventInputStyle, marginTop: 4 }}
      />
    </label>
  );
}

function EventSection({ p, events, onChange, title, accent, intro, help, placeholder, addLabel }) {
  const update = (idx, field, value) => {
    onChange(events.map((ev, i) => (i === idx ? { ...ev, [field]: value } : ev)));
  };
  const remove = (idx) => onChange(events.filter((_, i) => i !== idx));
  const add = () =>
    onChange([
      ...events,
      { age: Math.min(p.currentAge + 5, p.maxAge), amount: 10_000, label: '', enabled: true },
    ]);

  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{ ...eventSectionTitleStyle, color: accent }}>{title}</div>
      <p style={eventIntroStyle}>
        {intro}
        <HelpTip text={help} title={title} />
      </p>
      {events.map((ev, idx) => {
        const enabled = ev.enabled !== false;
        return (
          <EventCard
            key={idx}
            accent={accent}
            enabled={enabled}
            label={ev.label}
            placeholder={placeholder}
            onLabel={(v) => update(idx, 'label', v)}
            onToggle={() => update(idx, 'enabled', !enabled)}
            onRemove={() => remove(idx)}
          >
            <div style={{ display: 'flex', gap: 10 }}>
              <AgeField p={p} value={ev.age} onChange={(n) => update(idx, 'age', n)} />
              <label style={{ flex: 2, fontSize: 10, color: 'var(--text-secondary)' }}>
                AMOUNT <span style={{ color: 'var(--text-muted)' }}>(today&apos;s £)</span>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={ev.amount ?? 0}
                  onChange={(e) => {
                    const n = parseFloat(e.target.value);
                    if (!isNaN(n) && n >= 0) update(idx, 'amount', n);
                  }}
                  style={{ ...eventInputStyle, marginTop: 4 }}
                />
              </label>
            </div>
          </EventCard>
        );
      })}
      <AddEventButton onClick={add} label={addLabel} />
    </div>
  );
}

// Working-hours changes: from a given age, employment income steps to a
// percentage of the full-time-equivalent salary (part-time, phased retirement,
// career break). Stored as a fraction (0–1); edited here as a whole percentage.
function WorkingHoursSection({ p, events, onChange, accent }) {
  const update = (idx, field, value) => {
    onChange(events.map((ev, i) => (i === idx ? { ...ev, [field]: value } : ev)));
  };
  const remove = (idx) => onChange(events.filter((_, i) => i !== idx));
  const add = () =>
    onChange([
      ...events,
      { age: Math.min(p.currentAge + 5, p.retirementAge), fraction: 0.6, label: '', enabled: true },
    ]);

  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{ ...eventSectionTitleStyle, color: accent }}>Working Hours</div>
      <p style={eventIntroStyle}>
        Model going part-time, a phased ramp-down to retirement, or a temporary career break. From
        the chosen age your employment income steps to the given percentage of your full-time salary
        and holds until the next change (100% before the first).
        <HelpTip
          title="Working hours"
          text="Employment income and both employee and employer pension contributions are scaled pro-rata; income tax, National Insurance, student-loan repayments and savings all follow automatically. The full-time salary keeps growing underneath, so returning to 100% restores full pay. Watch the state pension: a year whose reduced pay falls below the NI Lower Earnings Limit (about £6,400) no longer counts as a qualifying year. This model does not add NI credits — if you would qualify for Carer's Credit or Child Benefit credits during a break, your real state pension may hold up better than shown. Percentages are of your full-time-equivalent salary, floored at 1%; to model stopping work entirely, set your retirement age instead. Changes are marked ◆ on the chart. Use the ON/OFF toggle for before/after comparisons."
        />
      </p>
      {events.map((ev, idx) => {
        const enabled = ev.enabled !== false;
        const pct = Math.round((ev.fraction ?? 1) * 100);
        return (
          <EventCard
            key={idx}
            accent={accent}
            enabled={enabled}
            label={ev.label}
            placeholder="Label (e.g. Go part-time)"
            onLabel={(v) => update(idx, 'label', v)}
            onToggle={() => update(idx, 'enabled', !enabled)}
            onRemove={() => remove(idx)}
          >
            <div style={{ display: 'flex', gap: 10 }}>
              <AgeField
                p={p}
                value={ev.age}
                maxAge={p.retirementAge}
                onChange={(n) => update(idx, 'age', n)}
              />
              <label style={{ flex: 2, fontSize: 10, color: 'var(--text-secondary)' }}>
                HOURS <span style={{ color: 'var(--text-muted)' }}>(% of full-time)</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={pct}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    if (!isNaN(n)) update(idx, 'fraction', n / 100);
                  }}
                  onBlur={(e) => {
                    const n = parseInt(e.target.value, 10);
                    const clamped = isNaN(n) ? 100 : Math.max(1, Math.min(100, n));
                    update(idx, 'fraction', clamped / 100);
                  }}
                  style={{ ...eventInputStyle, marginTop: 4 }}
                />
              </label>
            </div>
          </EventCard>
        );
      })}
      <AddEventButton onClick={add} label="+ Add hours change" />
    </div>
  );
}

// The household's windfalls and one-off expenses (Household › Events).
function EventsEditor({ p, set }) {
  return (
    <>
      <EventSection
        p={p}
        events={p.windfalls ?? []}
        onChange={set('windfalls')}
        title="Windfalls"
        accent="var(--accent-gold)"
        intro="One-off amounts added to your GIA at a given age — an inheritance, asset sale, or gift. Enter amounts in today's money, net of any fees and taxes; they are inflated to the event year."
        help="The full amount counts as cost basis (no phantom gains), and the yearly bed-and-ISA sweep migrates it into ISA headroom over time. Windfalls are marked ▲ on the chart. In Monte Carlo mode each trial inflates the amount along its own inflation path. Use the ON/OFF toggle to include or exclude an event without deleting it — handy for before/after comparisons. To model downsizing, enter the expected net proceeds here — see the README for why property itself is not tracked."
        placeholder="Label (e.g. Inheritance)"
        addLabel="+ Add windfall"
      />
      <EventSection
        p={p}
        events={p.oneOffExpenses ?? []}
        onChange={set('oneOffExpenses')}
        title="One-off expenses"
        accent="#f43f5e"
        intro="One-off costs paid from your pots at a given age — a house deposit, wedding, or helping children. Enter amounts in today's money; they are inflated to the event year."
        help="Funded in tax-efficiency order: first from that year's unallocated savings (no tax event), then the GIA (CGT-aware, using the annual exempt amount), then the ISA. The pension is never touched — it is inaccessible before retirement. In retirement the expense joins that year's drawdown need. If your pots can't cover it, the gap is reported as a shortfall rather than borrowed. Expenses are marked ▼ on the chart. Use the ON/OFF toggle to include or exclude an event without deleting it. Pair a deposit here with a mortgage start age (Household › Home & debts) to model a future property purchase."
        placeholder="Label (e.g. House deposit)"
        addLabel="+ Add expense"
      />
    </>
  );
}

// ── Life cover policies (Protection tab, couple mode) ───────────────────────
// ── Itemised spending (Household > Spending) ─────────────────────────────────
const SPENDING_ACCENT = '#38bdf8';
// Slider ranges by how an item's amount is entered.
const SPENDING_RANGE = {
  month: { max: 3_000, step: 10, unit: '/mo' },
  year: { max: 40_000, step: 100, unit: '/yr' },
};

function SpendingItemCard({ item, couple, onChange, onRemove }) {
  const range = SPENDING_RANGE[item.per] ?? SPENDING_RANGE.month;
  const fmt = (v) => `${fmtGBP(v)}${range.unit}`;
  const working = itemWorking(item);
  const retired = itemRetirement(item);
  // Changing month ↔ year keeps the yearly amount.
  const setPer = (per) => {
    if (per === item.per) return;
    const k = per === 'month' ? 1 / 12 : 12;
    const round = (v) => Math.round(v * k * 100) / 100;
    onChange({ per, amount: round(item.amount), retirementAmount: round(item.retirementAmount) });
  };
  return (
    <EventCard
      accent={SPENDING_ACCENT}
      enabled
      label={item.label}
      placeholder="Item name"
      onLabel={(v) => onChange({ label: v })}
      onRemove={onRemove}
      removeTitle="Remove item"
    >
      <Toggle
        label="Amount per"
        value={item.per}
        optA={{ value: 'month', label: 'Month' }}
        optB={{ value: 'year', label: 'Year' }}
        onChange={setPer}
      />
      <Slider
        label="Amount while working"
        value={item.amount}
        min={0}
        max={range.max}
        step={range.step}
        format={fmt}
        onChange={(v) => onChange({ amount: Math.max(0, v) })}
        color={SPENDING_ACCENT}
        allowInput
        help="What you spend on this now, in today's money. It rises with inflation each year."
      />
      <Toggle
        label="In retirement"
        value={item.inRetirement}
        optA={{ value: 'same', label: 'The same' }}
        optB={{ value: 'different', label: 'Different' }}
        optC={{ value: 'none', label: 'Nothing' }}
        onChange={(v) =>
          onChange(
            v === 'different' && item.inRetirement !== 'different'
              ? { inRetirement: v, retirementAmount: item.amount }
              : { inRetirement: v }
          )
        }
        help="What this becomes once you've retired: the same amount, a different amount (more travel, say), or nothing (commuting, work lunches). Your retirement spending is the total of these."
      />
      {item.inRetirement === 'different' && (
        <Slider
          label="Amount in retirement"
          value={item.retirementAmount}
          min={0}
          max={range.max}
          step={range.step}
          format={fmt}
          onChange={(v) => onChange({ retirementAmount: Math.max(0, v) })}
          color={SPENDING_ACCENT}
          allowInput
          help="What you'll spend on this once you've retired, in today's money."
        />
      )}
      <Toggle
        label="Essential"
        value={item.essential ? 'yes' : 'no'}
        optA={{ value: 'yes', label: 'Yes' }}
        optB={{ value: 'no', label: 'No' }}
        onChange={(v) => onChange({ essential: v === 'yes' })}
        help="Something you couldn't cut back on in a bad year, like bills and food. Your essential spending is the retirement amount of these items: the floor spending guardrails never go below, and what an annuity covers when sized to essential spending (Household > Retirement)."
      />
      {couple && (
        <Toggle
          label="While one of you works"
          value={item.whileOneWorks}
          optA={{ value: 'working', label: 'While working' }}
          optB={{ value: 'halfway', label: 'Halfway' }}
          optC={{ value: 'retirement', label: 'Retired' }}
          onChange={(v) => onChange({ whileOneWorks: v })}
          help="What this is once one of you has retired and the other still works: the amount while working, the amount in retirement, or halfway between. Commuting for the one still working might stay as it is, while holidays might wait until you've both retired."
        />
      )}
      <div
        style={{
          color: 'var(--text-muted)',
          fontSize: 11,
          fontFamily: 'var(--font-body)',
          marginTop: -8,
        }}
      >
        {fmtGBP(working)} a year while working · {fmtGBP(retired)} in retirement
        {item.essential ? ' · essential' : ''}
      </div>
    </EventCard>
  );
}

function SpendingItemsEditor({ p, set, couple }) {
  const items = p.spendingItems ?? [];
  const update = (i, patch) =>
    set('spendingItems')(items.map((item, j) => (j === i ? { ...item, ...patch } : item)));
  const totals = spendingTotals(items);
  const line = (label, value) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
      <span>{label}</span>
      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
        {fmtGBP(value)}
      </span>
    </div>
  );
  return (
    <>
      <InfoBox>
        Your living costs item by item, in today&apos;s money. Leave out mortgage and debt payments:
        they&apos;re under Household &gt; Home &amp; debts. The list starts from your totals in two
        items; move amounts from those into the categories (from the Retirement Living Standards)
        and add your own.
      </InfoBox>
      {items.map((item, i) => (
        <SpendingItemCard
          key={i}
          item={item}
          couple={couple}
          onChange={(patch) => update(i, patch)}
          onRemove={() => set('spendingItems')(items.filter((_, j) => j !== i))}
        />
      ))}
      <AddEventButton
        onClick={() => set('spendingItems')([...items, { ...SPENDING_ITEM_NEW }])}
        label="+ Add an item"
      />
      <div
        style={{
          margin: '14px 0 20px',
          padding: '10px 12px',
          border: '1px solid var(--border)',
          borderRadius: 8,
          background: 'var(--bg-card)',
          color: 'var(--text-secondary)',
          fontSize: 12,
          fontFamily: 'var(--font-body)',
        }}
      >
        <div
          style={{
            fontSize: 11,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            fontWeight: 500,
            marginBottom: 8,
          }}
        >
          Totals a year
        </div>
        {line('Living costs while working', totals.livingCosts)}
        {line('Retirement spending', totals.retirement)}
        {line('Essential spending', totals.essential)}
        {couple && line('While one of you works', totals.whileOneWorks)}
      </div>
    </>
  );
}

function LifePolicyCard({ policy: pol, onChange, onRemove }) {
  const enabled = pol.enabled !== false;
  return (
    <EventCard
      accent="#f472b6"
      enabled={enabled}
      label={pol.label}
      placeholder="Policy name"
      onLabel={(v) => onChange({ label: v })}
      onToggle={() => onChange({ enabled: !enabled })}
      onRemove={onRemove}
    >
      <Select
        label="Type"
        value={pol.type}
        options={LIFE_POLICY_TYPES}
        onChange={(v) => onChange({ type: v })}
        help="Level term pays the same sum throughout the term. Decreasing term falls over the term, usually to match a repayment mortgage — modelled here as a straight line to nothing, slightly less than a real policy pays early on. Whole of life pays whenever the death happens, so it's dearer; it's often used to cover an inheritance tax bill."
      />
      <Select
        label="Covers"
        value={pol.lifeOf}
        options={LIFE_POLICY_LIVES}
        onChange={(v) => onChange({ lifeOf: v })}
        help="Whose death it pays out on. A joint policy pays once, on the first death, and then ends; two single policies cost a little more but leave the survivor still insured."
      />
      <Slider
        label="Sum assured"
        value={pol.sumAssured}
        min={0}
        max={2_000_000}
        step={5_000}
        format={fmtGBP}
        onChange={(v) => onChange({ sumAssured: Math.max(0, v) })}
        color="#f472b6"
        allowInput
        help="The payout, as on your policy schedule. It's fixed in cash, so inflation erodes its value over the term."
      />
      {pol.type !== 'wholeOfLife' && (
        <Slider
          label="Term remaining"
          value={pol.termYears}
          min={1}
          max={40}
          step={1}
          format={fmtYrs}
          onChange={(v) => onChange({ termYears: Math.round(v) })}
          color="#f472b6"
          allowInput
          help="Years left on the policy, from now. It pays nothing after the term ends."
        />
      )}
      <Slider
        label="Premium"
        value={pol.monthlyPremium}
        min={0}
        max={500}
        step={1}
        format={(v) => `${fmtGBP(v)}/mo`}
        onChange={(v) => onChange({ monthlyPremium: Math.max(0, v) })}
        color="#f472b6"
        allowInput
        help="What the policy costs each month, from your policy or a quote — the app doesn't price cover, as that depends on your health, smoking and the insurer. Paid by the household while the policy runs."
      />
      <Toggle
        label="Written in trust"
        value={pol.inTrust ? 'yes' : 'no'}
        optA={{ value: 'yes', label: 'Yes' }}
        optB={{ value: 'no', label: 'No' }}
        onChange={(v) => onChange({ inTrust: v === 'yes' })}
        help="In trust, the payout goes straight to your chosen beneficiaries, quickly and outside your estate. Not in trust, it's paid into your estate: for a couple living together it counts towards inheritance tax, and without a will it goes to relatives. Insurers set up a trust for free."
      />
      <Toggle
        label="Pays towards"
        value={pol.payTo}
        optA={{ value: 'savings', label: 'Savings' }}
        optB={{ value: 'mortgage', label: 'Mortgage' }}
        onChange={(v) => onChange({ payTo: v })}
        help="Mortgage: the payout clears what's left of the mortgage (if it has started) and the rest goes into the survivor's savings. Savings: all of it is invested for the survivor."
      />
    </EventCard>
  );
}

function LifePoliciesEditor({ p, set }) {
  const policies = p.lifePolicies ?? [];
  const update = (i, patch) =>
    set('lifePolicies')(policies.map((pol, j) => (j === i ? { ...pol, ...patch } : pol)));
  const premiums = policies
    .filter((pol) => pol.enabled !== false)
    .reduce((sum, pol) => sum + pol.monthlyPremium, 0);
  return (
    <>
      <InfoBox>
        What would the survivor have if one of you died? Add any life cover you hold;
        death-in-service is set in each person's Personal tab. Then switch on What if one of us
        dies? under the chart to see the payouts and the cover gap — how much more cover the
        survivor would need.
      </InfoBox>
      {policies.map((pol, i) => (
        <LifePolicyCard
          key={i}
          policy={pol}
          onChange={(patch) => update(i, patch)}
          onRemove={() => set('lifePolicies')(policies.filter((_, j) => j !== i))}
        />
      ))}
      <AddEventButton
        onClick={() => set('lifePolicies')([...policies, { ...LIFE_POLICY_NEW }])}
        label="+ Add a life cover policy"
      />
      {premiums > 0 && (
        <div
          style={{
            color: 'var(--text-muted)',
            fontSize: 11,
            fontFamily: 'var(--font-body)',
            marginTop: 10,
          }}
        >
          Premiums: {fmtGBP(premiums)} a month ({fmtGBP(premiums * 12)} a year), paid while each
          policy runs.
        </div>
      )}
    </>
  );
}

// ── Defined benefit scheme editor (Pension tab) ─────────────────────────────
// Last number in a typed value, so "1/54" reads as 54.
const parseLastNumber = (str) => {
  const m = String(str).match(/(\d+(?:\.\d+)?)\s*$/);
  return m ? parseFloat(m[1]) : NaN;
};

function DbSchemeCard({ p, scheme: s, result, onChange, onRemove }) {
  const [showDetails, setShowDetails] = useState(false);
  const enabled = s.enabled !== false;
  const inPayment = s.status === 'inPayment';
  const active = s.status === 'active';
  const factor = dbPaymentFactor(
    s.normalPensionAge,
    s.paymentAge,
    s.earlyReductionPct / 100,
    s.lateIncreasePct / 100
  );
  const yearsOff = Math.abs(s.paymentAge - s.normalPensionAge);
  return (
    <EventCard
      accent="#2dd4bf"
      enabled={enabled}
      label={s.label}
      placeholder="Scheme name"
      onLabel={(v) => onChange({ label: v })}
      onToggle={() => onChange({ enabled: !enabled })}
      onRemove={onRemove}
    >
      <Select
        label="Status"
        value={s.status}
        options={DB_STATUS_OPTIONS}
        onChange={(v) => onChange({ status: v })}
        help="Still building it up: you're an active member, earning more pension each year you work. Left the scheme: a deferred pension that grows until you take it. Already being paid: a pension in payment now."
      />
      <Slider
        label={inPayment ? 'Pension being paid' : 'Pension built up so far'}
        value={s.pension}
        min={0}
        max={60_000}
        step={100}
        format={(v) => `${fmtGBP(v)}/yr`}
        onChange={(v) => onChange({ pension: Math.max(0, v) })}
        color="#2dd4bf"
        allowInput
        help={
          inPayment
            ? 'The yearly pension you are paid now, before tax.'
            : "The yearly pension you have built up so far, from your latest benefit statement (in today's money, before any lump sum or early/late adjustment). Not the projected figure at retirement — the app projects that itself."
        }
      />
      {active && (
        <>
          <Slider
            label="Build-up rate"
            value={s.accrualDenominator}
            min={30}
            max={100}
            step={1}
            format={(v) => `1/${v}`}
            parse={parseLastNumber}
            onChange={(v) => onChange({ accrualDenominator: Math.max(10, v) })}
            color="#2dd4bf"
            allowInput
            help="The share of each year's pensionable pay you earn as pension: 1/54 means £1,000 a year of pension for every £54,000 of pay. Career average examples: NHS 2015 1/54, Teachers 2015 1/57, LGPS 1/49. Pensionable pay is taken as your salary (after any working-hours change)."
          />
          <Slider
            label="Your contribution"
            value={s.memberContributionPct}
            min={0}
            max={15}
            step={0.1}
            format={fmtPct}
            onChange={(v) => onChange({ memberContributionPct: Math.max(0, v) })}
            color="#2dd4bf"
            allowInput
            help="Your own contribution, as a % of pay. Paid through payroll by a net pay arrangement: it gets income tax relief but, unlike salary sacrifice, no National Insurance relief."
          />
          <Select
            label="Growth while building up"
            value={s.inServiceRevaluation}
            options={DB_REVALUATION_OPTIONS}
            onChange={(v) => onChange({ inServiceRevaluation: v })}
            help="How pension you have already built up grows each year while you're still in the scheme. Career average schemes add a set rate (CPI or CPI plus a margin); in a final salary scheme it effectively follows your pay."
          />
        </>
      )}
      {!inPayment && (
        <>
          <Slider
            label="Normal pension age"
            value={s.normalPensionAge}
            min={55}
            max={70}
            step={1}
            format={fmtAge}
            onChange={(v) => onChange({ normalPensionAge: Math.round(v) })}
            color="#2dd4bf"
            allowInput
            help="The age the scheme pays your full pension without reduction. In most current public-sector schemes it's your state pension age; older sections often use 60 or 65."
          />
          <Slider
            label="Take it from"
            value={s.paymentAge}
            min={Math.max(55, p.currentAge)}
            max={75}
            step={1}
            format={fmtAge}
            onChange={(v) => onChange({ paymentAge: Math.round(v) })}
            color="#2dd4bf"
            allowInput
            annotation={() =>
              factor === 1
                ? 'Full pension — taken at normal pension age.'
                : `${factor < 1 ? 'Reduced' : 'Increased'} to ${Math.round(factor * 100)}% for taking it ${yearsOff} year${yearsOff === 1 ? '' : 's'} ${factor < 1 ? 'early' : 'late'}.`
            }
            help="When the pension starts. Taking it before normal pension age reduces it for life; taking it later increases it (rates in Scheme details). An active scheme stops building up when you retire or start taking it."
          />
          <Toggle
            label="Tax-free cash"
            value={s.lumpSum}
            optA={{ value: 'none', label: 'Full pension' }}
            optB={{ value: 'max', label: 'Maximum cash' }}
            onChange={(v) => onChange({ lumpSum: v })}
            help="Most schemes let you give up some pension for a tax-free lump sum when it starts. Maximum takes as much as HMRC allows (about 4.3× the pension at 12:1), within the Lump Sum Allowance you share with your other pensions. The cash goes into your ISA, then GIA. At 12:1, each £12 of cash costs £1 a year of pension for life — about 15 years of it after basic-rate tax — so it's usually poor value if you expect a long retirement, though the cash is flexible."
          />
          {s.lumpSum === 'max' && (
            <Slider
              label="Commutation factor"
              value={s.commutationFactor}
              min={8}
              max={25}
              step={0.5}
              format={(v) => `${v}:1`}
              parse={parseLastNumber}
              onChange={(v) => onChange({ commutationFactor: Math.max(1, v) })}
              color="#2dd4bf"
              allowInput
              help="Pounds of tax-free cash you get for each £1 a year of pension you give up. 12:1 is standard in public-sector schemes; private schemes often offer more at older ages."
            />
          )}
        </>
      )}
      <button
        onClick={() => setShowDetails((v) => !v)}
        style={{
          background: 'none',
          border: 'none',
          padding: '0 0 10px',
          color: 'var(--text-secondary)',
          fontFamily: 'var(--font-body)',
          fontSize: 11,
          cursor: 'pointer',
        }}
      >
        {showDetails ? 'Scheme details ▾' : 'Scheme details ▸'}
      </button>
      {showDetails && (
        <>
          {!inPayment && (
            <>
              <Slider
                label="Reduction per year early"
                value={s.earlyReductionPct}
                min={0}
                max={10}
                step={0.1}
                format={fmtPct}
                onChange={(v) => onChange({ earlyReductionPct: Math.max(0, v) })}
                color="#2dd4bf"
                allowInput
                help="How much the pension is cut for each year it starts before normal pension age. Schemes use actuarial tables; around 4–6% a year is typical."
              />
              <Slider
                label="Increase per year late"
                value={s.lateIncreasePct}
                min={0}
                max={10}
                step={0.1}
                format={fmtPct}
                onChange={(v) => onChange({ lateIncreasePct: Math.max(0, v) })}
                color="#2dd4bf"
                allowInput
                help="How much the pension rises for each year it starts after normal pension age, if the scheme allows it."
              />
              <Select
                label="Increases before it's paid"
                value={s.deferredIncreases}
                options={DB_INCREASE_OPTIONS.filter((o) => o.value !== 'none')}
                onChange={(v) => onChange({ deferredIncreases: v })}
                help="How a deferred pension grows between leaving the scheme and taking it. Public-sector schemes increase it in line with CPI; private schemes usually cap the increase."
              />
              <Slider
                label="Automatic lump sum"
                value={s.automaticLumpSum}
                min={0}
                max={200_000}
                step={500}
                format={fmtGBP}
                onChange={(v) => onChange({ automaticLumpSum: Math.max(0, v) })}
                color="#2dd4bf"
                allowInput
                help="Tax-free cash some older sections pay on top of the pension (e.g. 3× pension in the NHS 1995 section), from your statement in today's money. It grows like the pension and uses your Lump Sum Allowance."
              />
            </>
          )}
          <Select
            label="Increases once paid"
            value={s.paymentIncreases}
            options={DB_INCREASE_OPTIONS}
            onChange={(v) => onChange({ paymentIncreases: v })}
            help="How the pension rises each year once it's being paid. Public-sector pensions rise with CPI; private schemes often cap increases at 5% or 2.5%, and some pay none."
          />
          {p.householdMode === 'couple' && (
            <>
              <Slider
                label="Survivor's pension"
                value={s.survivorPensionPct ?? 50}
                min={0}
                max={100}
                step={1}
                format={(v) => `${v}%`}
                onChange={(v) => onChange({ survivorPensionPct: Math.min(100, Math.max(0, v)) })}
                color="#2dd4bf"
                allowInput
                help="If this member dies, the share of their pension paid for life to their surviving partner — commonly 50% (e.g. 37.5% in the NHS 2015 scheme, 50% in many private schemes). Based on the pension built up, or being paid, at the death."
              />
              <Toggle
                label="Paid to an unmarried partner"
                value={s.survivorUnmarried ?? 'yes'}
                optA={{ value: 'yes', label: 'Yes' }}
                optB={{ value: 'no', label: 'No' }}
                onChange={(v) => onChange({ survivorUnmarried: v })}
                help="Most public-sector schemes pay a survivor's pension to a partner you weren't married to if you've nominated them; many private schemes pay only spouses and civil partners. Check your scheme rules."
              />
            </>
          )}
        </>
      )}
      {enabled && result && (
        <div
          style={{
            color: 'var(--text-muted)',
            fontSize: 11,
            fontFamily: 'var(--font-body)',
            lineHeight: 1.5,
          }}
        >
          {result.startAge === null
            ? `Not paid before age ${p.maxAge}, the end of the projection.`
            : inPayment
              ? `Paying ${fmtGBP(result.pensionAtStartReal)}/yr, rising each year as set.`
              : `Paid from ${result.startAge}: ${fmtGBP(result.pensionAtStartReal)}/yr in today's money` +
                (result.lumpSumReal > 0 ? ` + ${fmtGBP(result.lumpSumReal)} tax-free cash.` : '.')}
        </div>
      )}
    </EventCard>
  );
}

function DbPensionsEditor({ p, set, dbSummary }) {
  const schemes = p.dbPensions ?? [];
  const update = (i, patch) =>
    set('dbPensions')(schemes.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  // The projection only includes enabled schemes, in order.
  const resultIndex = [];
  let k = 0;
  for (const s of schemes) resultIndex.push(s.enabled !== false ? k++ : -1);
  return (
    <div style={{ marginBottom: 20 }}>
      <p style={eventIntroStyle}>
        A defined benefit (final salary or career average) pension pays a guaranteed income for life
        from your scheme, worked out from your pay and service rather than an invested pot. Add each
        scheme from its latest benefit statement.
      </p>
      {schemes.map((s, i) => (
        <DbSchemeCard
          key={i}
          p={p}
          scheme={s}
          result={resultIndex[i] >= 0 ? dbSummary?.[resultIndex[i]] : null}
          onChange={(patch) => update(i, patch)}
          onRemove={() => set('dbPensions')(schemes.filter((_, j) => j !== i))}
        />
      ))}
      <AddEventButton
        onClick={() =>
          set('dbPensions')([
            ...schemes,
            { ...DB_NEW_SCHEME, paymentAge: Math.max(DB_NEW_SCHEME.paymentAge, p.currentAge) },
          ])
        }
        label="+ Add a defined benefit scheme"
      />
    </div>
  );
}

// How long the ONS life tables expect someone of this sex and year of birth to
// live — context for the lifetime-solvency figure and the model horizon.
function LifeExpectancyReadout({ p }) {
  const birthYear = CURRENT_YEAR - p.currentAge;
  const averageAge = Math.round(p.currentAge + lifeExpectancy(p.currentAge, p.sex, birthYear));
  // Oldest age that at least one in four people of this cohort reach.
  let quarterAge = p.currentAge;
  while (survivalToAge(p.currentAge, quarterAge + 1, p.sex, birthYear) >= 0.25) quarterAge++;
  const who = p.sex === 'neutral' ? 'Someone' : p.sex === 'female' ? 'A woman' : 'A man';
  return (
    <div
      style={{
        color: 'var(--text-muted)',
        fontSize: 11,
        fontFamily: 'var(--font-body)',
        lineHeight: 1.5,
      }}
    >
      {who} born in {birthYear} lives to {averageAge} on average; 1 in 4 reach {quarterAge} (ONS
      life tables).
    </div>
  );
}

// Read-only display of the tax-optimal employee contribution (Auto mode).
// Solves the optimal salary-sacrifice rate from the current salary and employer
// rate, then explains what it did — the value used by the projection comes from
// the same solver via effectiveEmployeePensionRate.
function AutoContributionReadout({ p }) {
  let auto;
  const db = dbFirstYear(p);
  try {
    auto = optimalEmployeePensionContribution(p.grossIncome, p.employerPensionPct / 100, {
      employerMatch: p.employerMatch,
      employerMatchThreshold: p.employerMatchThreshold / 100,
      netPayContributions: db.memberContribution,
      otherPensionInput: db.pensionInput,
    });
  } catch {
    return <InfoBox>Enter a valid salary to compute the tax-optimal contribution.</InfoBox>;
  }

  const pct = (auto.employeeRate * 100).toFixed(1);
  const gross = fmtGBP(p.grossIncome);
  const target = fmtGBP(auto.targetIncome); // £100,000 at today's thresholds
  const emp = fmtGBP(auto.employeeContribution);
  const total = fmtGBP(auto.totalContribution);
  const employer = fmtGBP(auto.employerContribution);
  const erPct = (auto.employerRate * 100).toFixed(1);

  // With matching the employer pays its full rate once the required minimum is
  // met (which Auto always does), so the match is never partial.
  const matchClause = auto.employerMatched ? `, the full ${erPct}% employer match` : '';
  const breachNote = auto.annualAllowanceBreached
    ? ` This exceeds the ${fmtGBP(auto.annualAllowance)} annual allowance, so an annual-allowance charge would apply to the excess.`
    : '';

  // Taxable pay before and after the sacrifice: a DB scheme's member
  // contributions (net pay) have already come off.
  const startTaxable = p.grossIncome - db.memberContribution;
  const endTaxable = startTaxable - auto.employeeContribution;
  const dbNote =
    db.pensionInput > 0
      ? `Your DB scheme is allowed for: its ${fmtGBP(db.memberContribution)}/yr contribution already lowers taxable pay, and its build-up counts as ${fmtGBP(db.pensionInput)} of pension input against the annual allowance. `
      : '';
  const abovePA = startTaxable > auto.targetIncome + 0.5;
  let explanation;
  if (!abovePA) {
    // Income at/below £100,000 — the personal allowance is safe already.
    if (auto.employeeContribution === 0) {
      explanation =
        `At ${fmtGBP(startTaxable)} your taxable income is below ${target}, so your full tax-free personal allowance is ` +
        `already safe — there is nothing to protect` +
        (auto.employerMatched ? ', and no employer match to capture' : '') +
        `. The tax-optimal contribution is 0%. `;
    } else {
      // Matched below £100k: contribute the required minimum to earn the match.
      explanation =
        `At ${gross} your personal allowance is already safe (income below ${target}). You contribute ` +
        `${pct}% (${emp}/yr) to earn the full ${erPct}% employer match — ${total}/yr into your ` +
        `pension in total. `;
    }
  } else if (endTaxable <= auto.targetIncome + 0.5) {
    // Income above £100,000, and the sacrifice reaches the target.
    explanation =
      `Sacrificing ${pct}% (${emp}/yr) brings your taxable income from ${fmtGBP(startTaxable)} down to ${target}, ` +
      `reclaiming your full tax-free personal allowance. Total pension input ${total}/yr ` +
      `(incl. ${employer} employer${matchClause}).${breachNote} `;
  } else {
    // The annual allowance stops the sacrifice reaching £100,000.
    explanation =
      `Sacrificing ${pct}% (${emp}/yr) brings your taxable income from ${fmtGBP(startTaxable)} down to ${fmtGBP(endTaxable)}. ` +
      `The ${fmtGBP(auto.annualAllowance)} annual allowance stops it reaching ${target}, so part of ` +
      `your personal allowance stays tapered away. Total pension input ${total}/yr ` +
      `(incl. ${employer} employer${matchClause}).${breachNote} `;
  }

  return (
    <>
      <div style={{ marginBottom: 14 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 4,
          }}
        >
          <span
            style={{
              color: 'var(--text-secondary)',
              fontSize: 11,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
              fontWeight: 500,
            }}
          >
            Your rate
          </span>
          <span
            style={{
              color: '#4f8ef7',
              fontFamily: 'var(--font-mono)',
              fontSize: 18,
              fontWeight: 600,
            }}
          >
            {pct}%
          </span>
        </div>
        <div style={{ color: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-mono)' }}>
          {fmtGBP(auto.employeeContribution)}/yr via salary sacrifice
        </div>
      </div>
      <InfoBox>
        {explanation}
        {dbNote}
        Based on today&apos;s salary and 2026/27 thresholds; the rate is held constant as your pay
        grows, and affordability is not considered.
      </InfoBox>
    </>
  );
}

// Warns (without capping) when a manual employee + employer contribution exceeds
// the annual allowance in the first year. Auto mode carries its own breach note.
function ManualAllowanceWarning({ p }) {
  const { breached, total, allowance, db } = manualAllowanceStatus(p);
  if (!breached) return null;
  return (
    <InfoBox tone="warn">
      ⚠ Your employee + employer contributions{db ? ' plus your DB build-up' : ''} total{' '}
      {fmtGBP(total)} this year — above the {fmtGBP(allowance)} annual allowance. The excess would
      normally face an annual-allowance charge, which this model flags but doesn&apos;t apply (nor
      does it model carrying forward unused allowance from the past three years). Based on
      today&apos;s salary.
    </InfoBox>
  );
}

// Read-only display of the annual savings the expenses input implies, closing
// the feedback loop for the residual (expenses → savings) model: savings is
// whatever's left of net take-home after debt payments and living expenses.
// Shown for the first projected year, in today's money.
function DerivedSavingsReadout({ derived }) {
  if (!derived) return null;
  const { amount, netTakeHome, justMe } = derived;
  const rate = netTakeHome > 0 ? Math.round((amount / netTakeHome) * 100) : 0;
  return (
    <div style={{ marginTop: -8, marginBottom: 20 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          marginBottom: 3,
        }}
      >
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            color: 'var(--text-secondary)',
            fontSize: 11,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            fontWeight: 500,
          }}
        >
          Derived Annual Savings
          <HelpTip
            title="Derived annual savings"
            text="What's left of your net take-home after debt payments and living expenses each year — the model invests it (ISA first, then GIA). This is not a separate input: change your living expenses (or debts) to change it. Shown for the first year in today's money; it varies over time as your salary, debts and expenses evolve."
          />
        </span>
        <span
          style={{
            color: '#34d399',
            fontFamily: 'var(--font-mono)',
            fontSize: 16,
            fontWeight: 600,
          }}
        >
          {fmtGBP(amount)}
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>/yr</span>
        </span>
      </div>
      <div style={{ color: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-mono)' }}>
        {amount === 0
          ? "today's money · nothing left to save — lower expenses or debt to free up savings"
          : `${netTakeHome > 0 ? `${rate}% of take-home · ` : ''}today's money`}
        {justMe && ' · Just me view'}
      </div>
    </div>
  );
}

// Read-only display of the voluntary Class 3 state-pension top-up result (from
// the deterministic projection). Explains what was bought, its cost, or why
// nothing was bought.
function TopUpReadout({ p, topUp }) {
  if (!topUp) return null;
  const { yearsBought, totalCost, niAccrued, niWithTopUp } = topUp;
  const full = 35;
  const minY = 10;
  let msg;
  if (yearsBought > 0) {
    msg =
      `Buys ${yearsBought} voluntary Class 3 year${yearsBought === 1 ? '' : 's'} between retirement ` +
      `and state pension age, lifting you to ${niWithTopUp}/${full} qualifying years. About ${fmtGBP(LIFECYCLE_CONSTANTS.statePension.class3AnnualCost)}/yr ` +
      `(today's money); ${fmtGBP(totalCost)} in total funded from your pots over the bridge years.`;
  } else if (niAccrued >= full) {
    msg = `You already have ${niAccrued} qualifying years — the full state pension needs ${full}, so there's nothing to top up.`;
  } else {
    const bridge = Math.max(0, p.statePensionAge - p.retirementAge);
    const reachable = niAccrued + Math.min(full - niAccrued, bridge);
    if (bridge <= 0) {
      msg =
        'No years bought: you reach state pension age at (or before) retirement, so there are no ' +
        'bridge years to fill. Add pre-retirement gap years to National Insurance years so far instead.';
    } else if (reachable < minY) {
      msg =
        `No years bought: even filling every available year you'd reach only ${reachable}/${full}, ` +
        `below the ${minY} needed for any state pension.`;
    } else {
      msg =
        "No years bought: your pots can't afford the contributions on top of your spending. Free " +
        'up funds or lower expenses to enable it.';
    }
  }
  return <InfoBox>{msg}</InfoBox>;
}

// Annuity settings + the central projection's outcome. Rendered in the Retire
// tab when the annuity is switched on.
function AnnuityControls({ p, set, annuity }) {
  const minAge = Math.max(p.pensionAccessAge, p.retirementAge);
  const buyAge = Math.max(p.annuityPurchaseAge, minAge);
  const typeName = p.annuityInflationLinked ? 'inflation-linked' : 'level';
  const typicalPct = illustrativeAnnuityRate(buyAge, p.annuityInflationLinked) * 100;
  const usingTypical = p.annuityRatePct == null;
  const essentials = Math.min(p.essentialExpenses, p.targetNetExpenses);
  const caption = {
    color: 'var(--text-muted)',
    fontSize: 11,
    fontFamily: 'var(--font-body)',
    lineHeight: 1.5,
  };

  let outcome = null;
  if (annuity) {
    if (annuity.notNeeded) {
      outcome = 'Not needed: your state pension already covers your essential expenses.';
    } else if (annuity.purchased) {
      const pct = Math.round(annuity.coverage * 100);
      outcome =
        `At ${annuity.purchaseAge} it buys ${fmtGBP(annuity.incomeReal)}/yr before tax ` +
        `(today's money) for ${fmtGBP(annuity.price)} of pension` +
        (pct < 100 ? ` — only ${pct}% of the target income; the pension can't afford more.` : '.');
    } else if (annuity.purchaseAge == null) {
      outcome = 'The purchase age is beyond your planning horizon, so nothing is bought.';
    } else {
      outcome = `Your pension is used up by ${annuity.purchaseAge}, so nothing can be bought.`;
    }
  }

  return (
    <>
      <Slider
        label="Buy at age"
        value={buyAge}
        min={minAge}
        max={Math.max(minAge + 1, p.maxAge - 1)}
        step={1}
        format={fmtAge}
        annotation={
          buyAge < 65
            ? () => 'Early purchases lock in a low rate for decades — see the note below'
            : undefined
        }
        onChange={(v) => set('annuityPurchaseAge')(Math.max(0, Math.round(v)))}
        allowInput
        help="When the annuity is bought. Earliest is your pension access age (or retirement, if later). Rates rise with age because the pooling bonus from buyers who die early grows — many people draw down first and consider annuitising in their 70s."
      />
      <Toggle
        label="Size the income to"
        value={p.annuitySizing}
        optA={{ value: 'essential', label: 'Essentials' }}
        optB={{ value: 'fixed', label: 'Fixed income' }}
        onChange={set('annuitySizing')}
        help="Essentials: buy just enough that your state pension plus the annuity, after tax, cover your essential expenses — a guaranteed floor for life. Fixed income: buy a set amount of income (before tax). Either way, if the pension can't afford it, it buys what it can."
      />
      {p.annuitySizing === 'essential' ? (
        <div style={{ ...caption, marginTop: -12, marginBottom: 20 }}>
          Covers your essential expenses of {fmtGBP(essentials)}/yr (today&apos;s money, set above)
          together with your state pension, after tax.
        </div>
      ) : (
        <Slider
          label="Annuity income (before tax)"
          value={p.annuityIncome}
          min={1_000}
          max={60_000}
          step={500}
          format={fmtGBP}
          annotation={() => "per year, today's money"}
          onChange={(v) => set('annuityIncome')(Math.max(0, v))}
          allowInput
          help="The gross annual income to buy, in today's money. It is taxed as income on top of your state pension. Income beyond what you need in a year is saved rather than lost."
        />
      )}
      <Toggle
        label="Income type"
        value={p.annuityInflationLinked ? 'yes' : 'no'}
        optA={{ value: 'yes', label: 'Inflation-linked' }}
        optB={{ value: 'no', label: 'Level' }}
        onChange={(v) => set('annuityInflationLinked')(v === 'yes')}
        help="Inflation-linked income rises with prices each year, so it keeps its value — but starts around 2 percentage points lower. Level income stays fixed in cash, so it starts higher but roughly halves in real terms over 28 years of 2.5% inflation."
      />
      <Slider
        label="Annuity rate"
        value={usingTypical ? typicalPct : p.annuityRatePct}
        min={2}
        max={15}
        step={0.1}
        format={(v) => `${v.toFixed(1)}%`}
        annotation={() =>
          usingTypical
            ? `Typical ${typeName} rate at ${buyAge} (illustrative) — enter a real quote to override`
            : `Your quote · typical ${typeName} rate at ${buyAge}: ${typicalPct.toFixed(1)}%`
        }
        // Typed quotes may go beyond the slider, but stay within what the
        // engine accepts (a rate above 0%, at most 50%).
        onChange={(v) => set('annuityRatePct')(Math.min(50, Math.max(0.1, v)))}
        allowInput
        help="First-year income as a % of the price (7% → £7,000/yr per £100,000). The default comes from an illustrative table of UK single-life rates with no guarantee period; real rates move with gilt yields and are higher for some health conditions, so replace it with a quote (MoneyHelper has a comparison tool)."
      />
      {!usingTypical && (
        <button
          onClick={() => set('annuityRatePct')(null)}
          style={{
            marginTop: -12,
            marginBottom: 20,
            padding: 0,
            background: 'none',
            border: 'none',
            color: 'var(--accent-gold)',
            fontFamily: 'var(--font-body)',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          Use the typical rate instead
        </button>
      )}
      {outcome && (
        <div
          style={{
            marginBottom: 16,
            padding: '9px 12px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--bg-card)',
            ...caption,
            color: 'var(--text-secondary)',
          }}
        >
          <span style={{ color: '#a78bfa', fontWeight: 600 }}>Central projection · </span>
          {outcome}
        </div>
      )}
      <InfoBox collapsible>
        {
          'An annuity swaps part of your pension for income guaranteed for life — insurance against living a long time.\n\n'
        }
        {
          'Timing: you can buy from your pension access age, but buying early locks in a low rate for decades, and the pooling bonus from buyers who die early (the reason annuities beat drawdown later in life) is small until your 70s. A common approach is to draw down first and consider annuitising later.\n\n'
        }
        {
          'Trade-off: the capital is gone — your pot drops at the purchase age and that money can’t be passed on. In Monte Carlo, compare "essentials secured for life" rather than the full-target solvency figure: the annuity protects the floor, while the rest of your target now comes from a smaller pot.\n\n'
        }
        {
          'Simplified: single life, no guarantee period, rate fixed at purchase. If you are not taking the lump sum up front, 25% of the pension used is paid tax-free first (within the lump sum allowance).'
        }
      </InfoBox>
    </>
  );
}

// The Bank of England base rate a tracker follows: set once, under
// Assumptions › Economy, and shown read-only where a rate tracks it.
function BaseRateNote({ rate, goTo }) {
  return (
    <div
      style={{
        marginTop: -8,
        marginBottom: 16,
        fontSize: 11,
        color: 'var(--text-muted)',
        fontFamily: 'var(--font-body)',
      }}
    >
      Bank of England base rate: {fmtPct(rate)}, set in{' '}
      <button
        type="button"
        onClick={() => goTo?.('assumptions', 'Economy')}
        style={{
          background: 'none',
          border: 'none',
          padding: 0,
          color: 'var(--accent-gold)',
          cursor: 'pointer',
          font: 'inherit',
          textDecoration: 'underline',
        }}
      >
        Assumptions › Economy
      </button>
    </div>
  );
}

// The settings for one tab. Person tabs (You, Partner) get that person's
// inputs as `p` / `set`; the Household and Assumptions tabs the shared ones.
// `couple`: planning with a partner. `goTo(scope, tab)` opens another tab.
function TabContent({
  tab,
  p,
  set,
  setMany,
  derived,
  topUp,
  annuity,
  dbSummary,
  couple = false,
  goTo,
}) {
  switch (tab) {
    case 'Personal':
      return (
        <>
          <Slider
            label="Current age"
            value={p.currentAge}
            min={18}
            max={60}
            step={1}
            format={fmtAge}
            onChange={(v) => {
              set('currentAge')(v);
              if (p.retirementAge <= v) set('retirementAge')(v + 1);
            }}
            allowInput
            help="Your current age in whole years. The projection runs from this age to your model horizon."
          />
          {/* Sex — mortality basis for the lifetime-solvency metric */}
          <div style={{ marginBottom: 16 }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 6,
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontFamily: 'var(--font-body)',
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                Sex (for life expectancy)
                <HelpTip
                  title="Sex (for life expectancy)"
                  text="Sets the death rates used for the lifetime-solvency figure — the chance of never running out of money while you're alive. They come from the ONS projected life tables (2024-based) for your sex and year of birth, so they include the improvements in life expectancy ONS expects in the years ahead. Women live longer on average, which means more exposure to late shortfalls. 'Neutral' averages the male and female rates. This affects only the lifetime-solvency number, never the projection itself or the fan bands. It's a population average, not your individual health."
                />
              </span>
              <div
                style={{
                  display: 'flex',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 5,
                  overflow: 'hidden',
                }}
              >
                {[
                  { label: 'Female', value: 'female' },
                  { label: 'Male', value: 'male' },
                  { label: 'Neutral', value: 'neutral' },
                ].map(({ label, value }) => (
                  <button
                    key={value}
                    onClick={() => set('sex')(value)}
                    style={{
                      padding: '3px 9px',
                      background: p.sex === value ? 'var(--accent-gold)' : 'transparent',
                      border: 'none',
                      color: p.sex === value ? 'var(--accent-gold-text)' : 'var(--text-secondary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10,
                      fontWeight: 600,
                      letterSpacing: '0.05em',
                      cursor: 'pointer',
                      transition: 'all 0.15s',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <LifeExpectancyReadout p={p} />
          </div>
          <Slider
            label="Retirement age"
            value={p.retirementAge}
            min={p.currentAge + 1}
            max={80}
            step={1}
            format={fmtAge}
            onChange={(v) => set('retirementAge')(Math.max(v, p.currentAge + 1))}
            allowInput
            help="The age at which you plan to stop working. From this point the model switches to drawdown mode, spending from your pots to meet your target expenses."
          />
          <Slider
            label="Salary (before tax)"
            value={p.grossIncome}
            min={15_000}
            max={300_000}
            step={1_000}
            format={fmtGBP}
            onChange={set('grossIncome')}
            allowInput
            help="Your pre-tax annual salary. Used to calculate pension contributions (employee and employer). Wage growth applies annually."
          />
          <WorkingHoursSection
            p={p}
            events={p.employmentChanges ?? []}
            onChange={set('employmentChanges')}
            accent="#2dd4bf"
          />
          {couple && (
            <Slider
              label="Death-in-service"
              value={p.deathInServiceMultiple ?? 0}
              min={0}
              max={10}
              step={1}
              format={(v) => (v > 0 ? `${v}× salary` : 'None')}
              onChange={(v) => set('deathInServiceMultiple')(Math.min(20, Math.max(0, v)))}
              allowInput
              help="A lump sum your employer's scheme pays if you die while working there, as a multiple of salary (often 2× to 4×; check your scheme booklet). Paid to your partner, normally outside your estate, so no inheritance tax. It stops when you stop working."
            />
          )}
        </>
      );

    case 'Pension':
      return (
        <>
          {/* Employer contribution first — it's an input the employee optimiser uses. */}
          <Toggle
            label="Employer contribution"
            value={p.employerMatch ? 'matched' : 'fixed'}
            optA={{ value: 'fixed', label: 'Fixed' }}
            optB={{ value: 'matched', label: 'Matched' }}
            onChange={(v) => set('employerMatch')(v === 'matched')}
            help="Fixed: your employer always contributes the percentage below, regardless of what you pay in. Matched: your employer pays that percentage only if you contribute at least the required minimum (set below), and nothing if you fall short. This captures real schemes — including non-1:1 and tiered offers — by their best rung: the smallest employee contribution that unlocks the largest employer one (e.g. put in 6% to get 12%). Auto mode assumes you take the full offer."
          />
          <Slider
            label={p.employerMatch ? 'Employer rate (max)' : 'Employer rate'}
            value={p.employerPensionPct}
            min={0}
            max={20}
            step={0.5}
            format={fmtPct}
            onChange={set('employerPensionPct')}
            color="#4f8ef7"
            allowInput
            help={
              p.employerMatch
                ? "The maximum your employer contributes, as a percentage of gross salary — paid in full once you meet the required employee minimum below, and not at all if you fall short (partial tiers are not modelled). It's free money added on top of your salary."
                : "Your employer's pension contribution as a percentage of your gross salary. This is paid on top of your salary and doesn't cost you anything directly — sometimes called 'free money'."
            }
          />
          {p.employerMatch && (
            <Slider
              label="Your rate to get the match"
              value={p.employerMatchThreshold}
              min={0}
              max={20}
              step={0.5}
              format={fmtPct}
              onChange={set('employerMatchThreshold')}
              color="#4f8ef7"
              allowInput
              help="The minimum you must contribute to receive the full employer contribution above. For a tiered scheme, enter the employee percentage for the top tier you'll take (e.g. 6% to earn 12%). Your employee contribution is floored at this minimum in both Manual and Auto modes, since contributing less would forfeit the whole employer contribution."
            />
          )}
          <Toggle
            label="Your contribution"
            value={p.employeePensionAuto ? 'auto' : 'manual'}
            optA={{ value: 'manual', label: 'Manual' }}
            optB={{ value: 'auto', label: 'Auto (tax-optimal)' }}
            onChange={(v) => set('employeePensionAuto')(v === 'auto')}
            help="Manual: set your salary-sacrifice percentage yourself. Auto (tax-optimal): the app solves for the employee contribution that protects your tax-free personal allowance — it brings your taxable income down to £100,000, the point above which the allowance tapers away (an effective 60% marginal rate up to £125,140). It uses your salary, your employer contribution and the £60,000 annual allowance (tapered for high earners), and never sacrifices below the personal allowance. If your income is already below £100,000 there is nothing to protect, so it recommends 0%. When your employer contribution is Matched, it also contributes at least the required minimum to earn the full employer contribution. Based on today's salary and 2026/27 thresholds; affordability is not considered."
          />
          {p.employeePensionAuto ? (
            <AutoContributionReadout p={p} />
          ) : (
            <Slider
              label="Your rate"
              value={manualEmployeePensionPct(p)}
              min={p.employerMatch ? p.employerMatchThreshold : 0}
              max={50}
              step={0.5}
              format={fmtPct}
              onChange={(v) =>
                set('employeePensionPct')(
                  p.employerMatch ? Math.max(v, p.employerMatchThreshold) : v
                )
              }
              color="#4f8ef7"
              allowInput
              help={
                p.employerMatch
                  ? `Your pension contribution as a percentage of gross salary, paid via salary sacrifice (income tax + NI relief). It can't go below the ${fmtPct(p.employerMatchThreshold)} your employer requires for its match: contributing less would forfeit the whole employer contribution, so it's floored at the required minimum.`
                  : 'Your pension contribution as a percentage of gross salary, paid via salary sacrifice. This reduces your taxable income, saving income tax and National Insurance.'
              }
            />
          )}
          {!p.employeePensionAuto && <ManualAllowanceWarning p={p} />}
          <Slider
            label="Pension pot"
            value={p.pensionBalance}
            min={0}
            max={500_000}
            step={1_000}
            format={fmtGBP}
            onChange={set('pensionBalance')}
            color="#4f8ef7"
            allowInput
            help="Your current pension pot value. This is your defined contribution (DC) pension — the pot you own, not a final salary (DB) scheme. Grows with investment returns each year."
          />
          <Slider
            label="Pension access age"
            value={p.pensionAccessAge}
            min={50}
            max={60}
            step={1}
            format={fmtAge}
            onChange={set('pensionAccessAge')}
            color="#4f8ef7"
            allowInput
            help="The earliest age you can access your defined-contribution pension — the Normal Minimum Pension Age. It's 55 today, rising to 57 from April 2028, so 57 is the safe default for anyone retiring in the years ahead. If you retire before this age, the model can't touch your pension yet: it bridges spending from your ISA and GIA until you reach it, taking any tax-free lump sum then, and shows a shortfall if those pots run dry first. Marked on the chart alongside your retirement and state pension ages."
          />
          <InfoBox>
            Contributions are via salary sacrifice, reducing both income tax and employee NI. Annual
            allowance: £60,000. PCLS (tax-free lump sum): up to 25%. Pension accessible from age{' '}
            {p.pensionAccessAge}.
          </InfoBox>
          <SecHead>Tax-free lump sum</SecHead>
          <Toggle
            label="Take the lump sum at retirement"
            value={p.takePCLS ? 'yes' : 'no'}
            optA={{ value: 'yes', label: 'Yes' }}
            optB={{ value: 'no', label: 'No' }}
            onChange={(v) => set('takePCLS')(v === 'yes')}
            help={
              p.takePCLS
                ? 'Lump sum taken upfront: 25% of the pension (capped at £268,275) is paid out tax-free at retirement; the rest is drawn down as fully taxable income.'
                : 'Phased withdrawals (UFPLS): the pension stays uncrystallised; each withdrawal is 25% tax-free + 75% taxable income until the £268,275 lifetime allowance is exhausted.'
            }
          />
          <InfoBox collapsible>
            {
              'PCLS (Pension Commencement Lump Sum) is a one-off tax-free payment taken when you crystallise your pension at retirement, capped at 25% of the pot or £268,275 lifetime — whichever is lower.\n\n'
            }
            {
              'Yes — the full 25% lump sum is paid out immediately. The cash goes into your ISA first (up to £20k/year), with any surplus added to your GIA at cost. The remaining 75% of the pension is then drawn down as fully taxable income each year.\n\n'
            }
            {
              'No — the pension stays uncrystallised and is accessed via UFPLS (Uncrystallised Fund Pension Lump Sum Payments). Each individual withdrawal is split 25% tax-free + 75% taxable income, with the cumulative tax-free portion tracked against the same £268,275 lifetime Lump Sum Allowance. Once that allowance is exhausted, 100% of each withdrawal becomes taxable.\n\n'
            }
            {
              'Drawdown order each year: tax-free pension (within personal allowance) → CGT-exempt GIA harvest → ISA → taxable GIA → taxable pension.\n\n'
            }
            {
              "Comparing the two: pension balances are shown before income tax. Taking the lump sum moves 25% of the pot into your ISA/GIA and leaves the rest fully taxable, while without it 25% of the pot can still come out tax-free. So two pots of the same size aren't worth the same. To compare the choices, use the ≈ after-tax figures on the result cards, or the shortfall and success-rate results (which already include all tax), rather than the pre-tax balances."
            }
          </InfoBox>
          <SecHead>Defined benefit schemes</SecHead>
          <DbPensionsEditor p={p} set={set} dbSummary={dbSummary} />
        </>
      );

    case 'State pension':
      return (
        <>
          <Slider
            label="National Insurance years so far"
            value={p.niContributionYears}
            min={0}
            max={35}
            step={1}
            format={fmtYrs}
            onChange={set('niContributionYears')}
            help={`National Insurance qualifying years already accrued before the projection starts. Each working year above the Lower Earnings Limit (${fmtGBP(NI_THRESHOLDS.employee.lowerEarningsLimit)} in 2026/27) adds one year, up to your state pension age. Full state pension requires 35 qualifying years; at least 10 are needed for any entitlement. To model buying voluntary Class 3 years for the gap between retirement and state pension age, use Top up with Class 3, below (it costs and funds them automatically). For gaps from before now, add those years here — each adds 1/35th of the full pension for life.`}
          />
          <Slider
            label="State pension age"
            value={p.statePensionAge}
            min={60}
            max={70}
            step={1}
            format={fmtAge}
            onChange={set('statePensionAgeOverride')}
            help="Age at which your state pension begins. It starts at the age set by law for your year of birth: 66 if born before 1961, 67 if born 1961 to 1977, and 68 if born from 1978 (68 comes in between 2044 and 2046). Change it to plan for a different age — for example if a future review brings 68 forward. If you retire earlier, state pension income starts later in the drawdown phase."
            annotation={() => {
              const born = CURRENT_YEAR - p.currentAge;
              const legal = legalSpaFor(p.currentAge);
              if (p.statePensionAgeOverride == null)
                return `Set by law for someone born in ${born}`;
              return (
                <>
                  The law says {legal} for someone born in {born}
                  {p.statePensionAgeOverride !== legal && (
                    <>
                      {' · '}
                      <button
                        type="button"
                        onClick={() => set('statePensionAgeOverride')(null)}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          color: 'var(--accent-gold)',
                          cursor: 'pointer',
                          font: 'inherit',
                          textDecoration: 'underline',
                        }}
                      >
                        use {legal}
                      </button>
                    </>
                  )}
                </>
              );
            }}
          />
          <Slider
            label="Defer claiming by"
            value={p.statePensionDeferralYears}
            min={0}
            max={10}
            step={1}
            format={fmtYrs}
            onChange={(v) => set('statePensionDeferralYears')(Math.max(0, Math.round(v)))}
            help="Years to defer claiming your state pension past state pension age. Each deferred year adds about 5.8% of the pension at the time you claim (1% per 9 weeks, new state pension rules). That extra then rises with CPI each year, while the base pension keeps the triple lock. It takes roughly 17 years to earn back each year deferred, and under the new rules a partner can't inherit it — so it mainly suits people still working (especially higher-rate taxpayers) or expecting a long life. Deferring means drawing more from your pots in the gap years."
          />
          <Toggle
            label="Top up with Class 3"
            value={p.topUpStatePension ? 'on' : 'off'}
            optA={{ value: 'off', label: 'Off' }}
            optB={{ value: 'on', label: 'Auto top-up' }}
            onChange={(v) => set('topUpStatePension')(v === 'on')}
            help={`Off: your state pension reflects only the NI years you accrue by retirement. Auto top-up: the app buys voluntary Class 3 contributions to fill the gap toward the full 35 qualifying years — for the years between retirement and state pension age (when the gaps arise), and only if it can reach the 10-year minimum. Each year costs about ${fmtGBP(LIFECYCLE_CONSTANTS.statePension.class3AnnualCost)} (2026/27), funded from your pots like any other spending, so it buys fewer years if you can't afford them, and never fabricates money. It recalculates automatically whenever you change your inputs. Gaps from before retirement aren't modelled here — add those to National Insurance years so far, above. Informational, not advice; check your own forecast at gov.uk/check-state-pension.`}
          />
          {p.topUpStatePension && <TopUpReadout p={p} topUp={topUp} />}
        </>
      );

    case 'Savings':
      return (
        <>
          <SecHead>ISA</SecHead>
          <Slider
            label="ISA balance"
            value={p.isaBalance}
            min={0}
            max={250_000}
            step={1_000}
            format={fmtGBP}
            onChange={set('isaBalance')}
            color="#34d399"
            allowInput
            help="Your current Individual Savings Account (ISA) balance. ISA growth is completely tax-free and withdrawals are not taxed, making it the most efficient savings vehicle after pension."
          />
          <SecHead>GIA</SecHead>
          <Slider
            label="GIA balance"
            value={p.giaBalance}
            min={0}
            max={250_000}
            step={1_000}
            format={fmtGBP}
            onChange={(v) => {
              set('giaBalance')(v);
              if (p.giaCostBasis > v) set('giaCostBasis')(v);
            }}
            color="#e8b84b"
            allowInput
            help="Your current General Investment Account balance. Unlike an ISA, growth here is subject to Capital Gains Tax (CGT) when you sell. Sometimes called a 'trading account' or 'dealing account'."
          />
          <Slider
            label="Amount originally invested"
            value={Math.min(p.giaCostBasis, p.giaBalance)}
            min={0}
            max={Math.max(p.giaBalance, 1)}
            step={100}
            format={fmtGBP}
            onChange={set('giaCostBasis')}
            color="#e8b84b"
            allowInput
            help="The total amount you originally invested in your GIA — your 'book cost'. Used to calculate capital gains. Example: if you invested £10,000 and it grew to £15,000, your cost basis is £10,000 and the gain is £5,000."
          />
          <InfoBox>
            ISA fills first (£20,000/yr limit) — excess goes to GIA. CGT annual exempt amount:
            £3,000, used every year: moving GIA into the ISA and sales use it first, and the rest is
            used at the year end by realising gains and reinvesting, so they're never taxed. Basic
            rate 18%, higher rate 24%.
          </InfoBox>
          <SecHead>Student loan</SecHead>
          <Select
            label="Plan"
            value={p.studentLoanPlan}
            options={PLAN_OPTIONS}
            onChange={set('studentLoanPlan')}
            help="Your student loan repayment plan, determined by when and where you studied. Repayments are income-contingent (a percentage of earnings above a threshold) and the balance is written off after the plan term regardless of how much remains."
          />
          {p.studentLoanPlan && (
            <>
              <Slider
                label="Outstanding balance"
                value={p.studentLoanBalance}
                min={0}
                max={150_000}
                step={1_000}
                format={fmtGBP}
                onChange={set('studentLoanBalance')}
                color="#a78bfa"
                allowInput
                help="Your remaining student loan balance. Interest accrues annually at a rate linked to inflation and (for Plan 1) the BoE base rate. The balance is written off when the plan term expires."
              />
              <Slider
                label="Years repaying so far"
                value={p.studentLoanYears}
                min={0}
                max={30}
                step={1}
                format={fmtYrs}
                onChange={set('studentLoanYears')}
                color="#a78bfa"
                help="How many years you have already been making student loan repayments. Used to calculate how many years remain until write-off. Plan 1: 25 years. Plan 2/4: 30 years. Postgrad: 30 years."
              />
              <InfoBox>
                Repayments are income-contingent. Interest is linked to inflation + BoE rate
                (plan-dependent). Balance is written off after the plan term.
              </InfoBox>
            </>
          )}
        </>
      );

    case 'Spending':
      return (
        <>
          <Toggle
            label="Enter spending as"
            value={p.spendingItemised ? 'items' : 'totals'}
            optA={{ value: 'totals', label: 'Totals' }}
            optB={{ value: 'items', label: 'Items' }}
            onChange={(v) => {
              if (v === 'items' && !p.spendingItemised)
                setMany({
                  spendingItemised: true,
                  spendingItems: p.spendingItems?.length ? p.spendingItems : startingItems(p),
                });
              // Back to totals: keep the list's totals, and the list for later.
              if (v === 'totals' && p.spendingItemised)
                setMany({
                  spendingItemised: false,
                  annualLivingExpenses: p.annualLivingExpenses,
                  targetNetExpenses: p.targetNetExpenses,
                  essentialExpenses: p.essentialExpenses,
                });
            }}
            help={
              'Totals: one figure each for living costs while working, retirement spending and essential spending.\n\n' +
              'Items: list your living costs item by item (bills, food, travel, holidays…). Each item says what it becomes in retirement and whether it is essential, and the totals are worked out from the list. With a partner, each item also says what it is while one of you works.\n\n' +
              'The list starts from your totals, so switching changes nothing until you edit it. Switching back to totals keeps the list’s totals.'
            }
          />
          {p.spendingItemised ? (
            <>
              <SpendingItemsEditor p={p} set={set} couple={couple} />
              <DerivedSavingsReadout derived={derived} />
            </>
          ) : (
            <>
              <Slider
                label="Living costs while working"
                value={p.annualLivingExpenses}
                min={0}
                max={80_000}
                step={500}
                format={fmtGBP}
                onChange={set('annualLivingExpenses')}
                allowInput
                help="Your annual non-debt living costs during the working years, in today's money — food, utilities, transport, insurance, leisure, etc. Do not include mortgage or debt repayments; those are entered separately. This amount is inflated each year to keep real purchasing power constant. Annual savings are derived automatically as: net take-home − debt payments − living expenses. Retirement spending is set below, and with a partner so is the spending while one of you is retired and the other works."
              />
              <DerivedSavingsReadout derived={derived} />
              <Slider
                label="Retirement spending"
                value={p.targetNetExpenses}
                min={5_000}
                max={150_000}
                step={1_000}
                format={fmtGBP}
                onChange={set('targetNetExpenses')}
                allowInput
                help="Your desired annual living costs in retirement, in today's money (food, utilities, leisure, etc.) — exclude mortgage and debt payments, which are modelled separately on top of this figure. The model inflates this each year to maintain the same purchasing power. State pension income offsets it before drawing from your pots."
              />
              <Slider
                label="Essential spending"
                value={Math.min(p.essentialExpenses, p.targetNetExpenses)}
                min={5_000}
                max={p.targetNetExpenses}
                step={500}
                format={fmtGBP}
                annotation={(v) =>
                  `${Math.round((100 * v) / (p.targetNetExpenses || 1))}% of target · today's money`
                }
                onChange={(v) =>
                  set('essentialExpenses')(Math.max(0, Math.min(v, p.targetNetExpenses)))
                }
                allowInput
                help="The non-negotiable part of your target — housing upkeep, food, utilities, insurance. It is the floor that spending guardrails never cut below (below), and the income an annuity secures when sized to 'Essentials'. Monte Carlo reports how securely it is met for life. In today's money; capped at your target."
              />
              {couple && (
                <Toggle
                  label="Spending while one of you works"
                  value={p.spendingWhileOneWorks}
                  optA={{ value: 'working', label: 'Living costs' }}
                  optB={{ value: 'halfway', label: 'Halfway' }}
                  optC={{ value: 'retirement', label: 'Retirement' }}
                  onChange={set('spendingWhileOneWorks')}
                  note={`${fmtGBP(spendingWhileOneWorksAmount(p))} a year in today's money, from the first of you retiring to the second`}
                  help={
                    'What the household spends once one of you has retired and the other still works. Before then it spends your living costs while working; once you have both retired, your retirement spending (both above).\n\n' +
                    "Living costs: nothing changes until you've both retired. Halfway (the default): half the change happens when each of you retires. Retirement: spending drops to the retirement target as soon as the first of you retires.\n\n" +
                    'This matters most when you retire years apart. If the household keeps spending its working-life budget, the extra years of pay go on that spending, so working longer may barely improve the plan.'
                  }
                />
              )}
            </>
          )}
          <SecHead>Spending guardrails</SecHead>
          <Toggle
            label="Flex spending in retirement (Monte Carlo)"
            value={p.spendingGuardrails ? 'yes' : 'no'}
            optA={{ value: 'yes', label: 'On' }}
            optB={{ value: 'no', label: 'Off' }}
            onChange={(v) => set('spendingGuardrails')(v === 'yes')}
            help="Models a retiree who adjusts spending to conditions: trim when the pot has fallen behind what it can sustainably support, restore (and optionally raise) when ahead — bounded by a hard floor and a ceiling. Only affects the Monte Carlo fan and solvency; the central projection always spends the target."
          />
          {p.spendingGuardrails && (
            <>
              {/* Floor = the shared essential spending (above) */}
              <div style={{ marginBottom: 20 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 4,
                  }}
                >
                  <span
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      color: 'var(--text-secondary)',
                      fontSize: 11,
                      letterSpacing: '0.07em',
                      textTransform: 'uppercase',
                      fontWeight: 500,
                    }}
                  >
                    Spending floor
                    <HelpTip
                      title="Spending floor"
                      text="The level guardrails will never cut below: your essential spending, set above (shared with the annuity's 'cover essential spending' option). Below it a bad trial counts as a genuine shortfall; above it, a squeeze is modelled as reduced spending rather than ruin."
                    />
                  </span>
                  <span
                    style={{
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 12,
                      fontWeight: 500,
                    }}
                  >
                    {fmtGBP(Math.min(p.essentialExpenses, p.targetNetExpenses))}
                  </span>
                </div>
                <div
                  style={{
                    color: 'var(--text-muted)',
                    fontSize: 11,
                    fontFamily: 'var(--font-body)',
                  }}
                >
                  Your essential expenses ·{' '}
                  {Math.round(
                    (100 * Math.min(p.essentialExpenses, p.targetNetExpenses)) /
                      (p.targetNetExpenses || 1)
                  )}
                  % of target · set above
                </div>
              </div>
              <Slider
                label="Spending ceiling"
                value={p.spendingCeilingPct}
                min={100}
                max={150}
                step={5}
                format={(v) => `${v}%`}
                annotation={(v) =>
                  v > 100
                    ? `${fmtGBP((v / 100) * p.targetNetExpenses)} — prosperity rule on`
                    : 'Recovery only — raises never exceed your target'
                }
                onChange={set('spendingCeilingPct')}
                allowInput
                help="The most guardrails will let spending rise to in good times, as a percentage of your target. At 100% (recovery only), raises can restore earlier cuts but never exceed your target — surpluses accrue as a bigger cushion. Above 100% turns on the prosperity rule: strong markets let you spend more, up to this cap (mildly worsens solvency, since spending a surplus re-exposes it). Type a value directly to go beyond the slider range."
              />
              {/* Sensitivity preset (band + step) */}
              <div style={{ marginBottom: 20 }}>
                <div style={{ marginBottom: 6, display: 'flex', alignItems: 'center' }}>
                  <span
                    style={{
                      color: 'var(--text-secondary)',
                      fontSize: 11,
                      letterSpacing: '0.07em',
                      textTransform: 'uppercase',
                      fontWeight: 500,
                    }}
                  >
                    Sensitivity
                  </span>
                  <HelpTip
                    title="Sensitivity"
                    text="How reactive the guardrails are. Gentle: a wide tolerance band and small 5% steps — spending moves rarely and slowly. Responsive: a narrow band and larger steps — spending tracks the sustainable level more tightly. Standard sits between."
                  />
                </div>
                <div
                  style={{
                    display: 'flex',
                    borderRadius: 6,
                    overflow: 'hidden',
                    border: '1px solid var(--border-bright)',
                  }}
                >
                  {[
                    { value: 'gentle', label: 'Gentle' },
                    { value: 'standard', label: 'Standard' },
                    { value: 'responsive', label: 'Responsive' },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      onClick={() => set('guardrailSensitivity')(opt.value)}
                      style={{
                        flex: 1,
                        padding: '7px 10px',
                        background:
                          p.guardrailSensitivity === opt.value
                            ? 'var(--accent-gold)'
                            : 'var(--bg-input)',
                        color:
                          p.guardrailSensitivity === opt.value
                            ? 'var(--accent-gold-text)'
                            : 'var(--text-secondary)',
                        border: 'none',
                        cursor: 'pointer',
                        fontFamily: 'var(--font-body)',
                        fontSize: 12,
                        fontWeight: p.guardrailSensitivity === opt.value ? 600 : 400,
                        transition: 'all 0.15s',
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          <InfoBox collapsible>
            {
              'Each year of each Monte Carlo trial, the model checks what constant spending your current pot could sustain for the rest of the plan under central assumptions — accounting for the state pension and pension-access age, and never peeking at the trial’s own future returns.\n\n'
            }
            {
              'If your spending has drifted above that sustainable level it is trimmed a step; if it is comfortably below, it is restored (up to the ceiling). Cuts stop at your essential-expenses floor. This converts many would-be shortfalls into survivable spending squeezes, so lifetime solvency rises — at the cost of a lower realised standard of living in the bad trials, which the spending fan and summary make explicit.'
            }
          </InfoBox>
        </>
      );

    case 'Home & debts': {
      const effectiveMortgageRate =
        p.mortgageRateType === 'boe' ? p.boePct + p.mortgageSpreadPct : p.mortgageRatePct;
      const effectiveUnsecuredRate =
        p.unsecuredRateType === 'boe' ? p.boePct + p.unsecuredSpreadPct : p.unsecuredRatePct;
      return (
        <>
          <SecHead>Mortgage</SecHead>
          <Slider
            label="Outstanding balance"
            value={p.mortgageBalance}
            min={0}
            max={1_000_000}
            step={5_000}
            format={fmtGBP}
            onChange={set('mortgageBalance')}
            color="#f43f5e"
            allowInput
            help="Your remaining mortgage balance. Set to £0 to exclude the mortgage from the projection. Interest and capital repayment are modelled monthly using the interest rate below. Note: only the mortgage (the debt) is modelled — your home's value is deliberately not tracked as an asset. The mortgage is a fixed cash-flow commitment regardless of house prices, while home equity is illiquid and not treated as a drawable pot. To model downsizing, add the expected net proceeds to your ISA/GIA balances in a separate scenario."
          />
          <Slider
            label="Remaining term"
            value={p.mortgageTermYears}
            min={1}
            max={40}
            step={1}
            format={fmtYrs}
            onChange={set('mortgageTermYears')}
            color="#f43f5e"
            help="Years remaining on your mortgage. The monthly payment is calculated from this term and the interest rate below. Overpayments reduce the balance faster but don't change the required payment."
          />
          <Slider
            label="Start age"
            value={Math.max(p.mortgageStartAge ?? p.currentAge, p.currentAge)}
            min={p.currentAge}
            max={p.maxAge}
            step={1}
            format={fmtAge}
            onChange={set('mortgageStartAge')}
            color="#f43f5e"
            help="Age the mortgage begins. Leave at your current age for an existing mortgage. Set a future age to model a planned property purchase: no payments or balance exist before then, and the balance above (today's money) is inflated to the purchase year, since house prices and loan sizes move with the economy. Pair it with a one-off expense in Household › Events for the deposit."
          />
          <Toggle
            label="Type"
            value={p.mortgageType}
            optA={{ value: 'repayment', label: 'Repayment' }}
            optB={{ value: 'interest-only', label: 'Interest only' }}
            onChange={set('mortgageType')}
            help="Repayment: capital reduces each month until the mortgage is fully paid off at the end of the term. Interest-only: you pay only interest each month and the full balance remains at term end."
          />
          <Slider
            label="Monthly overpayment"
            value={p.mortgageOverpayment}
            min={0}
            max={2_000}
            step={25}
            format={fmtGBP}
            onChange={set('mortgageOverpayment')}
            color="#f43f5e"
            allowInput
            help="Extra amount paid toward your mortgage each month, on top of the required payment. Overpayments reduce the outstanding balance faster, saving interest over the life of the mortgage."
          />
          <Toggle
            label="Rate type"
            value={p.mortgageRateType}
            optA={{ value: 'fixed', label: 'Fixed' }}
            optB={{ value: 'boe', label: 'Tracks base rate' }}
            onChange={set('mortgageRateType')}
            help="Fixed: a constant rate (e.g. a fixed-term deal). BoE + spread: a tracker mortgage whose rate moves with the Bank of England base rate plus a fixed margin (e.g. BoE + 1.5%)."
          />
          {p.mortgageRateType === 'fixed' ? (
            <Slider
              label="Interest rate"
              value={p.mortgageRatePct}
              min={0}
              max={15}
              step={0.1}
              format={fmtPct}
              onChange={set('mortgageRatePct')}
              color="#f43f5e"
              allowInput
              help="Fixed annual interest rate on your mortgage."
            />
          ) : (
            <>
              <BaseRateNote rate={p.boePct} goTo={goTo} />
              <Slider
                label="Spread above base rate"
                value={p.mortgageSpreadPct}
                min={0}
                max={10}
                step={0.1}
                format={fmtPct}
                onChange={set('mortgageSpreadPct')}
                color="#f43f5e"
                allowInput
                help={`Fixed margin added to the BoE base rate to give your tracker mortgage rate. Effective rate: ${fmtPct(p.boePct)} + ${fmtPct(p.mortgageSpreadPct)} = ${fmtPct(effectiveMortgageRate)}.`}
              />
            </>
          )}
          {p.mortgageBalance === 0 && (
            <InfoBox>Set a balance above £0 to include a mortgage in the projection.</InfoBox>
          )}
          <SecHead>Other debts</SecHead>
          <Slider
            label="Outstanding balance"
            value={p.unsecuredBalance}
            min={0}
            max={100_000}
            step={500}
            format={fmtGBP}
            onChange={set('unsecuredBalance')}
            color="#fb923c"
            allowInput
            help="Total balance of unsecured debts such as credit cards, personal loans, or overdrafts. Interest accrues monthly at the rate set below."
          />
          <Slider
            label="Monthly payment"
            value={p.unsecuredMonthly}
            min={0}
            max={3_000}
            step={25}
            format={fmtGBP}
            onChange={set('unsecuredMonthly')}
            color="#fb923c"
            allowInput
            help="Your monthly payment toward unsecured debts. Must exceed the monthly interest charge for the balance to reduce over time. When the debt is repaid, payments stop automatically."
          />
          <Toggle
            label="Rate type"
            value={p.unsecuredRateType}
            optA={{ value: 'fixed', label: 'Fixed' }}
            optB={{ value: 'boe', label: 'Tracks base rate' }}
            onChange={set('unsecuredRateType')}
            help="Fixed: a constant rate (e.g. a personal loan). BoE + spread: a variable-rate product that tracks the Bank of England base rate (e.g. a tracker credit card or overdraft)."
          />
          {p.unsecuredRateType === 'fixed' ? (
            <Slider
              label="Interest rate"
              value={p.unsecuredRatePct}
              min={0}
              max={40}
              step={0.1}
              format={fmtPct}
              onChange={set('unsecuredRatePct')}
              color="#fb923c"
              allowInput
              help="Fixed annual interest rate on your unsecured debts (credit cards, personal loans, overdrafts)."
            />
          ) : (
            <>
              <BaseRateNote rate={p.boePct} goTo={goTo} />
              <Slider
                label="Spread above base rate"
                value={p.unsecuredSpreadPct}
                min={0}
                max={35}
                step={0.1}
                format={fmtPct}
                onChange={set('unsecuredSpreadPct')}
                color="#fb923c"
                allowInput
                help={`Fixed margin added to the BoE base rate for your unsecured debts. Effective rate: ${fmtPct(p.boePct)} + ${fmtPct(p.unsecuredSpreadPct)} = ${fmtPct(effectiveUnsecuredRate)}.`}
              />
            </>
          )}
        </>
      );
    }

    case 'Events':
      return <EventsEditor p={p} set={set} />;

    case 'Retirement':
      return (
        <>
          <Slider
            label="Plan until age"
            value={p.maxAge}
            min={Math.max(p.retirementAge + 1, 70)}
            max={100}
            step={1}
            format={fmtAge}
            onChange={(v) => set('maxAge')(Math.max(v, p.retirementAge + 1))}
            allowInput
            help="The age to which the retirement drawdown is projected. Use this as your planning horizon. UK average life expectancy is ~82, but financial planning often uses 90–100 to guard against longevity risk."
          />
          <SecHead>Lifetime annuity</SecHead>
          <Toggle
            label="Buy a lifetime annuity"
            value={p.annuityEnabled ? 'yes' : 'no'}
            optA={{ value: 'yes', label: 'Yes' }}
            optB={{ value: 'no', label: 'No' }}
            onChange={(v) => set('annuityEnabled')(v === 'yes')}
            help="Convert part of your pension into an income guaranteed for life, bought once at the age you choose. A plan decision, so it applies to the central projection as well as Monte Carlo."
          />
          {couple && p.annuityEnabled && (
            <Toggle
              label="Bought from"
              value={p.annuityOwner}
              optA={{ value: 'self', label: 'Your pension' }}
              optB={{ value: 'partner', label: "Partner's" }}
              onChange={set('annuityOwner')}
              help="Whose pension pot buys the annuity. It's a single-life annuity, so it stops when that person dies. Sizing to cover essential spending counts both your guaranteed incomes."
            />
          )}
          {p.annuityEnabled && <AnnuityControls p={p} set={set} annuity={annuity} />}
          <SecHead>Flexible retirement</SecHead>
          <Toggle
            label="Work longer if off track (Monte Carlo)"
            value={p.flexibleRetirement ? 'yes' : 'no'}
            optA={{ value: 'yes', label: 'On' }}
            optB={{ value: 'no', label: 'Off' }}
            onChange={(v) => set('flexibleRetirement')(v === 'yes')}
            help="Models a realistic behavioural response: in trials where the plan is clearly off track at your target age (e.g. a downturn just wiped out part of your ISA), keep working a few more years to let things recover rather than retiring into the shortfall. Only affects the Monte Carlo fan and solvency figures — the central projection still retires at your target."
          />
          {p.flexibleRetirement && (
            <Slider
              label="For up to"
              value={p.maxRetirementDelayYears}
              min={1}
              max={10}
              step={1}
              format={(v) => `${v} yr${v === 1 ? '' : 's'}`}
              onChange={set('maxRetirementDelayYears')}
              allowInput
              help="The most any trial will delay retirement past your target age. Each trial stops as soon as the plan looks fundable under central assumptions, so most delay less than this — the cap only bites in the worst trials."
            />
          )}
          <InfoBox collapsible>
            {
              'Each Monte Carlo trial checks, at your target retirement age, whether it can fund your target spending for the rest of the plan using central (expected) return assumptions — no peeking at the trial’s own future market path.\n\n'
            }
            {
              'If not, it works one more year and re-checks, up to the cap. Trials that are on track retire exactly on time; only the ones knocked off course by a bad run postpone. This lifts the lower fan bands and lifetime-solvency figure, reflecting that a real person would rarely retire straight into an obvious shortfall.\n\n'
            }
            {
              'The de-risking glide path stays anchored to your original target age (it can’t depend on a retirement date that itself depends on returns), and the delay never looks into the future — it reacts only to what has already happened by that age.'
            }
          </InfoBox>
        </>
      );

    case 'Couple':
      return (
        <>
          <InfoBox>
            You and your partner each have your own pay, tax, pensions and savings — switch between
            You and Partner above to edit them. Spending, the mortgage, debts, life events and the
            assumptions are shared, and the plan runs until the younger of you reaches the Model to
            Age.
          </InfoBox>
          <Toggle
            label="Partnership"
            value={p.partnership}
            optA={{ value: 'married', label: 'Married / civil' }}
            optB={{ value: 'cohabiting', label: 'Living together' }}
            onChange={set('partnership')}
            help={
              'Married couples and civil partners pay no inheritance tax on what passes between them, an ISA stays an ISA for the survivor (an extra ISA allowance), and Marriage Allowance can move £1,260 of personal allowance to a basic-rate partner. They can also move investments between them with no capital gains tax, so the planner uses both your ISA allowances and both CGT allowances on investments held by either of you, wherever that costs no tax.\n\n' +
              "Couples living together pay inheritance tax at 40% on what passes to the partner above the deceased's £325,000 nil-rate band — counting savings and, from April 2027, pensions (the home is left out here). An inherited ISA arrives as cash. Pensions pass to the nominated beneficiary either way. Moving investments to a partner you live with counts as selling them, so each of you keeps your own."
            }
          />
          {p.partnership === 'cohabiting' && (
            <>
              <Toggle
                label="Wills leave savings to each other"
                value={p.willsToEachOther ? 'yes' : 'no'}
                optA={{ value: 'yes', label: 'Yes' }}
                optB={{ value: 'no', label: 'No' }}
                onChange={(v) => set('willsToEachOther')(v === 'yes')}
                help="Without a will, a partner you aren't married to inherits nothing automatically under the intestacy rules: savings go to the deceased's relatives. The survivor still gets any pension where they're the nominated beneficiary (assumed here), and anything jointly owned."
              />
              {!p.willsToEachOther && (
                <InfoBox>
                  Without wills, the survivor would keep only the pensions. Worth putting wills in
                  place.
                </InfoBox>
              )}
            </>
          )}
          <Slider
            label="Spending on your own"
            value={p.survivorSpendingPct}
            min={50}
            max={100}
            step={1}
            format={(v) => `${v}%`}
            onChange={set('survivorSpendingPct')}
            allowInput
            help="What one of you would spend living alone, as a share of what you spend together — applied to living costs and the retirement target. Used for the survivor's plan after a death, and for the Just me view. Living alone costs more than half: energy, council tax, broadband, a car and upkeep cost much the same for one as for two. The default 72% comes from the Retirement Living Standards 2026 (Pensions UK): a one-person household's budget is 72% of a two-person one at the Moderate (£32,700 vs £45,400) and Comfortable (£45,400 vs £62,700) standards, and 62% at Minimum (£13,900 vs £22,500). The standards assume the home is owned outright."
          />
          <Slider
            label="Your share of joint debts and events"
            value={p.yourSharePct}
            min={0}
            max={100}
            step={1}
            format={(v) => `${v}%`}
            onChange={set('yourSharePct')}
            allowInput
            help="For the Just me view (in the header): the share of the mortgage, other debts, windfalls and one-off expenses that would be yours if you were on your own. 50% for an equal split; set your actual share if it's different."
          />
          <InfoBox>
            Switch the header to Just me to see where you&apos;d stand on your own — your own pay,
            pensions and savings, your share of the debts and events, and living costs at the
            one-person rate. Your inputs stay as they are. To see what happens if one of you dies,
            use What if one of us dies? under the chart; the Monte Carlo chart draws death ages for
            each of you from the ONS life tables.
          </InfoBox>
        </>
      );

    case 'Protection':
      return <LifePoliciesEditor p={p} set={set} />;

    case 'Economy':
      return (
        <>
          <Slider
            label="Inflation"
            value={p.inflationPct}
            min={-5}
            max={10}
            step={0.1}
            format={fmtPct}
            onChange={set('inflationPct')}
            allowInput
            help="Expected annual price inflation (CPI or RPI). Affects retirement expenses (which grow with inflation), student loan interest, and the real value of your annual savings. Can be negative for deflation scenarios."
          />
          <Slider
            label="Wage growth"
            value={p.wageGrowthPct}
            min={-5}
            max={10}
            step={0.1}
            format={fmtPct}
            onChange={set('wageGrowthPct')}
            allowInput
            help="Expected annual growth rate of your gross salary. Affects pension contributions, which are a percentage of salary. Can be negative to model pay cuts or career breaks."
          />
          <Slider
            label="Bank of England base rate"
            value={p.boePct}
            min={-5}
            max={10}
            step={0.1}
            format={fmtPct}
            onChange={set('boePct')}
            allowInput
            help="Bank of England base rate. Used for Plan 1 student loan interest (capped at RPI or BoE+1%), and as the base for any BoE-tracker mortgage or other debt rates set in Household › Home & debts. Student loan interest is always floored at 0%."
          />
          <Slider
            label="Tax thresholds lag inflation by"
            value={p.fiscalDragPct}
            min={-5}
            max={5}
            step={0.1}
            format={fmtPct}
            onChange={set('fiscalDragPct')}
            allowInput
            help={`How far income tax and NI thresholds drift from inflation each year once the current freeze ends. The thresholds are frozen until April 2031 (Autumn Budgets 2025 and 2026), so this applies from 2031/32. Band growth = inflation rate − fiscal drag.\n\n0%: bands rise with inflation — no change in real tax burden.\nPositive (e.g. +2%): bands grow slower than inflation — bracket creep pushes more income into higher bands over time. Setting this equal to the inflation rate models fully frozen bands.\nNegative (e.g. −1%): bands grow faster than inflation — real tax burden falls, as happened when the UK personal allowance was raised sharply in the 2010s.`}
          />
          <InfoBox>
            Debt rates are set per debt in Household › Home & debts. BoE rate also applies to Plan
            1/4 student loan interest. All figures are nominal (not inflation-adjusted).
          </InfoBox>
        </>
      );

    case 'Investments': {
      const preEq = p.preRetirementEquityPct / 100;
      const postEq = p.postRetirementEquityPct / 100;
      const eq = p.equityReturnPct / 100;
      const bd = p.bondReturnPct / 100;
      const blendedRateText = `Effective blended rate: ${((preEq * eq + (1 - preEq) * bd) * 100).toFixed(2)}% pre-retirement → ${((postEq * eq + (1 - postEq) * bd) * 100).toFixed(2)}% post-retirement`;
      return (
        <>
          <Slider
            label="Equity return"
            value={p.equityReturnPct}
            min={0}
            max={15}
            step={0.1}
            format={fmtPct}
            onChange={set('equityReturnPct')}
            allowInput
            help="Expected long-run annualised return on the equity portion of your portfolio (e.g. a global index fund), expressed as a geometric mean (CAGR) across a full economic cycle — the same figure you would find in historical data covering booms and recessions. Long-run UK/global equity average is roughly 7–8% nominal. Combined with your equity allocation below to give an effective blended rate used in both the deterministic and Monte Carlo projections."
          />
          <Slider
            label="Bond / cash return"
            value={p.bondReturnPct}
            min={0}
            max={10}
            step={0.1}
            format={fmtPct}
            onChange={set('bondReturnPct')}
            allowInput
            help="Expected long-run annualised return on the bond or cash portion of your portfolio (e.g. gilts, money-market funds), expressed as a geometric mean (CAGR) across a full economic cycle. UK gilt yields have historically been 2–4% nominal. Combined with your equity allocation below to give an effective blended rate used in both the deterministic and Monte Carlo projections."
          />
          <Slider
            label="Equities before retirement"
            value={p.preRetirementEquityPct}
            min={0}
            max={100}
            step={1}
            format={(v) => `${v}%`}
            onChange={set('preRetirementEquityPct')}
            allowInput
            help="Percentage of your portfolio in equities during the accumulation phase (before the glide path begins). The remainder is in bonds/cash. A typical growth portfolio holds 70–100% equities."
          />
          <Slider
            label="Equities after retirement"
            value={p.postRetirementEquityPct}
            min={0}
            max={100}
            step={1}
            format={(v) => `${v}%`}
            onChange={set('postRetirementEquityPct')}
            allowInput
            help="Percentage of your portfolio in equities once the glide path is fully complete. The remainder is in bonds/cash. A typical cautious retirement portfolio holds 30–50% equities to reduce sequence-of-returns risk."
          />
          <InfoBox>{blendedRateText}</InfoBox>
          <Slider
            label="Glide path starts (years before retirement)"
            value={p.glideStartYears}
            min={0}
            max={30}
            step={1}
            format={(v) => `${v} yr${v !== 1 ? 's' : ''}`}
            onChange={set('glideStartYears')}
            allowInput
            help="How many years before your retirement date to begin shifting from the pre-retirement to the post-retirement allocation. E.g. 10 means de-risking starts at retirementAge − 10. Set to 0 to start the transition only at retirement. If this puts the start before your current age, the glide path is already in progress and rates are interpolated accordingly."
          />
          <Slider
            label="Glide path ends (years after retirement)"
            value={p.glideEndYears}
            min={0}
            max={15}
            step={1}
            format={(v) => `${v} yr${v !== 1 ? 's' : ''}`}
            onChange={set('glideEndYears')}
            allowInput
            help="How many years after your retirement date the glide path finishes, reaching the full post-retirement allocation. E.g. 5 means fully de-risked by retirementAge + 5. Set to 0 for an instant switch at retirement."
          />
        </>
      );
    }

    case 'Monte Carlo':
      return (
        <>
          <InfoBox>
            These settings control the Monte Carlo simulation. Switch to the Monte Carlo tab in the
            chart to run it.
          </InfoBox>
          <Slider
            label="Trials"
            value={p.mcTrials}
            min={50}
            max={1000}
            step={50}
            format={(v) => `${v}`}
            onChange={set('mcTrials')}
            allowInput
            help="Number of independent lifecycle projections to run. More trials give smoother percentile bands but take longer to compute. 200–500 is a good balance for interactive use."
          />
          <Slider
            label="Volatility"
            value={p.mcVolatility}
            min={0.1}
            max={3}
            step={0.1}
            format={(v) => `${v.toFixed(1)}×`}
            onChange={set('mcVolatility')}
            allowInput
            help={
              'Scales the standard deviation of the random rate shocks. At 1× (default): investment returns ±8 pp per year (1 sd), macro rates ±0.8 pp.\n\n' +
              'Each year draws fresh rates — this models both sequence-of-returns risk and year-to-year market volatility.\n\n' +
              'At 1×: p90 trial ≈ base + 8 pp in a given year, p10 ≈ base − 8 pp. Increase for a wider fan, decrease for a narrower one.'
            }
          />
          <Slider
            label="A bear market every"
            value={p.mcBearFreq}
            min={4}
            max={30}
            step={1}
            format={(v) => `${v} yrs`}
            onChange={set('mcBearFreq')}
            allowInput
            help={
              'Average number of years between bear markets (market downturns lasting 1–3 years).\n\n' +
              'At 12 years (default): roughly matches post-war UK/US history. At 4–6 years: more crisis-prone, similar to the 1970s or emerging markets. At 20–30 years: unusually calm conditions.\n\n' +
              'Changing this setting does not alter the long-run expected return — the simulation compensates so the median trial still tracks your chosen return rates. What it does affect is the shape of the fan: more frequent bear markets means more sequence-of-returns risk and a wider spread between p10 and p90.'
            }
          />
          <Slider
            label="Bear market severity"
            value={p.mcBearSeverity}
            min={0.02}
            max={0.4}
            step={0.01}
            format={(v) => `−${(v * 100).toFixed(0)} pp`}
            // Stored as a fraction but shown in percentage points, so manual
            // entry ("20") is read back as 0.20 rather than 20.
            parse={(s) => Math.abs(parseFloat(s.replace(/[^0-9.-]/g, ''))) / 100}
            onChange={set('mcBearSeverity')}
            allowInput
            help={
              'How much a bear market cuts annual investment returns during the downturn.\n\n' +
              'At −15 pp (default): a moderate recession where returns drop roughly 15 pp below the long-run average for 1–2 years. At −30 pp: severe crash conditions (2008-style). At −5 pp: a mild correction only.\n\n' +
              'Like frequency, changing severity does not shift the long-run expected return — the simulation compensates so the median remains anchored to your return rate sliders. Higher severity widens the fan and increases the chance of a bad sequence of returns early in retirement.'
            }
          />
          {/* Crisis persistence toggle */}
          <div style={{ marginBottom: 10 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 6,
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontFamily: 'var(--font-body)',
                  color: 'var(--text-secondary)',
                }}
              >
                Crisis persistence
              </span>
              <div
                style={{
                  display: 'flex',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 5,
                  overflow: 'hidden',
                }}
              >
                {[
                  { label: 'Short', value: 0.3 },
                  { label: 'Medium', value: 0.6 },
                  { label: 'Long', value: 0.8 },
                ].map(({ label, value }) => (
                  <button
                    key={value}
                    onClick={() => set('mcCrisisPersistence')(value)}
                    style={{
                      padding: '3px 9px',
                      background:
                        p.mcCrisisPersistence === value ? 'var(--accent-gold)' : 'transparent',
                      border: 'none',
                      color:
                        p.mcCrisisPersistence === value
                          ? 'var(--accent-gold-text)'
                          : 'var(--text-secondary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10,
                      fontWeight: 600,
                      letterSpacing: '0.05em',
                      cursor: 'pointer',
                      transition: 'all 0.15s',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <p
              style={{
                fontSize: 11,
                color: 'var(--text-muted)',
                fontFamily: 'var(--font-body)',
                lineHeight: 1.5,
              }}
            >
              How long elevated volatility lingers after a bear market ends. Short: volatility
              normalises within 1–2 years. Long: unsettled conditions persist for 5+ years, as in
              the aftermath of 2008.
            </p>
          </div>
        </>
      );

    default:
      return null;
  }
}

// ── Year Detail Panel ─────────────────────────────────────────────────────────

function DetailLine({ label, value, color, indent = 0, bold = false, dim = false }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 8,
        paddingLeft: indent * 10,
        marginBottom: 3,
        opacity: dim ? 0.5 : 1,
      }}
    >
      <span
        style={{
          color: dim ? 'var(--text-muted)' : 'var(--text-secondary)',
          fontSize: 11,
          fontFamily: 'var(--font-body)',
          fontWeight: bold ? 600 : 400,
        }}
      >
        {label}
      </span>
      <span
        style={{
          color: color ?? (bold ? 'var(--text-primary)' : 'var(--text-secondary)'),
          fontFamily: 'var(--font-mono)',
          fontSize: 11,
          fontWeight: bold ? 600 : 400,
          whiteSpace: 'nowrap',
        }}
      >
        {value}
      </span>
    </div>
  );
}

function DetailSection({ title, accent, children }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
        <div style={{ width: 2, height: 10, background: accent, borderRadius: 1, flexShrink: 0 }} />
        <span
          style={{
            fontSize: 9,
            letterSpacing: '0.15em',
            textTransform: 'uppercase',
            color: 'var(--text-muted)',
            fontWeight: 600,
          }}
        >
          {title}
        </span>
      </div>
      {children}
    </div>
  );
}

function Divider() {
  return <div style={{ borderTop: '1px solid var(--border)', margin: '5px 0 6px' }} />;
}

// Year detail: one person's panel, a couple's (both alive), or a survivor's
// year after a death (one person's panel with a note).
// The year under the mouse on the chart. Held in a small store rather than in
// App's state, so moving the mouse over the chart re-renders only the year
// detail, not the whole page.
function createHoverStore() {
  let row = null;
  const listeners = new Set();
  return {
    get: () => row,
    set: (next) => {
      if (next === row) return;
      row = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function HoveredYearDetail({ store }) {
  const row = useSyncExternalStore(store.subscribe, store.get);
  return <YearDetailPanel row={row} />;
}

function YearDetailPanel({ row, mobile = false }) {
  if (row?.people && row.people.every((q) => q.status !== 'died'))
    return <CoupleYearDetail row={row} mobile={mobile} />;
  const died = row?.people?.find((q) => q.status === 'died');
  if (!died) return <SingleYearDetail row={row} mobile={mobile} />;
  const who = died.id === 'self' ? 'You' : 'Your partner';
  return (
    <>
      <div
        style={{
          borderTop: '1px solid var(--border)',
          padding: mobile ? '10px 14px 0' : '10px 20px 0',
          color: 'var(--text-muted)',
          fontSize: 11,
          fontFamily: 'var(--font-body)',
        }}
      >
        {who} died in this plan — the survivor's year
        {row.partnerAge != null && died.id === 'self' ? ` (partner aged ${row.partnerAge})` : ''}.
      </div>
      <SingleYearDetail row={row} mobile={mobile} />
    </>
  );
}

// A couple's year: each partner's income and tax side by side, then the
// household's spending, savings or drawdown, and pots.
function CoupleYearDetail({ row, mobile }) {
  const person = (q, title, accent) => {
    const working = q.status === 'working';
    const drawn = q.pensionDrawdown + q.isaWithdrawal + q.giaWithdrawal;
    return (
      <DetailSection
        title={`${title} · ${q.age} · ${working ? 'working' : 'retired'}`}
        accent={accent}
      >
        {working && <DetailLine label="Gross salary" value={fmtGBP(q.grossIncome)} />}
        {working && q.employeeContribution > 0 && (
          <DetailLine
            label="− Pension sacrifice"
            value={fmtGBP(q.employeeContribution)}
            color="#4f8ef7"
            indent={1}
          />
        )}
        {q.statePensionGross > 0 && (
          <DetailLine label="State pension" value={fmtGBP(q.statePensionGross)} color="#a78bfa" />
        )}
        {(q.dbPension?.gross ?? 0) > 0 && (
          <DetailLine label="DB pension" value={fmtGBP(q.dbPension.gross)} color="#2dd4bf" />
        )}
        {q.annuityGross > 0 && (
          <DetailLine label="Annuity" value={fmtGBP(q.annuityGross)} color="#e879f9" />
        )}
        {q.pensionDrawdown > 0 && (
          <DetailLine label="Pension drawn" value={fmtGBP(q.pensionDrawdown)} color="#4f8ef7" />
        )}
        {(q.pensionSavedWithinAllowance ?? 0) > 0 && (
          <DetailLine
            label="of which saved, tax-free"
            value={fmtGBP(q.pensionSavedWithinAllowance)}
            color="#34d399"
            indent={1}
            dim
          />
        )}
        {q.incomeTax > 0 && (
          <DetailLine label="− Income tax" value={fmtGBP(q.incomeTax)} color="#f43f5e" indent={1} />
        )}
        {q.employeeNI > 0 && (
          <DetailLine
            label="− Employee NI"
            value={fmtGBP(q.employeeNI)}
            color="#fb923c"
            indent={1}
          />
        )}
        {(q.salarySacrificeExtraNI ?? 0) > 0 && (
          <DetailLine
            label="of which on sacrifice over £2,000"
            value={fmtGBP(q.salarySacrificeExtraNI)}
            color="#fb923c"
            indent={2}
            dim
          />
        )}
        {q.studentLoanRepayment > 0 && (
          <DetailLine
            label="− Student loan"
            value={fmtGBP(q.studentLoanRepayment)}
            color="#a78bfa"
            indent={1}
          />
        )}
        <DetailLine
          label={working ? 'Take-home' : 'Guaranteed income (net)'}
          value={fmtGBP(q.netIncome ?? 0)}
          bold
        />
        {drawn > 0 && (
          <DetailLine
            label="From ISA / GIA"
            value={fmtGBP(q.isaWithdrawal + q.giaWithdrawal)}
            color="#34d399"
            dim
          />
        )}
        {(q.reliefAtSourceGross ?? 0) > 0 && (
          <DetailLine
            label="→ Pension (+ tax relief)"
            value={`${fmtGBP(q.reliefAtSourceNet)} + ${fmtGBP(q.reliefAtSourceGross - q.reliefAtSourceNet)}`}
            color="#4f8ef7"
          />
        )}
        {q.isaContribution + q.giaContribution > 0 && (
          <DetailLine
            label="→ Saved (ISA / GIA)"
            value={`${fmtGBP(q.isaContribution)} / ${fmtGBP(q.giaContribution)}`}
            color="#34d399"
          />
        )}
        <DetailLine label="Pension" value={fmtGBP(q.pension.closingBalance)} color="#4f8ef7" />
        <DetailLine label="ISA" value={fmtGBP(q.isa.closingBalance)} color="#34d399" />
        <DetailLine label="GIA" value={fmtGBP(q.gia.closingBalance)} color="#e8b84b" />
        {(q.gia.gainsRealisedTaxFree ?? 0) > 0 && (
          <DetailLine
            label="gains realised tax-free"
            value={fmtGBP(q.gia.gainsRealisedTaxFree)}
            color="#34d399"
            indent={1}
            dim
          />
        )}
      </DetailSection>
    );
  };
  const [you, partner] = row.people;
  const spending = row.targetNetExpenses ?? row.livingExpenses ?? 0;
  return (
    <div
      style={{
        borderTop: '1px solid var(--border)',
        padding: mobile ? '14px' : '14px 20px',
        display: 'grid',
        gridTemplateColumns: mobile ? '1fr' : 'repeat(3, 1fr)',
        gap: mobile ? '16px 0' : '0 24px',
      }}
    >
      {person(you, 'You', '#4f8ef7')}
      {person(partner, 'Partner', '#e8b84b')}
      <DetailSection title="Household" accent="#34d399">
        <DetailLine
          label={row.targetNetExpenses != null ? 'Retirement spending' : 'Living expenses'}
          value={fmtGBP(spending)}
        />
        {row.mortgagePayment > 0 && (
          <DetailLine label="+ Mortgage" value={fmtGBP(row.mortgagePayment)} color="#f43f5e" />
        )}
        {row.unsecuredDebtPayments > 0 && (
          <DetailLine
            label="+ Unsecured debts"
            value={fmtGBP(row.unsecuredDebtPayments)}
            color="#fb923c"
          />
        )}
        {row.lifeCoverPremiums > 0 && (
          <DetailLine
            label="+ Life cover premiums"
            value={fmtGBP(row.lifeCoverPremiums)}
            color="#f472b6"
          />
        )}
        {row.oneOffExpense > 0 && (
          <DetailLine
            label={`+ ${row.oneOffExpenseLabels.join(', ') || 'One-off expense'}`}
            value={fmtGBP(row.oneOffExpense)}
            color="#f43f5e"
          />
        )}
        {row.windfall > 0 && (
          <DetailLine
            label={`Windfall: ${row.windfallLabels.join(', ')}`}
            value={fmtGBP(row.windfall)}
            color="var(--accent-gold)"
          />
        )}
        <DetailLine label="Income, both of you (net)" value={fmtGBP(row.netIncome)} />
        {row.marriageAllowance > 0 && (
          <DetailLine
            label="Marriage Allowance saving"
            value={fmtGBP(row.marriageAllowance)}
            color="#34d399"
            indent={1}
          />
        )}
        {row.saved > 0 && (
          <DetailLine label="→ Saved" value={fmtGBP(row.saved)} color="#34d399" bold />
        )}
        {row.pensionDrawdown + row.isaWithdrawal + row.giaWithdrawal > 0 && (
          <DetailLine
            label="Drawn from pots"
            value={fmtGBP(row.pensionDrawdown + row.isaWithdrawal + row.giaWithdrawal)}
            color="#4f8ef7"
            bold
          />
        )}
        {row.giaCGT > 0 && (
          <DetailLine label="− CGT" value={fmtGBP(row.giaCGT)} color="#f43f5e" indent={1} />
        )}
        {row.shortfall > 0 && (
          <DetailLine label="Shortfall" value={`−${fmtGBP(row.shortfall)}`} color="#f43f5e" bold />
        )}
        <DetailLine
          label="Pots, both of you"
          value={fmtGBP(
            row.pension.closingBalance + row.isa.closingBalance + row.gia.closingBalance
          )}
          bold
        />
      </DetailSection>
    </div>
  );
}

function SingleYearDetail({ row, mobile = false }) {
  if (!row) {
    return (
      <div
        style={{
          borderTop: '1px solid var(--border)',
          padding: '14px 20px',
          textAlign: 'center',
          color: 'var(--text-muted)',
          fontSize: 11,
          fontFamily: 'var(--font-body)',
          opacity: 0.6,
        }}
      >
        Hover over the chart to see year-by-year details
      </div>
    );
  }

  const isRetirement = row.phase === 'retirement';

  if (!isRetirement) {
    const hasMortgage = row.mortgage?.payment > 0;
    const hasUnsecured = row.unsecuredDebtPayments > 0;
    const hasSL = row.studentLoanRepayment > 0;
    const rate = fmtPct((row.investmentRate ?? 0) * 100);

    return (
      <div
        style={{
          borderTop: '1px solid var(--border)',
          padding: mobile ? '14px' : '14px 20px',
          display: 'grid',
          gridTemplateColumns: mobile ? '1fr' : 'repeat(3, 1fr)',
          gap: mobile ? '16px 0' : '0 24px',
        }}
      >
        {/* Col 1 — Pay & Tax */}
        <DetailSection title="Pay & Tax" accent="#4f8ef7">
          <DetailLine label="Gross salary" value={fmtGBP(row.grossIncome)} />
          {row.hoursFraction != null && row.hoursFraction < 1 && (
            <DetailLine
              label="Working hours"
              value={`${Math.round(row.hoursFraction * 100)}% of full-time`}
              color="#2dd4bf"
              indent={1}
            />
          )}
          <DetailLine
            label="− Pension sacrifice"
            value={fmtGBP(row.employeeContribution)}
            color="#4f8ef7"
            indent={1}
          />
          <DetailLine label="Adjusted gross" value={fmtGBP(row.adjustedGrossIncome)} dim />
          {(row.dbPension?.memberContribution ?? 0) > 0 && (
            <DetailLine
              label="− DB contribution (tax relief, no NI relief)"
              value={fmtGBP(row.dbPension.memberContribution)}
              color="#2dd4bf"
              indent={1}
            />
          )}
          {(row.statePensionGross ?? 0) > 0 && (
            <DetailLine
              label="+ State pension (while working)"
              value={fmtGBP(row.statePensionGross)}
              color="#a78bfa"
            />
          )}
          {(row.dbPension?.gross ?? 0) > 0 && (
            <DetailLine
              label="+ DB pension (while working)"
              value={fmtGBP(row.dbPension.gross)}
              color="#2dd4bf"
            />
          )}
          {(row.dbPension?.lumpSumTaxFree ?? 0) > 0 && (
            <DetailLine
              label="DB tax-free cash (to GIA)"
              value={fmtGBP(row.dbPension.lumpSumTaxFree)}
              color="#2dd4bf"
              dim
            />
          )}
          <DetailLine
            label="− Income tax"
            value={fmtGBP(row.incomeTax)}
            color="#f43f5e"
            indent={1}
          />
          <DetailLine
            label="− Employee NI"
            value={fmtGBP(row.employeeNI)}
            color="#fb923c"
            indent={1}
          />
          {(row.salarySacrificeExtraNI ?? 0) > 0 && (
            <DetailLine
              label="of which on sacrifice over £2,000"
              value={fmtGBP(row.salarySacrificeExtraNI)}
              color="#fb923c"
              indent={2}
              dim
            />
          )}
          {hasSL && (
            <DetailLine
              label="− Student loan"
              value={fmtGBP(row.studentLoanRepayment)}
              color="#a78bfa"
              indent={1}
            />
          )}
          <Divider />
          <DetailLine label="Net take-home" value={fmtGBP(row.netTakeHome)} bold />
        </DetailSection>

        {/* Col 2 — From Net Take-Home */}
        <DetailSection title="From Net Take-Home" accent="#34d399">
          {hasMortgage && (
            <DetailLine
              label="− Mortgage payment"
              value={fmtGBP(row.mortgage.payment)}
              color="#f43f5e"
            />
          )}
          {hasMortgage && (
            <DetailLine
              label="interest"
              value={fmtGBP(row.mortgage.interestCharged)}
              dim
              indent={1}
            />
          )}
          {hasMortgage && (
            <DetailLine label="capital" value={fmtGBP(row.mortgage.capitalRepaid)} dim indent={1} />
          )}
          {hasUnsecured && (
            <DetailLine
              label="− Unsecured debts"
              value={fmtGBP(row.unsecuredDebtPayments)}
              color="#fb923c"
            />
          )}
          {row.lifeCoverPremiums > 0 && (
            <DetailLine
              label="− Life cover premiums"
              value={fmtGBP(row.lifeCoverPremiums)}
              color="#f472b6"
            />
          )}
          {row.livingExpenses != null && row.livingExpenses > 0 && (
            <DetailLine
              label="− Living expenses"
              value={fmtGBP(row.livingExpenses)}
              color="var(--text-muted)"
            />
          )}
          <DetailLine label="→ ISA" value={fmtGBP(row.isaContribution)} color="#34d399" />
          <DetailLine label="→ GIA" value={fmtGBP(row.giaContribution)} color="#e8b84b" />
          {(row.windfall ?? 0) > 0 && (
            <DetailLine
              label={`+ Windfall (${(row.windfallLabels ?? []).join(', ') || 'Windfall'})`}
              value={fmtGBP(row.windfall)}
              color="#e8b84b"
              bold
            />
          )}
          {(row.oneOffExpense ?? 0) > 0 && (
            <>
              <DetailLine
                label={`− One-off expense (${(row.oneOffExpenseLabels ?? []).join(', ') || 'Expense'})`}
                value={fmtGBP(row.oneOffExpense)}
                color="#f43f5e"
                bold
              />
              {row.oneOffExpenseFunding?.fromSavings > 0 && (
                <DetailLine
                  label="from this year's savings"
                  value={fmtGBP(row.oneOffExpenseFunding.fromSavings)}
                  dim
                  indent={1}
                />
              )}
              {row.oneOffExpenseFunding?.fromGIAGross > 0 && (
                <DetailLine
                  label="from GIA (gross)"
                  value={fmtGBP(row.oneOffExpenseFunding.fromGIAGross)}
                  dim
                  indent={1}
                />
              )}
              {row.oneOffExpenseFunding?.giaCGT > 0 && (
                <DetailLine
                  label="CGT on GIA sale"
                  value={fmtGBP(row.oneOffExpenseFunding.giaCGT)}
                  color="#f43f5e"
                  dim
                  indent={1}
                />
              )}
              {row.oneOffExpenseFunding?.fromISA > 0 && (
                <DetailLine
                  label="from ISA"
                  value={fmtGBP(row.oneOffExpenseFunding.fromISA)}
                  dim
                  indent={1}
                />
              )}
              {(row.expenseShortfall ?? 0) > 0 && (
                <DetailLine
                  label="unfunded shortfall"
                  value={`−${fmtGBP(row.expenseShortfall)}`}
                  color="#f43f5e"
                  bold
                  indent={1}
                />
              )}
            </>
          )}
          <Divider />
          <DetailLine
            label="+ Employer pension (free)"
            value={fmtGBP(row.employerContribution)}
            color="#4f8ef7"
          />
        </DetailSection>

        {/* Col 3 — Pot Balances */}
        <DetailSection title={`Pot Balances · ${rate} growth`} accent="var(--accent-gold)">
          <DetailLine
            label="Pension — opening"
            value={fmtGBP(row.pension.openingBalance)}
            color="#4f8ef7"
          />
          <DetailLine
            label="+ your contribution"
            value={fmtGBP(row.pension.employeeContribution)}
            color="#4f8ef7"
            indent={1}
            dim
          />
          <DetailLine
            label="+ employer contribution"
            value={fmtGBP(row.pension.employerContribution)}
            color="#4f8ef7"
            indent={1}
            dim
          />
          <DetailLine
            label="+ growth"
            value={fmtGBP(row.pension.growthAmount)}
            color="#4f8ef7"
            indent={1}
            dim
          />
          <DetailLine
            label="Pension — closing"
            value={fmtGBP(row.pension.closingBalance)}
            color="#4f8ef7"
            bold
          />
          {row.pension.closingBalance > 0 && (
            <DetailLine
              label="≈ after income tax"
              value={fmtGBP(
                row.pension.closingBalance - (row.pension.estimatedTaxOnWithdrawal ?? 0)
              )}
              color="#4f8ef7"
              indent={1}
              dim
            />
          )}
          <DetailLine
            label="ISA — opening"
            value={fmtGBP(row.isa.openingBalance)}
            color="#34d399"
          />
          <DetailLine
            label="+ contributed"
            value={fmtGBP(row.isa.contribution)}
            color="#34d399"
            indent={1}
            dim
          />
          {(row.isa.bedIsaContrib ?? 0) > 0 && (
            <DetailLine
              label="+ bed & ISA"
              value={fmtGBP(row.isa.bedIsaContrib)}
              color="#34d399"
              indent={1}
              dim
            />
          )}
          <DetailLine
            label="+ growth"
            value={fmtGBP(row.isa.growthAmount)}
            color="#34d399"
            indent={1}
            dim
          />
          <DetailLine
            label="ISA — closing"
            value={fmtGBP(row.isa.closingBalance)}
            color="#34d399"
            bold
          />
          <DetailLine
            label="GIA — opening"
            value={fmtGBP(row.gia.openingBalance)}
            color="#e8b84b"
          />
          <DetailLine
            label="+ contributed"
            value={fmtGBP(row.gia.contribution)}
            color="#e8b84b"
            indent={1}
            dim
          />
          {(row.gia.bedIsaGross ?? 0) > 0 && (
            <DetailLine
              label="− bed & ISA (sold)"
              value={fmtGBP(row.gia.bedIsaGross)}
              color="#e8b84b"
              indent={1}
              dim
            />
          )}
          {(row.gia.bedIsaCGT ?? 0) > 0 && (
            <DetailLine
              label="CGT on bed & ISA"
              value={fmtGBP(row.gia.bedIsaCGT)}
              color="#f43f5e"
              indent={2}
              dim
            />
          )}
          <DetailLine
            label="+ growth"
            value={fmtGBP(row.gia.growthAmount)}
            color="#e8b84b"
            indent={1}
            dim
          />
          {(row.gia.gainsRealisedTaxFree ?? 0) > 0 && (
            <DetailLine
              label="gains realised tax-free"
              value={fmtGBP(row.gia.gainsRealisedTaxFree)}
              color="#34d399"
              indent={2}
              dim
            />
          )}
          <DetailLine
            label="GIA — closing"
            value={fmtGBP(row.gia.closingBalance)}
            color="#e8b84b"
            bold
          />
        </DetailSection>
      </div>
    );
  }

  // ── Retirement ────────────────────────────────────────────────────────────
  const hasPCLS = (row.pclsLumpSum ?? 0) > 0;
  const hasSP = row.statePensionGross > 0;
  const hasMortgage = (row.mortgage?.payment ?? 0) > 0;
  const hasUnsecured = (row.unsecuredDebtPayments ?? 0) > 0;
  const hasTFPension = (row.taxFreePensionDrawdown ?? 0) > 0;
  const hasTaxPension = (row.taxablePensionDrawdown ?? 0) > 0;
  const hasShortfall = row.shortfall > 0;

  const mortgagePayment = row.mortgage?.payment ?? 0;
  const unsecuredPayments = row.unsecuredDebtPayments ?? 0;
  const premiums = row.lifeCoverPremiums ?? 0;
  const totalObligations = row.targetNetExpenses + mortgagePayment + unsecuredPayments + premiums;
  // Guaranteed income (state pension + any annuity), net of its own tax, is
  // netted against the whole year's obligations — as the engine does.
  const spNet = row.statePensionNet ?? 0;
  const dbNet = row.dbPensionNet ?? 0;
  const annuityNet = row.annuityNet ?? 0;
  const hasDb = dbNet > 0;
  const hasAnnuity = (row.annuityGross ?? 0) > 0;
  // Stacked as the engine taxes them: state pension, then DB, then annuity.
  const spCoversLiving = Math.min(spNet, totalObligations);
  const dbCovers = Math.min(dbNet, Math.max(0, totalObligations - spCoversLiving));
  const annuityCovers = Math.min(
    annuityNet,
    Math.max(0, totalObligations - spCoversLiving - dbCovers)
  );
  const fromPotsNeeded = Math.max(0, totalObligations - spCoversLiving - dbCovers - annuityCovers);
  const grossFromPots =
    (row.taxFreePensionDrawdown ?? 0) +
    (row.taxablePensionDrawdown ?? 0) +
    (row.isaWithdrawal ?? 0) +
    (row.giaWithdrawal ?? 0);
  // Tax on the pot withdrawals alone: the year's income tax less the tax already
  // taken off the (net) guaranteed income shown in the first column.
  const dbGross =
    (row.dbPension?.gross ?? 0) +
    ((row.dbPension?.lumpSum ?? 0) - (row.dbPension?.lumpSumTaxFree ?? 0));
  const guaranteedTax =
    (row.statePensionGross ?? 0) -
    spNet +
    (dbGross - dbNet) +
    ((row.annuityGross ?? 0) - annuityNet);
  const potIncomeTax = Math.max(0, (row.incomeTax ?? 0) - guaranteedTax);
  const netFromPots = grossFromPots - potIncomeTax - (row.giaCGT ?? 0);
  const rate = fmtPct((row.investmentRate ?? 0) * 100);

  return (
    <div
      style={{
        borderTop: '1px solid var(--border)',
        padding: mobile ? '14px' : '14px 20px',
        display: 'grid',
        gridTemplateColumns: mobile ? '1fr' : 'repeat(3, 1fr)',
        gap: mobile ? '16px 0' : '0 24px',
      }}
    >
      {/* Col 1 — Obligations */}
      <DetailSection title="Obligations" accent="#f43f5e">
        {hasPCLS && (
          <DetailLine
            label="PCLS lump sum (one-off)"
            value={fmtGBP(row.pclsLumpSum)}
            color="var(--accent-gold)"
          />
        )}
        {row.annuityPurchase && (
          <DetailLine
            label="Annuity bought (one-off)"
            value={fmtGBP(row.annuityPurchase.price)}
            color="#a78bfa"
          />
        )}
        {(row.dbPension?.lumpSumTaxFree ?? 0) > 0 && (
          <DetailLine
            label="DB tax-free cash (one-off)"
            value={fmtGBP(row.dbPension.lumpSumTaxFree)}
            color="#2dd4bf"
          />
        )}
        <DetailLine label="Living expenses" value={fmtGBP(row.targetNetExpenses)} />
        {hasMortgage && (
          <DetailLine label="+ Mortgage payment" value={fmtGBP(mortgagePayment)} color="#f43f5e" />
        )}
        {hasMortgage && (
          <DetailLine
            label="interest"
            value={fmtGBP(row.mortgage.interestCharged)}
            dim
            indent={1}
          />
        )}
        {hasMortgage && (
          <DetailLine label="capital" value={fmtGBP(row.mortgage.capitalRepaid)} dim indent={1} />
        )}
        {hasUnsecured && (
          <DetailLine label="+ Unsecured debts" value={fmtGBP(unsecuredPayments)} color="#fb923c" />
        )}
        {premiums > 0 && (
          <DetailLine label="+ Life cover premiums" value={fmtGBP(premiums)} color="#f472b6" />
        )}
        <Divider />
        <DetailLine label="Total obligations" value={fmtGBP(totalObligations)} bold />
        {hasSP && (
          <DetailLine
            label="− State pension (net)"
            value={fmtGBP(spCoversLiving)}
            color="#a78bfa"
            indent={1}
          />
        )}
        {hasDb && (
          <DetailLine
            label="− DB pension (net)"
            value={fmtGBP(dbCovers)}
            color="#2dd4bf"
            indent={1}
          />
        )}
        {hasAnnuity && (
          <DetailLine
            label="− Annuity income (net)"
            value={fmtGBP(annuityCovers)}
            color="#a78bfa"
            indent={1}
          />
        )}
        <Divider />
        <DetailLine label="Needed from pots" value={fmtGBP(fromPotsNeeded)} bold />
      </DetailSection>

      {/* Col 2 — From Your Pots */}
      <DetailSection title="From Your Pots" accent="#4f8ef7">
        {hasTFPension && (
          <DetailLine
            label="Tax-free pension"
            value={fmtGBP(row.taxFreePensionDrawdown)}
            color="#4f8ef7"
          />
        )}
        {hasTaxPension && (
          <DetailLine
            label="Taxable pension (gross)"
            value={fmtGBP(row.taxablePensionDrawdown)}
            color="#4f8ef7"
          />
        )}
        {row.isaWithdrawal > 0 && (
          <DetailLine label="ISA withdrawal" value={fmtGBP(row.isaWithdrawal)} color="#34d399" />
        )}
        {row.giaWithdrawal > 0 && (
          <DetailLine
            label="GIA withdrawal (gross)"
            value={fmtGBP(row.giaWithdrawal)}
            color="#e8b84b"
          />
        )}
        <Divider />
        <DetailLine label="Gross drawn" value={fmtGBP(grossFromPots)} bold />
        {potIncomeTax > 0 && (
          <DetailLine
            label="− Income tax"
            value={fmtGBP(potIncomeTax)}
            color="#f43f5e"
            indent={1}
          />
        )}
        {(row.giaCGT ?? 0) > 0 && (
          <DetailLine label="− CGT" value={fmtGBP(row.giaCGT)} color="#f43f5e" indent={1} />
        )}
        <Divider />
        <DetailLine
          label="Net from pots"
          value={fmtGBP(netFromPots)}
          bold
          color={hasShortfall ? '#f43f5e' : '#34d399'}
        />
        {hasSP && (
          <DetailLine
            label="+ State pension (net)"
            value={fmtGBP(spCoversLiving)}
            color="#a78bfa"
          />
        )}
        {hasAnnuity && (
          <DetailLine
            label={`+ Annuity (net · ${fmtGBP(row.annuityGross)} gross)`}
            value={fmtGBP(annuityCovers)}
            color="#a78bfa"
          />
        )}
        {(row.incomeSurplusSaved ?? 0) > 0 && (
          <DetailLine
            label="Surplus income saved"
            value={fmtGBP(row.incomeSurplusSaved)}
            color="#34d399"
          />
        )}
        {(row.windfall ?? 0) > 0 && (
          <DetailLine
            label={`+ Windfall (${(row.windfallLabels ?? []).join(', ') || 'Windfall'})`}
            value={fmtGBP(row.windfall)}
            color="#e8b84b"
            bold
          />
        )}
        {(row.oneOffExpense ?? 0) > 0 && (
          <DetailLine
            label={`+ One-off expense (${(row.oneOffExpenseLabels ?? []).join(', ') || 'Expense'})`}
            value={fmtGBP(row.oneOffExpense)}
            color="#f43f5e"
            bold
          />
        )}
        {hasShortfall && (
          <DetailLine label="Shortfall" value={`−${fmtGBP(row.shortfall)}`} color="#f43f5e" bold />
        )}
      </DetailSection>

      {/* Col 3 — Pot Balances */}
      <DetailSection title={`Pot Balances · ${rate} growth`} accent="var(--accent-gold)">
        <DetailLine
          label="Pension — opening"
          value={fmtGBP(row.pension.openingBalance)}
          color="#4f8ef7"
        />
        {row.pension.drawdown > 0 && (
          <DetailLine
            label="− drawn"
            value={fmtGBP(row.pension.drawdown)}
            color="#4f8ef7"
            indent={1}
            dim
          />
        )}
        {(row.pension.annuityPurchase ?? 0) > 0 && (
          <DetailLine
            label="− annuity purchase"
            value={fmtGBP(row.pension.annuityPurchase)}
            color="#a78bfa"
            indent={1}
            dim
          />
        )}
        <DetailLine
          label="+ growth"
          value={fmtGBP(row.pension.growthAmount)}
          color="#4f8ef7"
          indent={1}
          dim
        />
        <DetailLine
          label="Pension — closing"
          value={fmtGBP(row.pension.closingBalance)}
          color="#4f8ef7"
          bold
        />
        {row.pension.closingBalance > 0 && (
          <DetailLine
            label="≈ after income tax"
            value={fmtGBP(row.pension.closingBalance - (row.pension.estimatedTaxOnWithdrawal ?? 0))}
            color="#4f8ef7"
            indent={1}
            dim
          />
        )}
        <DetailLine label="ISA — opening" value={fmtGBP(row.isa.openingBalance)} color="#34d399" />
        {row.isa.withdrawal > 0 && (
          <DetailLine
            label="− withdrawn"
            value={fmtGBP(row.isa.withdrawal)}
            color="#34d399"
            indent={1}
            dim
          />
        )}
        {(row.isa.bedIsaContrib ?? 0) > 0 && (
          <DetailLine
            label="+ bed & ISA"
            value={fmtGBP(row.isa.bedIsaContrib)}
            color="#34d399"
            indent={1}
            dim
          />
        )}
        <DetailLine
          label="+ growth"
          value={fmtGBP(row.isa.growthAmount)}
          color="#34d399"
          indent={1}
          dim
        />
        <DetailLine
          label="ISA — closing"
          value={fmtGBP(row.isa.closingBalance)}
          color="#34d399"
          bold
        />
        <DetailLine label="GIA — opening" value={fmtGBP(row.gia.openingBalance)} color="#e8b84b" />
        {row.gia.withdrawal > 0 && (
          <DetailLine
            label="− withdrawn"
            value={fmtGBP(row.gia.withdrawal)}
            color="#e8b84b"
            indent={1}
            dim
          />
        )}
        {(row.gia.bedIsaGross ?? 0) > 0 && (
          <DetailLine
            label="− bed & ISA (sold)"
            value={fmtGBP(row.gia.bedIsaGross)}
            color="#e8b84b"
            indent={1}
            dim
          />
        )}
        {(row.gia.bedIsaCGT ?? 0) > 0 && (
          <DetailLine
            label="CGT on bed & ISA"
            value={fmtGBP(row.gia.bedIsaCGT)}
            color="#f43f5e"
            indent={2}
            dim
          />
        )}
        <DetailLine
          label="+ growth"
          value={fmtGBP(row.gia.growthAmount)}
          color="#e8b84b"
          indent={1}
          dim
        />
        {(row.gia.gainsRealisedTaxFree ?? 0) > 0 && (
          <DetailLine
            label="gains realised tax-free"
            value={fmtGBP(row.gia.gainsRealisedTaxFree)}
            color="#34d399"
            indent={2}
            dim
          />
        )}
        <DetailLine
          label="GIA — closing"
          value={fmtGBP(row.gia.closingBalance)}
          color="#e8b84b"
          bold
        />
      </DetailSection>
    </div>
  );
}

// ── Undo/redo history ─────────────────────────────────────────────────────────
// Wraps a single state value in a past/present/future stack. Edits made through
// `set(key)(value)` coalesce by field: contiguous changes to the same key within
// COALESCE_MS collapse into one undo step, so dragging a slider is a single undo
// rather than dozens. `replace()` commits a discrete step (JSON paste, reset).
// `seal()` ends the current coalescing group so the next edit — even to the same
// field — starts a fresh step (called on pointerup / blur, i.e. "commit on settle").
const COALESCE_MS = 600;
const HISTORY_LIMIT = 100;

function useHistory(initializer) {
  const [hist, setHist] = useState(() => ({
    past: [],
    present: typeof initializer === 'function' ? initializer() : initializer,
    future: [],
  }));
  // Identity of the in-progress coalescing group; refs don't trigger renders.
  const groupRef = useRef({ key: null, time: 0 });

  const commit = useCallback((updater, coalesceKey) => {
    setHist((h) => {
      const next = typeof updater === 'function' ? updater(h.present) : updater;
      if (Object.is(next, h.present)) return h;
      const now = Date.now();
      const g = groupRef.current;
      const merge = coalesceKey != null && g.key === coalesceKey && now - g.time < COALESCE_MS;
      groupRef.current = { key: coalesceKey ?? null, time: now };
      if (merge) return { past: h.past, present: next, future: [] };
      const past = [...h.past, h.present];
      if (past.length > HISTORY_LIMIT) past.shift();
      return { past, present: next, future: [] };
    });
  }, []);

  const seal = useCallback(() => {
    groupRef.current = { key: null, time: 0 };
  }, []);

  const undo = useCallback(() => {
    setHist((h) => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1];
      return {
        past: h.past.slice(0, -1),
        present: previous,
        future: [h.present, ...h.future],
      };
    });
    groupRef.current = { key: null, time: 0 };
  }, []);

  const redo = useCallback(() => {
    setHist((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0];
      return {
        past: [...h.past, h.present],
        present: next,
        future: h.future.slice(1),
      };
    });
    groupRef.current = { key: null, time: 0 };
  }, []);

  const set = useCallback(
    (key) => (value) => commit((prev) => ({ ...prev, [key]: value }), key),
    [commit]
  );
  const replace = useCallback((next) => commit(next, null), [commit]);
  // Set several inputs as one step.
  const setMany = useCallback((patch) => commit((prev) => ({ ...prev, ...patch }), null), [commit]);
  // Couple mode: set one of the partner's own inputs.
  const setPartner = useCallback(
    (key) => (value) =>
      commit((prev) => ({ ...prev, partner: { ...prev.partner, [key]: value } }), `partner.${key}`),
    [commit]
  );

  return {
    state: hist.present,
    set,
    setMany,
    setPartner,
    replace,
    seal,
    undo,
    redo,
    canUndo: hist.past.length > 0,
    canRedo: hist.future.length > 0,
  };
}

// True for fields where the browser's own text undo should win over app undo.
// Range sliders (type=range) are deliberately excluded — after dragging one, the
// slider keeps focus and Ctrl+Z should undo the app change, not do nothing.
function isTextEntry(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'number', 'search', 'tel', 'url', 'email', 'password'].includes(t);
  }
  return false;
}

// A small switch in the header: one of a few options, the chosen one highlighted.
function HeaderSwitch({ label, options, value, onChange, tour }) {
  return (
    <div
      data-tour={tour}
      style={{
        display: 'flex',
        borderRadius: 5,
        overflow: 'hidden',
        border: '1px solid var(--border-bright)',
      }}
      role="group"
      aria-label={label}
    >
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            title={o.title}
            style={{
              padding: '4px 10px',
              background: active ? 'var(--accent-gold)' : 'transparent',
              color: active ? 'var(--accent-gold-text)' : 'var(--text-muted)',
              border: 'none',
              cursor: 'pointer',
              fontFamily: 'var(--font-mono)',
              fontSize: 10,
              fontWeight: 600,
              letterSpacing: '0.06em',
              transition: 'all 0.15s',
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// ── Monte Carlo off the main thread ──────────────────────────────────────────
// Runs the simulation in a pool of Web Workers (mcPool.js), several trials at
// once, so the page stays responsive and the run finishes sooner. Each call
// returns a promise for that run's result; a newer call replaces it, and the
// replaced run's promise rejects (the caller ignores it). Without Worker
// support it runs on the main thread.
function useMonteCarloRunner() {
  const poolRef = useRef(null);
  useEffect(() => () => poolRef.current?.dispose(), []);
  return useCallback((args) => {
    if (typeof Worker === 'undefined') return Promise.resolve().then(() => runMonteCarlo(...args));
    poolRef.current ??= createMonteCarloPool({
      size: monteCarloWorkerCount(),
      createWorker: () => new Worker(new URL('./mcWorker.js', import.meta.url), { type: 'module' }),
    });
    return poolRef.current.run(args);
  }, []);
}

// One worker per processor core, leaving one for the page (at most 8).
function monteCarloWorkerCount() {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(8, cores - 1));
}

// ── App ───────────────────────────────────────────────────────────────────────
export default function App() {
  const {
    state: stored,
    set,
    setMany,
    setPartner,
    replace: replaceP,
    seal: sealHistory,
    undo,
    redo,
    canUndo,
    canRedo,
  } = useHistory(() => {
    try {
      const saved = localStorage.getItem('inputs');
      return saved ? inputsFromJson(JSON.parse(saved)) : DEFAULTS;
    } catch {
      return DEFAULTS;
    }
  });
  // The inputs in use: the stored ones with each person's state pension age
  // filled in from the law unless they chose one.
  // With itemised spending on, the spending totals come from the list.
  const p = useMemo(() => withSpendingItems(withLegalStatePensionAge(stored)), [stored]);
  const [tabByGroup, setTabByGroup] = useState(FIRST_TABS);
  // The changelog panel, and whether this version is newer than the one last
  // seen on this device (a first visit counts as seen).
  const [infoPanel, setInfoPanel] = useState(null); // null | 'changelog' | 'roadmap'
  const [versionUnseen, setVersionUnseen] = useState(() => {
    try {
      const seen = localStorage.getItem('lastSeenVersion');
      if (seen == null) localStorage.setItem('lastSeenVersion', APP_VERSION);
      return seen != null && seen !== APP_VERSION;
    } catch {
      return false;
    }
  });
  const closeInfoPanel = useCallback(() => setInfoPanel(null), []);
  const openRoadmap = useCallback(() => setInfoPanel('roadmap'), []);
  const openChangelog = useCallback(() => {
    setInfoPanel('changelog');
    setVersionUnseen(false);
    try {
      localStorage.setItem('lastSeenVersion', APP_VERSION);
    } catch {
      /* storage unavailable: the dot just shows again next time */
    }
  }, []);
  // With a partner, the results show the two of you together, or just you on
  // your own (justMeInputs). The sidebar always edits the couple's inputs.
  const hasPartner = p.householdMode === 'couple';
  const [coupleView, setCoupleView] = useState('together');
  const justMe = hasPartner && coupleView === 'alone';
  // The inputs the results are worked out from.
  const pr = useMemo(() => (justMe ? justMeInputs(p) : p), [justMe, p]);
  // Whether the results are a couple's plan.
  const couple = pr.householdMode === 'couple';
  // Couple mode: whose settings the sidebar shows, and the tabs it offers.
  const [editScope, setEditScope] = useState('self');
  // Which settings: 'self', 'partner' (with a partner), 'household' or 'assumptions'.
  const scope = editScope === 'partner' && !hasPartner ? 'self' : editScope;
  const visibleTabs = tabsFor(scope, hasPartner);
  const activeTab = tabByGroup[tabGroup(scope)];
  const shownTab = visibleTabs.includes(activeTab) ? activeTab : visibleTabs[0];
  const setActiveTab = (tab) => setTabByGroup((t) => ({ ...t, [tabGroup(scope)]: tab }));
  // Open another group's tab (e.g. the base rate's, from a tracker mortgage).
  const goTo = (toScope, tab) => {
    setEditScope(toScope);
    setTabByGroup((t) => ({ ...t, [tabGroup(toScope)]: tab }));
  };
  // Couple mode: the chart's timeline is your age; your partner's ages are
  // offset by this much. The plan runs until the younger of you reaches Plan until age.
  const partnerOffset = couple ? p.currentAge - p.partner.currentAge : 0;
  const horizonAge = p.maxAge + Math.max(0, partnerOffset);
  // Editing the partner: their own settings over the shared ones, and a setter
  // that sends per-person fields to the partner and shared ones to the household.
  const pv = useMemo(() => partnerView(p), [p]);
  const setPv = useCallback(
    (key) => (PERSON_KEYS.has(key) ? setPartner(key) : set(key)),
    [set, setPartner]
  );
  const [realTerms, setRealTerms] = useState(false);
  const [logScale, setLogScale] = useState(false);
  // 'all' = total pot incl. locked pension · 'available' = spendable now (pension only from access age)
  const [fundsView, setFundsView] = useState('all');
  const [hoverStore] = useState(createHoverStore);
  const [copyMsg, setCopyMsg] = useState(null);
  const [pasteMsg, setPasteMsg] = useState(null);
  const [colorMode, setColorMode] = useState(() => localStorage.getItem('colorMode') ?? 'dark');
  // 'det' = deterministic chart  |  'mc' = Monte Carlo fan chart
  const [chartTab, setChartTab] = useState('det');
  const series = colorMode === 'hc' ? SERIES_HC : SERIES_DEFAULT;
  // 'desktop', or a compact phone layout: 'portrait' (chart pinned above the
  // inputs) or 'landscape' (chart beside them). `mobile` = either compact one.
  const { layout, viewportWidth, viewportHeight } = useLayout();
  const mobile = layout !== 'desktop';
  // Compact layouts: the open overlay sheet, and the year picked for the
  // year-detail sheet by tapping the chart ({ age, row, source }).
  const [sheet, setSheet] = useState(null); // null | 'menu' | 'results'
  const [detailPick, setDetailPick] = useState(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  const closeDetail = useCallback(() => setDetailPick(null), []);
  // The guided tour: offered on a first visit, and from Tour in the footer
  // (the ⋯ menu on a phone).
  const [tourOpen, setTourOpen] = useState(() => shouldOfferTour(localStorage));
  const closeTour = useCallback(() => {
    setTourOpen(false);
    markTourSeen(localStorage);
  }, []);
  // A tour step opens the settings tab it describes.
  const showForTour = useCallback(({ scope: toScope, tab }) => {
    setEditScope(toScope);
    setTabByGroup((t) => ({ ...t, [tabGroup(toScope)]: tab }));
  }, []);
  const startTour = useCallback(() => {
    setSheet(null);
    setDetailPick(null);
    setInfoPanel(null);
    setTourOpen(true);
  }, []);
  const tourStepList = useMemo(
    () => tourSteps({ couple: hasPartner, mobile }),
    [hasPartner, mobile]
  );
  const tour = tourOpen && <Tour steps={tourStepList} onShow={showForTour} onClose={closeTour} />;

  // Persist inputs to localStorage whenever they change
  useEffect(() => {
    localStorage.setItem('inputs', JSON.stringify(inputsToJson(p)));
  }, [p]);

  // Undo/redo keyboard shortcuts: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, and Ctrl+Y.
  // Skipped while a text field is focused so the browser's native text undo wins.
  useEffect(() => {
    const onKeyDown = (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      const isUndo = key === 'z' && !e.shiftKey;
      const isRedo = (key === 'z' && e.shiftKey) || (e.ctrlKey && key === 'y');
      if (!isUndo && !isRedo) return;
      if (isTextEntry(document.activeElement)) return;
      e.preventDefault();
      if (isRedo) redo();
      else undo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo]);

  // "Commit on settle": end the current coalescing group when a drag or edit
  // finishes, so a fresh interaction with the same field is a separate undo step.
  useEffect(() => {
    window.addEventListener('pointerup', sealHistory);
    window.addEventListener('focusout', sealHistory);
    return () => {
      window.removeEventListener('pointerup', sealHistory);
      window.removeEventListener('focusout', sealHistory);
    };
  }, [sealHistory]);

  // Persist colorMode and, for 'device', keep data-theme in sync with OS preference.
  // data-theme itself is set synchronously via changeColorMode() before each render.
  useEffect(() => {
    localStorage.setItem('colorMode', colorMode);
    if (colorMode === 'device') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const apply = () => applyDataTheme('device');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [colorMode]);

  function changeColorMode(value) {
    applyDataTheme(value); // synchronous — CSS vars correct before any effect runs
    setColorMode(value);
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(inputsToJson(p), null, 2));
      setCopyMsg('Copied!');
    } catch {
      setCopyMsg('Failed');
    }
    setTimeout(() => setCopyMsg(null), 2000);
  }

  async function handlePaste() {
    try {
      const text = await navigator.clipboard.readText();
      const parsed = JSON.parse(text);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        throw new Error('not an object');
      replaceP(inputsFromJson(parsed));
      setPasteMsg('Applied!');
    } catch (e) {
      setPasteMsg(
        e instanceof SyntaxError
          ? 'Invalid JSON'
          : e instanceof RangeError
            ? 'Newer version'
            : 'Failed'
      );
    }
    setTimeout(() => setPasteMsg(null), 2000);
  }

  // ── Shared helpers — derive rates + pots from current params ─────────────
  // Used by both the deterministic memo and the Monte Carlo effect so there is
  // a single source of truth for these derivations.
  function buildRates(p) {
    const mortgageRate =
      p.mortgageRateType === 'boe'
        ? (p.boePct + p.mortgageSpreadPct) / 100
        : p.mortgageRatePct / 100;
    const unsecuredRate =
      p.unsecuredRateType === 'boe'
        ? (p.boePct + p.unsecuredSpreadPct) / 100
        : p.unsecuredRatePct / 100;
    const preEq = p.preRetirementEquityPct / 100;
    const postEq = p.postRetirementEquityPct / 100;
    const eqRet = p.equityReturnPct / 100;
    const bdRet = p.bondReturnPct / 100;
    return {
      savingsRate: preEq * eqRet + (1 - preEq) * bdRet,
      retirementRate: postEq * eqRet + (1 - postEq) * bdRet,
      wageGrowthRate: p.wageGrowthPct / 100,
      mortgageRate,
      unsecuredRate,
      inflationRate: p.inflationPct / 100,
      boeRate: p.boePct / 100,
      fiscalDragRate: p.fiscalDragPct / 100,
    };
  }

  function buildPots(p) {
    const pots = personPots(p);
    if (p.mortgageBalance > 0) {
      pots.mortgage = {
        balance: p.mortgageBalance,
        termYears: p.mortgageTermYears,
        type: p.mortgageType,
        monthlyOverpayment: p.mortgageOverpayment,
        startAge: p.mortgageStartAge,
      };
    }
    if (p.unsecuredBalance > 0) {
      pots.unsecuredDebts = [{ balance: p.unsecuredBalance, monthlyPayment: p.unsecuredMonthly }];
    }
    return pots;
  }

  const { chartData, summary, error, baseline, coverGap } = useMemo(() => {
    try {
      // Couple mode's "what if one of us dies?": the chart shows the survivor's
      // plan, compared with both of you alive (`baseline`).
      const whatIf =
        pr.householdMode === 'couple' && pr.deathScenario.enabled
          ? { person: pr.deathScenario.person, age: pr.deathScenario.age }
          : null;
      const profile = buildProfile(pr, whatIf);
      const rates = buildRates(pr);
      const pots = buildPots(pr);

      const retirementOptions = {
        targetNetAnnualExpenses: pr.targetNetExpenses,
        maxAge: pr.maxAge,
        takePCLS: pr.takePCLS,
        glideStartYears: pr.glideStartYears,
        glideEndYears: pr.glideEndYears,
        // An annuity is a plan decision, not a reaction to markets, so it
        // applies to the central projection as well as Monte Carlo.
        annuity: buildAnnuity(pr),
      };

      const result = projectLifecycle(profile, rates, pots, retirementOptions);
      const baseline = whatIf
        ? projectLifecycle(buildProfile(pr), rates, pots, retirementOptions)
        : null;
      // The extra cover the survivor would need for their plan to stay funded.
      const coverGap = whatIf ? solveCoverGap(profile, rates, pots, retirementOptions) : null;

      const toRow = (row) => ({
        age: row.age,
        phase: row.phase ?? 'accumulation',
        // Includes any pension a survivor inherited (couple mode).
        pension: (row.pension?.closingBalance ?? 0) + (row.inheritedPension?.closingBalance ?? 0),
        pensionTax:
          (row.pension?.estimatedTaxOnWithdrawal ?? 0) +
          (row.inheritedPension?.estimatedTaxOnWithdrawal ?? 0),
        isa: row.isa?.closingBalance ?? 0,
        gia: row.gia?.closingBalance ?? 0,
        mortgage: -(row.mortgage?.closingBalance ?? 0),
        unsecuredDebt: -(row.unsecuredDebts?.reduce((s, d) => s + (d.closingBalance ?? 0), 0) ?? 0),
        studentLoan: -(row.studentLoan?.closingBalance ?? 0),
        shortfall: row.shortfall ?? 0,
        investmentRate: row.investmentRate ?? null,
        _detail: row, // full nominal row — always unmodified, used by detail panel
      });

      const data = result.yearlyBreakdown.map(toRow);

      // When no retirement phase, append a summary row so the retirement reference line is visible
      if (!result.hasRetirementPhase) {
        const s = result.summary;
        data.push({
          age: pr.retirementAge,
          phase: 'accumulation',
          pension: s.pensionPot,
          // No retirement phase: the pot is still uncrystallised.
          pensionTax: estimatePensionWithdrawalTax(s.pensionPot),
          isa: s.isaBalance,
          gia: s.giaBalance,
          mortgage: -s.mortgageOutstanding,
          unsecuredDebt: -s.unsecuredDebtOutstanding,
          studentLoan: -s.studentLoanOutstanding,
          shortfall: 0,
        });
      }

      return { chartData: data, summary: result.summary, error: null, baseline, coverGap };
    } catch (e) {
      return { chartData: [], summary: null, error: e.message, baseline: null, coverGap: null };
    }
  }, [pr]);

  // First projected year's surplus (today's money — year 0 is unscaled), surfaced
  // in the Spending tab so the savings implied by the expenses input is visible.
  const firstYearDetail = chartData[0]?._detail ?? null;
  const derivedSavings = firstYearDetail
    ? {
        amount: firstYearDetail.availableForSavings,
        netTakeHome: firstYearDetail.netTakeHome,
        justMe,
      }
    : null;

  // The partner's Class 3 top-up result (couple mode), for their State pension tab.
  const partnerSummary = summary?.people?.[1] ?? null;
  const partnerTopUpInfo = partnerSummary
    ? {
        yearsBought: partnerSummary.class3YearsBought,
        totalCost: partnerSummary.class3TotalCost,
        niAccrued: partnerSummary.niYearsAccrued,
        niWithTopUp: partnerSummary.niYearsWithTopUp,
      }
    : null;

  // Voluntary Class 3 state-pension top-up result, surfaced in the State pension tab.
  const topUpInfo = summary
    ? {
        yearsBought: summary.class3YearsBought,
        totalCost: summary.class3TotalCost,
        niAccrued: summary.niYearsAccrued,
        niWithTopUp: summary.niYearsWithTopUp,
      }
    : null;

  // ── Monte Carlo stochastic modelling ───────────────────────────────────────
  // All setState calls live inside the timeout callback (not the effect body)
  // to avoid the react-hooks/set-state-in-effect lint rule.
  // A 150 ms debounce absorbs rapid slider changes.
  const [mcResults, setMcResults] = useState(null);
  const [mcPending, setMcPending] = useState(false);
  const runMc = useMonteCarloRunner();

  useEffect(() => {
    const delay = chartTab === 'mc' ? 150 : 0;
    // Results from a run started before the inputs changed are ignored.
    let stale = false;
    const tid = setTimeout(() => {
      if (chartTab !== 'mc') {
        setMcResults(null);
        setMcPending(false);
        return;
      }
      setMcPending(true);
      try {
        // Couple mode: Monte Carlo draws death ages itself, so no what-if death.
        const mcProfile = buildProfile(pr);
        const mcRates = buildRates(pr);
        const mcPots = buildPots(pr);
        const mcRetOpts = {
          targetNetAnnualExpenses: pr.targetNetExpenses,
          maxAge: pr.maxAge,
          takePCLS: pr.takePCLS,
          glideStartYears: pr.glideStartYears,
          glideEndYears: pr.glideEndYears,
          // Flexible retirement is a Monte Carlo concept — it only bites in
          // trials that are off track at the target age. The deterministic
          // projection always retires at the target, so it omits these.
          flexibleRetirement: pr.flexibleRetirement,
          maxRetirementDelayYears: pr.flexibleRetirement ? pr.maxRetirementDelayYears : 0,
          // Spending guardrails — also Monte Carlo only (they react to a trial's
          // realised path). Omitted from the deterministic projection above.
          spendingGuardrails: pr.spendingGuardrails
            ? {
                floor: pr.essentialExpenses,
                ceilingPct: pr.spendingCeilingPct,
                ...(GUARDRAIL_PRESETS[pr.guardrailSensitivity] ?? GUARDRAIL_PRESETS.standard),
              }
            : null,
          annuity: buildAnnuity(pr),
        };

        runMc([
          mcProfile,
          mcRates,
          mcPots,
          mcRetOpts,
          {
            trials: pr.mcTrials,
            volatility: pr.mcVolatility,
            bearFreq: pr.mcBearFreq,
            bearSeverity: pr.mcBearSeverity,
            crisisPersistence: pr.mcCrisisPersistence,
            preRetirementEquity: pr.preRetirementEquityPct / 100,
            postRetirementEquity: pr.postRetirementEquityPct / 100,
            sex: pr.sex,
            partnerSex: pr.partner.sex,
            // Also report how securely the essential floor is met, not just the
            // full target — what an annuity or guardrails aim to protect.
            essentialFloorReal: Math.min(pr.essentialExpenses, pr.targetNetExpenses),
          },
        ]).then(
          (result) => {
            if (stale) return;
            setMcResults(result);
            setMcPending(false);
          },
          () => {
            if (stale) return;
            setMcResults(null);
            setMcPending(false);
          }
        );
      } catch {
        setMcResults(null);
        setMcPending(false);
      }
    }, delay);

    return () => {
      stale = true;
      clearTimeout(tid);
    };
  }, [pr, chartTab, runMc]);

  // ── Real-terms adjustment ──────────────────────────────────────────────────
  // Divides every monetary value by (1 + inflationRate)^(age − currentAge)
  // so all figures are expressed in today's purchasing power.
  const inflRate = p.inflationPct / 100;

  const displayData = useMemo(() => {
    if (!realTerms || !chartData.length) return chartData;
    return chartData.map((row) => {
      const f = Math.pow(1 / (1 + inflRate), row.age - p.currentAge);
      return {
        ...row,
        pension: row.pension * f,
        pensionTax: row.pensionTax * f,
        isa: row.isa * f,
        gia: row.gia * f,
        mortgage: row.mortgage * f,
        unsecuredDebt: row.unsecuredDebt * f,
        studentLoan: row.studentLoan * f,
        shortfall: row.shortfall * f,
      };
    });
  }, [chartData, realTerms, inflRate, p.currentAge]);

  const displaySummary = useMemo(() => {
    if (!realTerms || !summary) return summary;
    const retF = Math.pow(
      1 / (1 + inflRate),
      (summary.householdRetirementAge ?? p.retirementAge) - p.currentAge
    );
    // State pension is nominal at statePensionAge, so use that age for its real-terms factor
    const spF = Math.pow(
      1 / (1 + inflRate),
      Math.max(0, (summary.statePensionStartAge ?? summary.statePensionAge) - p.currentAge)
    );
    return {
      ...summary,
      pensionPot: summary.pensionPot * retF,
      isaBalance: summary.isaBalance * retF,
      giaBalance: summary.giaBalance * retF,
      mortgageOutstanding: summary.mortgageOutstanding * retF,
      unsecuredDebtOutstanding: summary.unsecuredDebtOutstanding * retF,
      studentLoanOutstanding: summary.studentLoanOutstanding * retF,
      totalSavings: summary.totalSavings * retF,
      totalDebt: summary.totalDebt * retF,
      netWorth: summary.netWorth * retF,
      projectedStatePension: summary.projectedStatePension * spF,
    };
  }, [summary, realTerms, inflRate, p.currentAge, p.retirementAge]);

  // Life-event chart markers: one per event age and kind, same-age labels combined.
  const eventMarkers = useMemo(() => {
    const collect = (list, kind, defaultLabel) => {
      const byAge = new Map();
      for (const ev of list ?? []) {
        if (ev.enabled === false) continue;
        if (!(ev.amount > 0) || ev.age < p.currentAge || ev.age > horizonAge) continue;
        const label = ev.label || defaultLabel;
        byAge.set(ev.age, byAge.has(ev.age) ? `${byAge.get(ev.age)}, ${label}` : label);
      }
      return Array.from(byAge, ([age, label]) => ({ age, label, kind }));
    };
    // Working-hours changes carry a fraction, not an amount, and only matter up
    // to retirement; the marker label shows the new percentage.
    const collectHours = (list) => {
      const byAge = new Map();
      for (const ev of list ?? []) {
        if (ev.enabled === false) continue;
        if (!(ev.fraction > 0) || ev.age < p.currentAge || ev.age > p.retirementAge) continue;
        const pct = Math.round(ev.fraction * 100);
        const label = ev.label ? `${ev.label} · ${pct}%` : `${pct}%`;
        byAge.set(ev.age, byAge.has(ev.age) ? `${byAge.get(ev.age)}, ${label}` : label);
      }
      return Array.from(byAge, ([age, label]) => ({ age, label, kind: 'hours' }));
    };
    const markers = [
      ...collect(pr.windfalls, 'windfall', 'Windfall'),
      ...collect(pr.oneOffExpenses, 'expense', 'Expense'),
      ...collectHours(p.employmentChanges),
    ];
    return markers.length > 0 ? markers : null;
  }, [
    pr.windfalls,
    pr.oneOffExpenses,
    p.employmentChanges,
    p.currentAge,
    p.retirementAge,
    horizonAge,
  ]);

  // Annuity purchase age for the chart's reference line: the age the central
  // projection actually buys it (null when no annuity is bought).
  const annuityChartAge = summary?.annuity?.purchased ? summary.annuity.purchaseAge : null;
  // Ages defined benefit pensions start within the projection (reference lines).
  // Kept stable between renders unless the ages change, so the chart doesn't redraw.
  const dbChartAgesKey = [
    ...(summary?.dbPensions ?? []).map((d) => d.startAge),
    ...(summary?.people?.[1]?.dbPensions ?? []).map((d) =>
      d.startAge === null ? null : d.startAge + partnerOffset
    ),
  ]
    .filter((a) => a !== null && a > p.currentAge)
    .join(',');
  const dbChartAges = useMemo(
    () => (dbChartAgesKey ? dbChartAgesKey.split(',').map(Number) : null),
    [dbChartAgesKey]
  );

  // Couple mode reference lines: your partner's retirement and state pension,
  // and a death in the "what if" plan (on your age's timeline).
  const coupleLinesKey = couple
    ? [
        partnerSummary?.retirementAge ?? p.partner.retirementAge,
        partnerSummary?.statePensionStartAge ?? p.partner.statePensionAge,
        p.deathScenario.enabled ? `${p.deathScenario.person}:${p.deathScenario.age}` : '',
      ].join('|')
    : '';
  const coupleLines = useMemo(() => {
    if (!coupleLinesKey) return null;
    const [ret, sp, death] = coupleLinesKey.split('|');
    const lines = [
      {
        age: Number(ret) + partnerOffset,
        label: 'Partner retires',
        color: 'rgba(232,184,75,0.35)',
        labelColor: 'rgba(232,184,75,0.9)',
      },
      {
        age: Number(sp) + partnerOffset,
        label: 'Partner SP',
        color: 'rgba(167,139,250,0.3)',
        labelColor: 'rgba(167,139,250,0.85)',
      },
    ];
    if (death) {
      const [who, at] = death.split(':');
      lines.push({
        age: who === 'self' ? Number(at) : Number(at) + partnerOffset,
        label: who === 'self' ? 'You die' : 'Partner dies',
        color: 'rgba(244,63,94,0.55)',
        labelColor: 'rgba(244,63,94,0.9)',
        death: true,
      });
    }
    return lines;
  }, [coupleLinesKey, partnerOffset]);
  const coupleLinesMc = useMemo(() => coupleLines?.filter((l) => !l.death) ?? null, [coupleLines]);

  // 4% rule: need 25× annual spending as a portfolio (1 / 0.04 = 25).
  // Expressed in the same terms as the chart (real or nominal).
  // In real terms the spending figure is already in today's money, so no inflation needed.
  // In nominal terms we inflate the spending to retirement-date prices first.
  const fourPctTarget = realTerms
    ? pr.targetNetExpenses * 25
    : pr.targetNetExpenses * 25 * Math.pow(1 + inflRate, p.retirementAge - p.currentAge);

  // First retirement year's year-end row from displayData (already real-terms adjusted).
  // The chart plots closingBalance at every age point, so this matches what the graph shows
  // at retirementAge — keeping stat-card figures consistent with graph hover / axis readings.
  const retYearEndRow = displayData.find((d) => d.phase === 'retirement') ?? null;

  // True when a shortfall occurs while the all-balances chart is still above
  // zero — i.e. spendable money runs out before the total pot does, because a
  // locked pension props up the total. In that case the all-balances view can
  // look solvent when it isn't, so we prompt the user to switch views. Both
  // signals reduce to "insolvency happens before the pension access age", which
  // is exactly when available funds and total balance diverge.
  const availableHiddenShortfall =
    chartTab === 'mc'
      ? !!mcResults?.solvency?.shortfallMarkers?.some(
          (m) => m.age != null && m.age < p.pensionAccessAge
        )
      : chartData.some((r) => (r.shortfall ?? 0) > 0 && r.pension + r.isa + r.gia > 0);

  // Solvency readout for the Monte Carlo chart header. Rendered inline in the
  // right controls on desktop, or as its own full-width line on mobile (where
  // the 3-column header has no room for a wide nowrap figure).
  const solvencyReadout =
    chartTab === 'mc' && mcResults?.solvency ? (
      <span
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 6,
          fontFamily: 'var(--font-mono)',
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: 10, color: 'var(--text-muted)', letterSpacing: '0.04em' }}>
          SOLVENT FOR LIFE
        </span>
        <span
          style={{
            fontSize: 15,
            fontWeight: 700,
            color:
              mcResults.solvency.solventForLife >= 0.9
                ? '#34d399'
                : mcResults.solvency.solventForLife >= 0.75
                  ? 'var(--accent-gold)'
                  : '#f43f5e',
          }}
        >
          {fmtPct(mcResults.solvency.solventForLife * 100)}
        </span>
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
          · to age {horizonAge}: {fmtPct(mcResults.solvency.solventToHorizon * 100)}
        </span>
      </span>
    ) : null;

  // Headline figures shared by the result cards and the compact summary line.
  const firstShortfall = displayData.find((d) => d.phase === 'retirement' && d.shortfall > 0);
  const lastRetRow = [...displayData].reverse().find((d) => d.phase === 'retirement');
  const retNetWorth = retYearEndRow
    ? retYearEndRow.pension +
      retYearEndRow.isa +
      retYearEndRow.gia +
      retYearEndRow.mortgage +
      retYearEndRow.unsecuredDebt +
      retYearEndRow.studentLoan
    : (displaySummary?.netWorth ?? 0);

  // Chart height: fixed on desktop; on phones sized to the screen so the chart
  // stays in view beside (landscape) or above (portrait) the inputs.
  const chartHeight =
    layout === 'landscape'
      ? Math.max(150, viewportHeight - 122)
      : layout === 'portrait'
        ? Math.round(Math.min(320, Math.max(190, viewportHeight * 0.34)))
        : 390;

  // Compact summary line: the result cards' headline figures (and, on the
  // Monte Carlo chart, the lifetime solvency rate in place of final wealth).
  const summaryItems = displaySummary
    ? [
        chartTab === 'mc' && mcResults?.solvency
          ? {
              label: 'Solvent for life',
              value: fmtPct(mcResults.solvency.solventForLife * 100),
              color:
                mcResults.solvency.solventForLife >= 0.9
                  ? '#34d399'
                  : mcResults.solvency.solventForLife >= 0.75
                    ? 'var(--accent-gold)'
                    : '#f43f5e',
            }
          : null,
        { label: 'Net worth', value: fmtGBPShort(retNetWorth), color: 'var(--accent-gold)' },
        {
          label: 'Pension pot',
          value: fmtGBPShort(retYearEndRow ? retYearEndRow.pension : displaySummary.pensionPot),
          color: '#4f8ef7',
        },
        chartTab === 'mc'
          ? null
          : firstShortfall
            ? { label: 'Shortfall', value: `age ${firstShortfall.age}`, color: '#f43f5e' }
            : lastRetRow
              ? {
                  label: `At ${horizonAge}`,
                  value: fmtGBPShort(lastRetRow.pension + lastRetRow.isa + lastRetRow.gia),
                  color: '#34d399',
                }
              : null,
        (() => {
          // Couple mode: both state pensions, each from its own start age.
          const partnerSp =
            couple && partnerSummary
              ? partnerSummary.projectedStatePension *
                (realTerms
                  ? Math.pow(
                      1 / (1 + inflRate),
                      Math.max(0, partnerSummary.statePensionStartAge - p.partner.currentAge)
                    )
                  : 1)
              : 0;
          const total = displaySummary.projectedStatePension + partnerSp;
          return {
            label: couple ? 'State pensions' : 'State pension',
            value: total > 0 ? `${fmtGBPShort(total)}/yr` : 'None',
            color: '#a78bfa',
          };
        })(),
      ].filter(Boolean)
    : [];

  // Year-detail sheet (compact layouts). The deterministic row is re-read by age
  // from the current projection, so it follows input changes while open; a
  // Monte Carlo row belongs to one simulation run and is dropped once it re-runs.
  const selectDetail = (row) =>
    setDetailPick({ age: row.age, row, source: chartTab === 'mc' ? mcResults : null });
  const detailRow = !detailPick
    ? null
    : chartTab === 'det'
      ? (chartData.find((d) => d.age === detailPick.age)?._detail ?? null)
      : detailPick.source === mcResults
        ? detailPick.row
        : null;

  // ── Layout pieces ───────────────────────────────────────────────────────────
  // Built once and arranged by either the desktop layout or the compact (phone)
  // layout below, so both show exactly the same controls and results.
  const viewToggles = (
    <>
      {/* Household: on your own, or with a partner */}
      <HeaderSwitch
        label="Plan for"
        tour="plan-for"
        value={p.householdMode}
        onChange={set('householdMode')}
        options={[
          { value: 'single', label: 'On my own', title: 'Plan for one person' },
          {
            value: 'couple',
            label: 'With a partner',
            title:
              'Plan for two: each of you with your own pay, tax, pensions and savings, sharing spending and debts',
          },
        ]}
      />
      {/* With a partner: the two of you, or where you'd stand on your own */}
      {hasPartner && (
        <HeaderSwitch
          label="Show"
          value={coupleView}
          onChange={setCoupleView}
          options={[
            { value: 'together', label: 'Together', title: 'Your plan as a couple' },
            {
              value: 'alone',
              label: 'Just me',
              title: `Where you'd stand on your own, for example if you split up: your own pay, pensions and savings, ${p.yourSharePct}% of the mortgage, debts and one-off events, and living costs at ${p.survivorSpendingPct}% of the household's (set in Household › Couple)`,
            },
          ]}
        />
      )}
      {/* Theme switcher */}
      <div
        style={{
          display: 'flex',
          borderRadius: 5,
          overflow: 'hidden',
          border: '1px solid var(--border-bright)',
        }}
      >
        {THEMES.map(({ value, label, title }) => {
          const active = colorMode === value;
          return (
            <button
              key={value}
              onClick={() => changeColorMode(value)}
              title={title}
              style={{
                padding: '4px 10px',
                background: active ? 'var(--accent-gold)' : 'transparent',
                color: active ? 'var(--accent-gold-text)' : 'var(--text-muted)',
                border: 'none',
                cursor: 'pointer',
                fontFamily: 'var(--font-mono)',
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: '0.06em',
                transition: 'all 0.15s',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <HelpTip
        title="Nominal vs real"
        text="Nominal: all figures shown in future pounds (the actual cash amounts at each age). Real: figures are adjusted for inflation and expressed in today's purchasing power, so you can compare values across different ages on a like-for-like basis. Uses the inflation rate set in Assumptions › Economy."
      />
      {/* How the chart shows the money (pointed at by the tour) */}
      <div
        data-tour="view"
        style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'inherit' }}
      >
        <div
          style={{
            display: 'flex',
            borderRadius: 5,
            overflow: 'hidden',
            border: '1px solid var(--border-bright)',
          }}
        >
          {['Nominal', 'Real'].map((opt) => {
            const active = realTerms ? opt === 'Real' : opt === 'Nominal';
            return (
              <button
                key={opt}
                onClick={() => setRealTerms(opt === 'Real')}
                style={{
                  padding: '4px 12px',
                  background: active ? 'var(--accent-gold)' : 'transparent',
                  color: active ? 'var(--accent-gold-text)' : 'var(--text-muted)',
                  border: 'none',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 10,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  transition: 'all 0.15s',
                }}
              >
                {opt}
              </button>
            );
          })}
        </div>
        <HelpTip
          title="Linear vs log scale"
          text="Linear: y-axis uses a linear scale — equal distances represent equal pound amounts. Log: y-axis uses a logarithmic scale — equal distances represent equal percentage growth, making early portfolio growth more visible."
        />
        <div
          style={{
            display: 'flex',
            borderRadius: 5,
            overflow: 'hidden',
            border: '1px solid var(--border-bright)',
          }}
        >
          {['Lin', 'Log'].map((opt) => {
            const active = logScale ? opt === 'Log' : opt === 'Lin';
            return (
              <button
                key={opt}
                onClick={() => setLogScale(opt === 'Log')}
                style={{
                  padding: '4px 12px',
                  background: active ? 'var(--accent-gold)' : 'transparent',
                  color: active ? 'var(--accent-gold-text)' : 'var(--text-muted)',
                  border: 'none',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 10,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  transition: 'all 0.15s',
                }}
              >
                {opt}
              </button>
            );
          })}
        </div>
        <HelpTip
          title="All balances vs available funds"
          text="All balances: the chart shows your whole pot — pension + ISA + GIA — at every age. Available funds: shows only money you could actually spend at that age. Your defined-contribution pension is excluded before your pension access age (set in each person’s Pension tab), because it's locked until then; ISA and GIA count throughout.

Two other age gates matter for what you can actually rely on, both marked on the chart:
• State pension — this is age-gated income, not a spendable balance, so it doesn't appear in either view. It only starts at your state pension age, and from then on it reduces how much you draw from your pots. Before that age you're on your own funds.
• Windfalls — any you've added arrive at a set age. A future windfall isn't part of your funds until it lands (the balance simply steps up at that age), so it can't help with a shortfall before then.

Use Available funds to see whether an early-retirement plan can bridge the gap until the pension unlocks and these other sources kick in — the total-balance view can look healthy while your spendable money has run out."
        />
        <div
          style={{
            display: 'flex',
            borderRadius: 5,
            overflow: 'hidden',
            border: '1px solid var(--border-bright)',
          }}
        >
          {[
            { label: 'All', value: 'all' },
            { label: 'Available', value: 'available' },
          ].map(({ label, value }) => {
            const active = fundsView === value;
            return (
              <button
                key={value}
                onClick={() => setFundsView(value)}
                style={{
                  padding: '4px 12px',
                  background: active ? 'var(--accent-gold)' : 'transparent',
                  color: active ? 'var(--accent-gold-text)' : 'var(--text-muted)',
                  border: 'none',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 10,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  transition: 'all 0.15s',
                  whiteSpace: 'nowrap',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
  const actionButtons = (
    <>
      {/* Undo / Redo */}
      <div style={{ display: 'flex', gap: 8 }}>
        {[
          {
            label: '↶ Undo',
            title: 'Undo (Ctrl/Cmd+Z)',
            handler: undo,
            enabled: canUndo,
          },
          {
            label: 'Redo ↷',
            title: 'Redo (Ctrl/Cmd+Shift+Z)',
            handler: redo,
            enabled: canRedo,
          },
        ].map(({ label, title, handler, enabled }) => (
          <button
            key={label}
            onClick={handler}
            disabled={!enabled}
            title={title}
            style={{
              flex: 1,
              padding: '7px 4px',
              background: 'transparent',
              border: '1px solid var(--border-bright)',
              borderRadius: 6,
              color: enabled ? 'var(--text-secondary)' : 'var(--text-muted)',
              opacity: enabled ? 1 : 0.4,
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              cursor: enabled ? 'pointer' : 'default',
              letterSpacing: '0.04em',
              transition: 'all 0.15s',
            }}
            onMouseOver={(e) => {
              if (enabled) {
                e.currentTarget.style.borderColor = 'var(--accent-gold)';
                e.currentTarget.style.color = 'var(--accent-gold)';
              }
            }}
            onMouseOut={(e) => {
              e.currentTarget.style.borderColor = 'var(--border-bright)';
              e.currentTarget.style.color = enabled ? 'var(--text-secondary)' : 'var(--text-muted)';
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {/* Copy / Paste JSON */}
      <div style={{ display: 'flex', gap: 8 }}>
        {[
          {
            label: 'Copy JSON',
            title:
              'Copy all current parameters to the clipboard as JSON, to save or share this scenario',
            msg: copyMsg,
            handler: handleCopy,
          },
          {
            label: 'Paste JSON',
            title: 'Replace all parameters with a scenario JSON from the clipboard',
            msg: pasteMsg,
            handler: handlePaste,
          },
        ].map(({ label, title, msg, handler }) => {
          const isError = msg === 'Failed' || msg === 'Invalid JSON';
          return (
            <button
              key={label}
              title={title}
              onClick={handler}
              style={{
                flex: 1,
                padding: '7px 4px',
                background: 'transparent',
                border: `1px solid ${msg ? (isError ? 'rgba(244,63,94,0.5)' : 'rgba(52,211,153,0.5)') : 'var(--border-bright)'}`,
                borderRadius: 6,
                color: msg ? (isError ? '#f87171' : '#34d399') : 'var(--text-secondary)',
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                cursor: 'pointer',
                letterSpacing: '0.04em',
                transition: 'all 0.15s',
              }}
              onMouseOver={(e) => {
                if (!msg) {
                  e.currentTarget.style.borderColor = 'var(--accent-gold)';
                  e.currentTarget.style.color = 'var(--accent-gold)';
                }
              }}
              onMouseOut={(e) => {
                if (!msg) {
                  e.currentTarget.style.borderColor = 'var(--border-bright)';
                  e.currentTarget.style.color = 'var(--text-secondary)';
                }
              }}
            >
              {msg ?? label}
            </button>
          );
        })}
      </div>
      {/* Reset */}
      <button
        title="Reset every parameter back to its default value"
        onClick={() => {
          replaceP(DEFAULTS);
          setEditScope('self');
          setTabByGroup(FIRST_TABS);
        }}
        style={{
          width: '100%',
          padding: '7px',
          background: 'transparent',
          border: '1px solid var(--border-bright)',
          borderRadius: 6,
          color: 'var(--text-secondary)',
          fontFamily: 'var(--font-body)',
          fontSize: 12,
          cursor: 'pointer',
          letterSpacing: '0.05em',
          transition: 'all 0.15s',
        }}
        onMouseOver={(e) => {
          e.target.style.borderColor = 'var(--accent-gold)';
          e.target.style.color = 'var(--accent-gold)';
        }}
        onMouseOut={(e) => {
          e.target.style.borderColor = 'var(--border-bright)';
          e.target.style.color = 'var(--text-secondary)';
        }}
      >
        Reset to Defaults
      </button>
    </>
  );
  const tabContent = (
    <>
      <TabContent
        tab={shownTab}
        p={scope === 'partner' ? pv : p}
        set={scope === 'partner' ? setPv : set}
        setMany={setMany}
        couple={hasPartner}
        goTo={goTo}
        derived={derivedSavings}
        topUp={scope === 'partner' ? partnerTopUpInfo : topUpInfo}
        annuity={summary?.annuity ?? null}
        dbSummary={
          scope === 'partner'
            ? (summary?.people?.[1]?.dbPensions ?? [])
            : (summary?.dbPensions ?? [])
        }
      />
    </>
  );
  const errorBanner = (
    <>
      {/* Error banner */}
      {error && (
        <div
          style={{
            background: 'rgba(244,63,94,0.08)',
            border: '1px solid rgba(244,63,94,0.5)',
            borderRadius: 8,
            padding: '10px 16px',
            marginBottom: 20,
            color: '#f87171',
            fontSize: 12,
            fontFamily: 'var(--font-mono)',
          }}
        >
          ⚠ {error}
        </div>
      )}
    </>
  );
  const statCards = (
    <>
      {/* "Just me": what the figures are */}
      {justMe && (
        <div
          style={{
            background: 'var(--bg-card)',
            border: '1px solid var(--border-bright)',
            borderLeft: '3px solid var(--accent-gold)',
            borderRadius: 8,
            padding: '10px 14px',
            marginBottom: 16,
            color: 'var(--text-secondary)',
            fontSize: 12,
            lineHeight: 1.5,
            fontFamily: 'var(--font-body)',
          }}
        >
          <strong style={{ color: 'var(--text-primary)' }}>Just me:</strong> where you&apos;d stand
          on your own, for example if you split up — your own pay, pensions and savings,{' '}
          {p.yourSharePct}% of the mortgage, other debts and one-off events, and living costs and
          retirement spending at {p.survivorSpendingPct}% of the household&apos;s (living alone
          costs more than half). Change these in Household › Couple; your inputs stay as they are.
        </div>
      )}
      {/* Stat cards */}
      {displaySummary &&
        (() => {
          // "≈ after tax" line for a figure that includes the row's pension
          // balance (see PENSION_AFTER_TAX_HELP); hidden when there's no pension.
          const afterTaxNote = (total, row, suffix) =>
            row && row.pension > 0 ? `≈ ${fmtGBPLarge(total - row.pensionTax)} ${suffix}` : null;
          return (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: mobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
                gap: 12,
                marginBottom: 22,
              }}
            >
              <StatCard
                label="Net Worth at Retirement"
                value={fmtGBPLarge(retNetWorth)}
                color="var(--accent-gold)"
                subtitle={
                  couple
                    ? `Both retired · you ${retYearEndRow?.age ?? p.retirementAge} · year-end${realTerms ? " · today's £" : ''}`
                    : `Age ${p.retirementAge} · year-end${realTerms ? " · today's £" : ''}`
                }
                note={afterTaxNote(retNetWorth, retYearEndRow, 'with pension after tax')}
                help={
                  "Pension + ISA + GIA balances at the end of your first retirement year, minus any outstanding debts. Matches the chart value at that age. Property equity is deliberately excluded, even though the mortgage liability is counted: the mortgage is a contractual cash-flow commitment that must be serviced regardless of house prices, whereas home equity is illiquid, costly to access, and shouldn't silently prop up a retirement plan. If a plan only works by selling or borrowing against your home, this tool is designed to show that as a shortfall rather than hide it. Defined benefit pensions and other illiquid assets are also excluded.\n\n" +
                  PENSION_AFTER_TAX_HELP
                }
              />
              <StatCard
                label="Pension Pot"
                value={fmtGBPLarge(
                  retYearEndRow ? retYearEndRow.pension : displaySummary.pensionPot
                )}
                color="#4f8ef7"
                subtitle={(() => {
                  const people = retYearEndRow?._detail?.people;
                  if (couple && people) {
                    // Each partner's share of the (displayed) pension total.
                    const [a, b] = people.map((q) => q.pension?.closingBalance ?? 0);
                    const total = retYearEndRow.pension;
                    const share = a + b > 0 ? a / (a + b) : 0.5;
                    return `You: ${fmtGBPLarge(total * share)} · Partner: ${fmtGBPLarge(total * (1 - share))}`;
                  }
                  return `ISA: ${fmtGBPLarge(retYearEndRow ? retYearEndRow.isa : displaySummary.isaBalance)} · GIA: ${fmtGBPLarge(retYearEndRow ? retYearEndRow.gia : displaySummary.giaBalance)}`;
                })()}
                note={
                  retYearEndRow
                    ? afterTaxNote(retYearEndRow.pension, retYearEndRow, 'after income tax')
                    : null
                }
                help={
                  'Your defined contribution pension pot at the end of your first retirement year, after PCLS distribution (if taken), one year of drawdown, and one year of investment growth. Matches the chart value at that age.\n\n' +
                  PENSION_AFTER_TAX_HELP
                }
              />
              <StatCard
                label={
                  firstShortfall
                    ? 'Shortfall from Age'
                    : lastRetRow
                      ? `Wealth at Age ${horizonAge}`
                      : 'Total Debt'
                }
                value={
                  firstShortfall
                    ? `${firstShortfall.age}`
                    : lastRetRow
                      ? fmtGBPLarge(lastRetRow.pension + lastRetRow.isa + lastRetRow.gia)
                      : displaySummary.totalDebt > 0
                        ? `-${fmtGBPLarge(displaySummary.totalDebt)}`
                        : 'Debt-free'
                }
                color={firstShortfall ? '#f43f5e' : '#34d399'}
                subtitle={
                  firstShortfall
                    ? `Target: ${fmtGBP(pr.targetNetExpenses)}/yr · pots exhausted`
                    : lastRetRow
                      ? `Pension: ${fmtGBPLarge(lastRetRow.pension)} · ISA: ${fmtGBPLarge(lastRetRow.isa)}`
                      : displaySummary.totalDebt > 0
                        ? 'at retirement'
                        : 'at retirement'
                }
                note={
                  !firstShortfall && lastRetRow
                    ? afterTaxNote(
                        lastRetRow.pension + lastRetRow.isa + lastRetRow.gia,
                        lastRetRow,
                        'with pension after tax'
                      )
                    : null
                }
                help={
                  firstShortfall
                    ? `Your pots run out at this age — combined pension, ISA, and GIA can no longer cover the inflation-adjusted target spending of ${fmtGBP(pr.targetNetExpenses)}/yr. Consider increasing savings, reducing target expenses, or retiring later.`
                    : lastRetRow
                      ? `Combined pension + ISA + GIA balance at age ${horizonAge}, after funding all retirement spending. Property equity and other illiquid assets are deliberately not included — the projection never draws on your home, so any shortfall is shown honestly rather than backfilled by assumed downsizing or equity release.\n\n${PENSION_AFTER_TAX_HELP} What your heirs would pay on a pension left unspent depends on their own circumstances.`
                      : 'Total outstanding debt (mortgage + unsecured + student loan) at retirement.'
                }
              />
              {couple && partnerSummary ? (
                (() => {
                  // Each state pension in the money of the year it starts (or today's £).
                  const realAt = (amount, start, age) =>
                    realTerms
                      ? amount * Math.pow(1 / (1 + inflRate), Math.max(0, start - age))
                      : amount;
                  const you = displaySummary.projectedStatePension;
                  const youStart = displaySummary.statePensionStartAge;
                  const partner = realAt(
                    partnerSummary.projectedStatePension,
                    partnerSummary.statePensionStartAge,
                    p.partner.currentAge
                  );
                  const paid = [
                    ...(summary?.dbPensions ?? []),
                    ...(partnerSummary.dbPensions ?? []),
                  ].filter((d) => d.startAge !== null);
                  const db = paid.reduce((sum, d) => sum + d.pensionAtStartReal, 0);
                  return (
                    <StatCard
                      label="State Pensions"
                      value={
                        you + partner > 0 ? `${fmtGBPLarge(you + partner)}/yr` : 'Not eligible'
                      }
                      color={you + partner > 0 ? '#a78bfa' : 'var(--text-muted)'}
                      subtitle={`You ${fmtGBPLarge(you)} from ${youStart} · Partner ${fmtGBPLarge(partner)} from ${partnerSummary.statePensionStartAge}`}
                      note={db > 0 ? `+ DB ${fmtGBPLarge(db)}/yr between you (today's £)` : null}
                      help="Your two state pensions, each from its own start age (shown at your own ages), based on each of your National Insurance records. A new state pension can't generally be inherited, so the survivor keeps only their own. Any defined benefit pensions are shown below, in today's money."
                    />
                  );
                })()
              ) : (
                <StatCard
                  label="State Pension"
                  value={
                    displaySummary.projectedStatePension > 0
                      ? `${fmtGBPLarge(displaySummary.projectedStatePension)}/yr`
                      : 'Not eligible'
                  }
                  color={displaySummary.projectedStatePension > 0 ? '#a78bfa' : 'var(--text-muted)'}
                  subtitle={(() => {
                    const niShown =
                      displaySummary.niYearsWithTopUp ?? displaySummary.niYearsAccrued;
                    const bought = displaySummary.class3YearsBought ?? 0;
                    const niLabel = `${niShown} NI yrs${bought > 0 ? ` (incl. ${bought} Class 3)` : ''}`;
                    const startAge =
                      displaySummary.statePensionStartAge ?? displaySummary.statePensionAge;
                    if (displaySummary.projectedStatePension > 0) {
                      return displaySummary.statePensionEligibleAtRetirement
                        ? `From age ${startAge} · ${niLabel}`
                        : `Starts age ${startAge} · ${niLabel}`;
                    }
                    return `Only ${niShown} qualifying NI yrs — need 10`;
                  })()}
                  note={(() => {
                    // Defined benefit pensions paid within the projection, in today's money.
                    const paid = (displaySummary.dbPensions ?? []).filter(
                      (d) => d.startAge !== null
                    );
                    if (paid.length === 0) return null;
                    const total = paid.reduce((sum, d) => sum + d.pensionAtStartReal, 0);
                    const from = Math.min(...paid.map((d) => d.startAge));
                    return `+ DB ${fmtGBPLarge(total)}/yr (today's £) from ${from}`;
                  })()}
                  help="Your projected state pension, based on total NI qualifying years accrued by retirement (plus any voluntary Class 3 years bought via the top-up toggle). This is a real government entitlement (inflation-linked via triple lock), not an investment return. It offsets retirement expenses before drawing from personal pots. Any defined benefit pensions are shown below it, in today's money from when each starts; like the state pension, they're guaranteed income counted before your pots are drawn."
                />
              )}
            </div>
          );
        })()}
    </>
  );
  const chartSwitcher = (
    <>
      <div
        data-tour="chart-switcher"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          alignSelf: 'center',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            background: 'var(--bg-input)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            overflow: 'hidden',
          }}
        >
          {[
            { key: 'det', label: 'Deterministic' },
            { key: 'mc', label: 'Monte Carlo' },
          ].map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setChartTab(key)}
              style={{
                padding: '4px 12px',
                background: chartTab === key ? 'var(--accent-gold)' : 'transparent',
                border: 'none',
                color: chartTab === key ? 'var(--accent-gold-text)' : 'var(--text-secondary)',
                fontFamily: 'var(--font-mono)',
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: '0.06em',
                cursor: 'pointer',
                transition: 'all 0.15s',
                whiteSpace: 'nowrap',
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <HelpTip
          title="Deterministic vs Monte Carlo"
          text={
            'Deterministic: one fixed projection using the exact rates you set under Assumptions. Useful for understanding how the plan works and stress-testing specific assumptions. Because it uses a single unchanging set of assumptions, it is inherently optimistic — there is no mechanism for things to go wrong beyond what you explicitly model.\n\n' +
            'Monte Carlo: runs hundreds of simulations, each with a different random sequence of market returns and economic conditions. The fan chart shows the spread of outcomes — the wide band is the 10th–90th percentile range, the narrow band is 25th–75th, and the centre line is the median. The simulation is calibrated so the median trial tracks the deterministic projection — your return rate sliders represent full-cycle expected returns, already inclusive of bear markets. The fan shows what happens when bad years cluster unluckily (p10) or conditions are unusually favourable (p90).\n\n' +
            'Use Monte Carlo to understand retirement risk — specifically, whether your plan survives bad luck, not just average conditions.'
          }
        />
      </div>
    </>
  );
  const chartRightControls = (
    <>
      {chartTab === 'det' && (
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 3,
            fontFamily: 'var(--font-mono)',
            fontSize: 10,
            color: 'var(--text-muted)',
            whiteSpace: 'nowrap',
            letterSpacing: '0.04em',
          }}
        >
          4% rule: {fmtGBPLarge(fourPctTarget)}
          <HelpTip
            title="4% rule"
            text={
              'The 4% rule is a retirement planning heuristic: if you withdraw 4% of your portfolio in year one and adjust for inflation each year, historical data suggests the portfolio survives a 30-year retirement. This implies you need 25× your annual spending saved (1 ÷ 0.04 = 25).\n\n' +
              'This line shows that target in ' +
              (realTerms ? "today's money." : 'nominal terms at your retirement date.') +
              '\n\nWhy the model may differ:\n' +
              '• The model uses year-by-year drawdown with actual tax calculations, so it draws less gross from the pension when income is within the personal allowance.\n' +
              '• State pension income offsets spending needs, reducing how much the portfolio must provide — the 4% rule ignores guaranteed income sources.\n' +
              '• The model sequences across ISA, GIA, and pension in a tax-efficient order, whereas the 4% rule assumes a single undifferentiated pot.\n' +
              '• The 4% rule was calibrated on a 30-year horizon. Longer retirements (e.g. retiring at 55 to age 95) may require a lower safe withdrawal rate of 3–3.5%.'
            }
          />
        </span>
      )}
      {!mobile && solvencyReadout}
      {chartTab === 'mc' && (
        <HelpTip
          title="Monte Carlo results"
          text={
            `${mcResults ? mcResults.trialCount : 0} trials shown. Each trial varies investment returns (market factor) and inflation / BoE / wage growth (macro factor) using correlated random shocks.\n\n` +
            'Solvent for life: the chance you never run out of money while still alive — the complement of the lifetime probability of ruin. Each trial that runs dry is weighted by the probability you live to see it (from ONS life tables for your sex and year of birth, set in each person’s Personal tab), so dying with money left counts as success. Set high enough that the age horizon reaches ~100 for this to be meaningful.\n\n' +
            'Running dry means being unable to meet your target spending — including the bridge years before your pension access age, when a locked pension you cannot yet touch does not count as available. Early access penalties are not modelled.\n\n' +
            'The "to age N" figure is the simpler fixed-horizon view: the fraction of trials solvent all the way to the model horizon, ignoring survival. It is always the more pessimistic of the two.\n\n' +
            'Bands show the 10th–90th percentile range (faint) and 25th–75th range (stronger). Lines show the 5 key percentiles. ' +
            (couple
              ? 'The dotted curve, P(at least one alive), is the probability that at least one of you is still alive at each of your ages.\n\n'
              : 'The dotted curve is the probability of still being alive at each age.\n\n') +
            'Click and hold on a data point to isolate the single trial closest to that percentile at that age. Shortfall labels (▼ with age) show when each percentile path runs out of money.'
          }
        />
      )}
    </>
  );
  const hiddenShortfallPrompt = (
    <>
      {/* Prompt: shortfall hidden by the all-balances view (locked pension) */}
      {fundsView === 'all' && availableHiddenShortfall && (
        <div
          style={{
            margin: '0 16px 12px',
            padding: '9px 12px',
            borderRadius: 7,
            border: '1px solid rgba(244,63,94,0.4)',
            background: 'rgba(244,63,94,0.08)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              fontSize: 12,
              color: 'var(--text-secondary)',
              fontFamily: 'var(--font-body)',
              lineHeight: 1.5,
              flex: 1,
              minWidth: 200,
            }}
          >
            {chartTab === 'mc' ? (
              <>
                <strong style={{ color: '#f87171' }}>
                  Spendable money runs out early in some trials.
                </strong>{' '}
                In about {fmtPct((mcResults?.solvency?.ruinBeforeAccessProb ?? 0) * 100)} of trials
                a shortfall happens before your pension access age ({p.pensionAccessAge}
                ), while the locked pension keeps the total balance above zero — so those paths can
                look solvent here when they aren&apos;t.
              </>
            ) : (
              <>
                <strong style={{ color: '#f87171' }}>Spendable money runs out early.</strong> A
                shortfall happens before your pension access age ({p.pensionAccessAge}), while the
                locked pension keeps the total balance above zero — so this view looks solvent when
                it isn&apos;t.
              </>
            )}
          </span>
          <button
            onClick={() => setFundsView('available')}
            style={{
              padding: '5px 12px',
              background: 'transparent',
              border: '1px solid rgba(244,63,94,0.6)',
              borderRadius: 6,
              color: '#f87171',
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: '0.04em',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Show available funds
          </button>
        </div>
      )}
    </>
  );
  const mcChart = (
    <>
      {mcResults ? (
        <FanChart
          percentileData={
            fundsView === 'available' ? mcResults.availablePercentileData : mcResults.percentileData
          }
          portfolioMatrix={mcResults.portfolioMatrix}
          allPotData={mcResults.allPotData}
          potSeries={series}
          repPaths={mcResults.repPaths}
          realTerms={realTerms}
          inflRate={inflRate}
          currentAge={p.currentAge}
          retirementAge={p.retirementAge}
          statePensionAge={p.statePensionAge}
          pensionAccessAge={p.pensionAccessAge}
          onHoverRow={(row) => hoverStore.set(row ?? null)}
          fourPctTarget={fourPctTarget}
          showDetails={true}
          colorMode={colorMode}
          logScale={logScale}
          eventMarkers={eventMarkers}
          annuityAge={annuityChartAge}
          dbPensionAges={dbChartAges}
          extraLines={coupleLinesMc}
          retirementIsTarget={p.flexibleRetirement}
          survivalSeries={mcResults.solvency?.survival}
          survivalLabel={couple ? (mobile ? 'P(≥1 alive)' : 'P(at least one alive)') : 'P(alive)'}
          shortfallMarkers={mcResults.solvency?.shortfallMarkers}
          shortfallAges={mcResults.shortfallAges}
          fundsView={fundsView}
          compact={mobile}
          onSelectRow={mobile ? selectDetail : null}
          height={chartHeight}
        />
      ) : mcPending ? (
        <div
          style={{
            height: chartHeight,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
            fontSize: 13,
            fontFamily: 'var(--font-mono)',
          }}
        >
          Computing {p.mcTrials} trials…
        </div>
      ) : (
        <div
          style={{
            height: chartHeight,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
            fontSize: 13,
          }}
        >
          No results — check inputs
        </div>
      )}
    </>
  );
  const mcExtras = (
    <>
      {/* Couple mode: random deaths */}
      {mcResults?.solvency?.couple && (
        <div
          style={{
            margin: '12px 16px 0',
            padding: '10px 13px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--bg-card)',
            color: 'var(--text-secondary)',
            fontSize: 11,
            fontFamily: 'var(--font-body)',
            lineHeight: 1.5,
          }}
        >
          Each trial draws a death age for each of you from the ONS life tables. One of you dies
          within the plan in {fmtPct(mcResults.solvency.couple.deathInPlanProb * 100)} of trials;
          the survivor runs short in {fmtPct(mcResults.solvency.couple.survivorShortfallProb * 100)}
          . Solvent for life counts a shortfall only while one of you is alive.
        </div>
      )}
      {/* Flexible-retirement postponement summary */}
      {mcResults?.retirement?.flexible && (
        <div
          style={{
            margin: '12px 16px 0',
            padding: '10px 13px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--bg-card)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 8,
              flexWrap: 'wrap',
              marginBottom: mcResults.retirement.fractionDelayed > 0 ? 8 : 0,
            }}
          >
            <span
              style={{
                fontSize: 10,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: 'var(--text-muted)',
                fontFamily: 'var(--font-mono)',
              }}
            >
              Flexible retirement
            </span>
            {mcResults.retirement.fractionDelayed > 0 ? (
              <span
                style={{
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  fontFamily: 'var(--font-body)',
                  lineHeight: 1.5,
                }}
              >
                Postponed past age {mcResults.retirement.nominalAge} in{' '}
                <strong style={{ color: 'var(--accent-gold)' }}>
                  {fmtPct(mcResults.retirement.fractionDelayed * 100)}
                </strong>{' '}
                of trials · median retirement age{' '}
                <strong style={{ color: 'var(--text-primary)' }}>
                  {Math.round(mcResults.retirement.medianAge)}
                </strong>{' '}
                · latest-retiring 10% to {Math.round(mcResults.retirement.p90Age)}+ (up to{' '}
                {mcResults.retirement.latestAge})
              </span>
            ) : (
              <span
                style={{
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  fontFamily: 'var(--font-body)',
                  lineHeight: 1.5,
                }}
              >
                No trials needed to postpone — every trial could retire on time at age{' '}
                {mcResults.retirement.nominalAge}.
              </span>
            )}
          </div>
          {mcResults.retirement.fractionDelayed > 0 && (
            <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
              {mcResults.retirement.distribution.map((d) => {
                const delayed = d.age > mcResults.retirement.nominalAge;
                return (
                  <span
                    key={d.age}
                    title={`${d.count} trial${d.count === 1 ? '' : 's'}`}
                    style={{
                      fontSize: 10,
                      fontFamily: 'var(--font-mono)',
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: delayed ? 'rgba(212,175,55,0.12)' : 'var(--bg-input)',
                      color: delayed ? 'var(--accent-gold)' : 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {d.age}: {fmtPct(d.fraction * 100)}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
      {/* Annuity summary: essentials security + coverage across trials */}
      {mcResults?.annuity?.active && (
        <div
          style={{
            margin: '12px 16px 0',
            padding: '10px 13px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--bg-card)',
            display: 'flex',
            alignItems: 'baseline',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              fontSize: 10,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: 'var(--text-muted)',
              fontFamily: 'var(--font-mono)',
            }}
          >
            Annuity
          </span>
          <span
            style={{
              fontSize: 12,
              color: 'var(--text-secondary)',
              fontFamily: 'var(--font-body)',
              lineHeight: 1.5,
            }}
          >
            {mcResults.solvency.essentialSecuredForLife != null && (
              <>
                Essentials ({fmtGBP(mcResults.solvency.essentialFloorReal)}/yr) secured for life:{' '}
                <strong style={{ color: '#a78bfa' }}>
                  {fmtPct(mcResults.solvency.essentialSecuredForLife * 100)}
                </strong>{' '}
                (to age {p.maxAge}: {fmtPct(mcResults.solvency.essentialSecuredToHorizon * 100)})
                ·{' '}
              </>
            )}
            {mcResults.annuity.fractionNotNeeded >= 0.999 ? (
              'not needed — the state pension already covers your essentials'
            ) : (
              <>
                target income fully bought in {fmtPct(mcResults.annuity.fractionFullyCovered * 100)}{' '}
                of trials
                {mcResults.annuity.p10Coverage < 0.999 &&
                  ` (worst 10%: ${fmtPct(mcResults.annuity.p10Coverage * 100)} of it)`}
              </>
            )}
          </span>
        </div>
      )}
      {/* Spending-guardrails summary + fan */}
      {mcResults?.spending?.active && (
        <div
          style={{
            margin: '12px 16px 0',
            padding: '10px 13px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--bg-card)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 8,
              flexWrap: 'wrap',
              marginBottom: 8,
            }}
          >
            <span
              style={{
                fontSize: 10,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: 'var(--text-muted)',
                fontFamily: 'var(--font-mono)',
              }}
            >
              Spending guardrails
            </span>
            {mcResults.spending.fractionEverCut > 0 ? (
              <span
                style={{
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  fontFamily: 'var(--font-body)',
                  lineHeight: 1.5,
                }}
              >
                Spending trimmed below target in{' '}
                <strong style={{ color: 'var(--accent-gold)' }}>
                  {fmtPct(mcResults.spending.fractionEverCut * 100)}
                </strong>{' '}
                of trials · worst 10% cut to{' '}
                <strong style={{ color: 'var(--text-primary)' }}>
                  {fmtPct(mcResults.spending.worstLowestPctOfTarget * 100)}
                </strong>{' '}
                of target · reached the floor in {fmtPct(mcResults.spending.fractionHitFloor * 100)}
                {mcResults.spending.ceilingPct > 100 &&
                  ` · raised above target in ${fmtPct(mcResults.spending.fractionAboveTarget * 100)}`}
              </span>
            ) : (
              <span
                style={{
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  fontFamily: 'var(--font-body)',
                  lineHeight: 1.5,
                }}
              >
                No trial needed to trim spending — the target held in every trial.
              </span>
            )}
          </div>
          {mcResults.spending.percentileData.length > 1 && (
            <>
              <SpendingFan
                data={mcResults.spending.percentileData}
                target={mcResults.spending.target}
                floor={mcResults.spending.floor}
                ceilingPct={mcResults.spending.ceilingPct}
                mobile={mobile}
              />
              <div
                style={{
                  fontSize: 10,
                  color: 'var(--text-muted)',
                  fontFamily: 'var(--font-mono)',
                  marginTop: 2,
                }}
              >
                Guardrail-adjusted spending, today&apos;s £ · band p10–p90, line median
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
  const detChart = (
    <>
      {/* ── Deterministic tab ── */}
      {chartTab === 'det' &&
        (chartData.length > 0 ? (
          <FanChart
            deterministicData={chartData}
            potSeries={series}
            realTerms={realTerms}
            inflRate={inflRate}
            currentAge={p.currentAge}
            retirementAge={p.retirementAge}
            statePensionAge={p.statePensionAge}
            pensionAccessAge={p.pensionAccessAge}
            onHoverRow={(row) => hoverStore.set(row ?? null)}
            fourPctTarget={fourPctTarget}
            colorMode={colorMode}
            logScale={logScale}
            eventMarkers={eventMarkers}
            annuityAge={annuityChartAge}
            dbPensionAges={dbChartAges}
            extraLines={coupleLines}
            fundsView={fundsView}
            compact={mobile}
            onSelectRow={mobile ? selectDetail : null}
            height={chartHeight}
          />
        ) : (
          <div
            style={{
              height: chartHeight,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-muted)',
              fontSize: 13,
              fontFamily: 'var(--font-body)',
            }}
          >
            {error ? 'Fix the error above to see the projection.' : 'Calculating…'}
          </div>
        ))}
    </>
  );
  // ── "What if one of us dies?" (couple mode, deterministic chart) ───────────
  const whatIf = p.deathScenario;
  const deathAgeBounds = (who) =>
    who === 'self'
      ? [p.currentAge, horizonAge]
      : [p.partner.currentAge, horizonAge - partnerOffset];
  const setWhatIf = (patch) => {
    const next = { ...whatIf, ...patch };
    const [lo, hi] = deathAgeBounds(next.person);
    next.age = Math.min(hi, Math.max(lo, Math.round(next.age)));
    set('deathScenario')(next);
  };
  const potsOf = (row) =>
    (row?.pension?.closingBalance ?? 0) +
    (row?.inheritedPension?.closingBalance ?? 0) +
    (row?.isa?.closingBalance ?? 0) +
    (row?.gia?.closingBalance ?? 0);
  const realAtAge = (age) => (realTerms ? Math.pow(1 / (1 + inflRate), age - p.currentAge) : 1);
  const whatIfPanel =
    couple && chartTab === 'det' ? (
      <div
        style={{
          background: 'var(--bg-panel)',
          border: '1px solid var(--border)',
          borderRadius: 10,
          padding: mobile ? '12px 14px' : '14px 20px',
          margin: mobile ? '0 0 16px' : '16px 0 0',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: whatIf.enabled ? 14 : 6,
          }}
        >
          <span
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 16,
              color: 'var(--text-primary)',
            }}
          >
            What if one of us dies?
          </span>
          <div
            style={{
              display: 'flex',
              borderRadius: 5,
              overflow: 'hidden',
              border: '1px solid var(--border-bright)',
            }}
          >
            {['Off', 'On'].map((opt) => {
              const active = whatIf.enabled === (opt === 'On');
              return (
                <button
                  key={opt}
                  aria-pressed={active}
                  onClick={() => setWhatIf({ enabled: opt === 'On' })}
                  style={{
                    padding: '4px 12px',
                    background: active ? 'var(--accent-gold)' : 'transparent',
                    color: active ? 'var(--accent-gold-text)' : 'var(--text-muted)',
                    border: 'none',
                    cursor: 'pointer',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 10,
                    fontWeight: 600,
                  }}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        </div>
        {!whatIf.enabled ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5 }}>
            Show the survivor's plan if one of you dies at a chosen age: spending falls to{' '}
            {p.survivorSpendingPct}%, the deceased's pay, state pension and any annuity stop, and
            their savings and pensions pass to the survivor after any inheritance tax.
          </div>
        ) : (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: mobile ? '1fr' : '1fr 1fr',
                gap: mobile ? 0 : 24,
              }}
            >
              <Toggle
                label="Who dies"
                value={whatIf.person}
                optA={{ value: 'self', label: 'You' }}
                optB={{ value: 'partner', label: 'Partner' }}
                onChange={(v) => setWhatIf({ person: v })}
              />
              <Slider
                label={whatIf.person === 'self' ? 'At your age' : "At your partner's age"}
                value={whatIf.age}
                min={deathAgeBounds(whatIf.person)[0]}
                max={deathAgeBounds(whatIf.person)[1]}
                step={1}
                format={fmtAge}
                onChange={(v) => setWhatIf({ age: v })}
                allowInput
              />
            </div>
            {(() => {
              const survivorRows = chartData.map((d) => d._detail).filter(Boolean);
              const bothRows = baseline?.yearlyBreakdown ?? [];
              const end = (rows) => {
                const last = rows.at(-1);
                return last ? potsOf(last) * realAtAge(last.age) : 0;
              };
              const shortfallAge = (rows) => rows.find((r) => r.shortfall > 0)?.age ?? null;
              const estate = summary?.estates?.[0] ?? null;
              const cell = { fontFamily: 'var(--font-mono)', fontSize: 12, textAlign: 'right' };
              const head = { ...cell, color: 'var(--text-muted)', fontSize: 10 };
              const compare = [
                [
                  `Wealth at ${horizonAge}`,
                  fmtGBPLarge(end(bothRows)),
                  fmtGBPLarge(end(survivorRows)),
                ],
                [
                  'Money runs short',
                  shortfallAge(bothRows) ? `age ${shortfallAge(bothRows)}` : 'never',
                  shortfallAge(survivorRows) ? `age ${shortfallAge(survivorRows)}` : 'never',
                ],
              ];
              return (
                <>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1.4fr 1fr 1fr',
                      gap: '6px 12px',
                      alignItems: 'baseline',
                      margin: '4px 0 12px',
                    }}
                  >
                    <span />
                    <span style={head}>BOTH ALIVE</span>
                    <span style={head}>SURVIVOR'S PLAN</span>
                    {compare.map(([label, a, b]) => (
                      <Fragment key={label}>
                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {label}
                        </span>
                        <span style={cell}>{a}</span>
                        <span style={{ ...cell, color: 'var(--accent-gold)' }}>{b}</span>
                      </Fragment>
                    ))}
                  </div>
                  {estate ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <DetailLine
                        label={`Inheritance tax at the death (${estate.year})`}
                        value={
                          estate.inheritanceTax > 0
                            ? fmtGBP(estate.inheritanceTax)
                            : p.partnership === 'married'
                              ? 'None (spouse exemption)'
                              : 'None (under £325k)'
                        }
                        color={estate.inheritanceTax > 0 ? '#f43f5e' : undefined}
                      />
                      <DetailLine
                        label={`Pension passed on (${estate.inheritedPensionTaxFree ? 'tax-free to draw' : 'taxed as income'})`}
                        value={fmtGBP(estate.toSurvivor.pension)}
                        color="#4f8ef7"
                      />
                      <DetailLine
                        label={
                          p.partnership === 'married'
                            ? 'Savings passed on (ISA stays an ISA)'
                            : 'Savings passed on (ISA becomes cash)'
                        }
                        value={fmtGBP(estate.toSurvivor.isa + estate.toSurvivor.gia)}
                        color="#34d399"
                      />
                      {estate.toOthers.isa + estate.toOthers.gia > 0 && (
                        <DetailLine
                          label="Savings to relatives (no will)"
                          value={fmtGBP(estate.toOthers.isa + estate.toOthers.gia)}
                          color="#f43f5e"
                        />
                      )}
                      {estate.survivorDbPension > 0 && (
                        <DetailLine
                          label="DB survivor's pension"
                          value={`${fmtGBP(estate.survivorDbPension)}/yr`}
                          color="#2dd4bf"
                        />
                      )}
                      {estate.lifeCover?.paid > 0 && (
                        <DetailLine
                          label={
                            estate.lifeCover.toMortgage > 0
                              ? `Life cover & death-in-service (${fmtGBP(estate.lifeCover.toMortgage)} cleared the mortgage)`
                              : 'Life cover & death-in-service'
                          }
                          value={fmtGBP(estate.lifeCover.paid)}
                          color="#f472b6"
                        />
                      )}
                      {coverGap && (
                        <DetailLine
                          label="Cover gap (today's £)"
                          value={
                            coverGap.fundedWithoutExtra
                              ? 'None — fully funded'
                              : coverGap.exceedsMax
                                ? 'Over £20m'
                                : fmtGBP(coverGap.gap)
                          }
                          color={coverGap.fundedWithoutExtra ? '#34d399' : '#f43f5e'}
                          bold
                        />
                      )}
                      {coverGap && !coverGap.fundedWithoutExtra && (
                        <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                          More cover paid on this death that would keep the survivor's plan from
                          ever running short — on top of any cover above. Add a policy in the
                          Protection tab to see it close the gap.
                        </div>
                      )}
                      <div style={{ color: 'var(--text-muted)', fontSize: 11, marginTop: 6 }}>
                        Amounts in the money of the year of the death. Spending falls to{' '}
                        {p.survivorSpendingPct}% (Household › Couple).
                      </div>
                    </div>
                  ) : (
                    <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                      The death falls after the end of the plan.
                    </div>
                  )}
                </>
              );
            })()}
          </>
        )}
      </div>
    ) : null;

  const snapshotTable = (
    <>
      {/* Snapshot table — deterministic tab only */}
      {chartTab === 'det' && displayData.length > 0 && (
        <div
          style={{
            background: 'var(--bg-panel)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            marginTop: 18,
            overflow: 'hidden',
          }}
        >
          <div style={{ padding: '13px 20px', borderBottom: '1px solid var(--border)' }}>
            <span
              style={{
                fontSize: 11,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: 'var(--text-secondary)',
                fontWeight: 600,
                fontFamily: 'var(--font-body)',
              }}
            >
              Snapshot — every 5 years{realTerms ? ` · real terms (today's £)` : ''}
            </span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
              }}
            >
              <thead>
                <tr style={{ background: 'var(--bg-card)' }}>
                  {[
                    'Age',
                    'Pension (pre-tax)',
                    'ISA',
                    'GIA',
                    'Mortgage',
                    'Unsecured',
                    'Stud. Loan',
                    'Net Worth',
                    'Shortfall',
                  ].map((h) => (
                    <th
                      key={h}
                      style={{
                        padding: '9px 14px',
                        textAlign: h === 'Age' ? 'left' : 'right',
                        color: 'var(--text-muted)',
                        fontWeight: 500,
                        fontSize: 10,
                        letterSpacing: '0.08em',
                        textTransform: 'uppercase',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayData
                  .filter((d) => (d.age - p.currentAge) % 5 === 0 || d.age === p.retirementAge)
                  .map((d, i) => {
                    const isRetirement = d.age === p.retirementAge;
                    const isRetPhase = d.phase === 'retirement';
                    const netWorth =
                      d.pension + d.isa + d.gia + d.mortgage + d.unsecuredDebt + d.studentLoan;
                    return (
                      <tr
                        key={d.age}
                        style={{
                          background: isRetirement
                            ? 'rgba(232,184,75,0.05)'
                            : isRetPhase
                              ? 'rgba(79,142,247,0.03)'
                              : i % 2 === 0
                                ? 'transparent'
                                : 'var(--bg-card)',
                          borderLeft: isRetirement
                            ? '2px solid var(--accent-gold)'
                            : '2px solid transparent',
                        }}
                      >
                        <td
                          style={{
                            padding: '8px 14px',
                            color: isRetirement ? 'var(--accent-gold)' : 'var(--text-secondary)',
                          }}
                        >
                          {d.age}
                          {isRetirement ? ' ★' : ''}
                        </td>
                        <td style={{ padding: '8px 14px', textAlign: 'right', color: '#4f8ef7' }}>
                          {fmtGBPLarge(d.pension)}
                        </td>
                        <td style={{ padding: '8px 14px', textAlign: 'right', color: '#34d399' }}>
                          {fmtGBPLarge(d.isa)}
                        </td>
                        <td style={{ padding: '8px 14px', textAlign: 'right', color: '#e8b84b' }}>
                          {fmtGBPLarge(d.gia)}
                        </td>
                        <td
                          style={{
                            padding: '8px 14px',
                            textAlign: 'right',
                            color: d.mortgage < 0 ? '#f43f5e' : 'var(--text-muted)',
                          }}
                        >
                          {d.mortgage < 0 ? fmtGBPLarge(d.mortgage) : '—'}
                        </td>
                        <td
                          style={{
                            padding: '8px 14px',
                            textAlign: 'right',
                            color: d.unsecuredDebt < 0 ? '#fb923c' : 'var(--text-muted)',
                          }}
                        >
                          {d.unsecuredDebt < 0 ? fmtGBPLarge(d.unsecuredDebt) : '—'}
                        </td>
                        <td
                          style={{
                            padding: '8px 14px',
                            textAlign: 'right',
                            color: d.studentLoan < 0 ? '#a78bfa' : 'var(--text-muted)',
                          }}
                        >
                          {d.studentLoan < 0 ? fmtGBPLarge(d.studentLoan) : '—'}
                        </td>
                        <td
                          style={{
                            padding: '8px 14px',
                            textAlign: 'right',
                            color: netWorth >= 0 ? 'var(--text-primary)' : '#f43f5e',
                            fontWeight: 500,
                          }}
                        >
                          {fmtGBPLarge(netWorth)}
                        </td>
                        <td
                          style={{
                            padding: '8px 14px',
                            textAlign: 'right',
                            color: d.shortfall > 0 ? '#f43f5e' : 'var(--text-muted)',
                          }}
                        >
                          {d.shortfall > 0 ? fmtGBPLarge(d.shortfall) : isRetPhase ? '—' : ''}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );

  // ── Compact (phone) layout ──────────────────────────────────────────────────
  // The chart never leaves the screen: it sits beside the inputs in landscape
  // and is pinned above them in portrait, with only the inputs scrolling.
  // Everything else — view toggles, undo and scenario actions, the full result
  // cards, Monte Carlo readouts, the snapshot table and each year's detail —
  // is one tap away in a sheet.
  if (mobile) {
    const landscape = layout === 'landscape';
    return (
      <CompactContext.Provider value={true}>
        <div
          style={{
            height: viewportHeight,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <header
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 10px 6px 12px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--bg-panel)',
              flexShrink: 0,
            }}
          >
            {viewportWidth >= 440 && (
              <h1
                style={{
                  fontFamily: 'var(--font-display)',
                  fontSize: 16,
                  fontWeight: 700,
                  color: 'var(--text-primary)',
                  letterSpacing: '-0.02em',
                  whiteSpace: 'nowrap',
                }}
              >
                Savings Planner
              </h1>
            )}
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
              {chartSwitcher}
              <button
                data-tour="menu"
                onClick={() => setSheet('menu')}
                aria-label="View options, undo and scenario actions"
                style={compactIconButton}
              >
                ⋯
              </button>
            </div>
          </header>

          <CompactSummary
            items={summaryItems}
            onOpen={() => setSheet('results')}
            tag={justMe ? 'Just me' : null}
          />

          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: landscape ? 'row' : 'column',
            }}
          >
            {/* Chart pane — always in view */}
            <section
              data-tour="chart"
              style={{
                flex: landscape ? '1 1 58%' : '0 0 auto',
                minWidth: 0,
                padding: '6px 6px 4px 0',
                overflow: 'hidden',
              }}
            >
              {chartTab === 'mc' ? mcChart : detChart}
            </section>

            {/* Inputs pane — the only part that scrolls */}
            <section
              data-tour="settings"
              style={{
                flex: landscape ? '0 0 42%' : '1 1 auto',
                minWidth: 0,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                background: 'var(--bg-panel)',
                borderLeft: landscape ? '1px solid var(--border)' : 'none',
                borderTop: landscape ? 'none' : '1px solid var(--border)',
              }}
            >
              <ScopeSwitch scope={scope} onChange={setEditScope} couple={hasPartner} />
              <SectionPicker value={shownTab} onChange={setActiveTab} tabs={visibleTabs} />
              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 14px 6px' }}>
                {errorBanner}
                {tabContent}
              </div>
            </section>
          </div>

          {sheet === 'menu' && (
            <Sheet title="View & scenario" onClose={closeSheet}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                  marginBottom: 18,
                }}
              >
                {viewToggles}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
                {actionButtons}
              </div>
              <p
                style={{
                  color: 'var(--text-muted)',
                  fontSize: 11,
                  fontFamily: 'var(--font-mono)',
                  lineHeight: 1.6,
                  marginBottom: 10,
                }}
              >
                ⚠ Illustrative only — not financial advice. England, Wales &amp; Northern Ireland
                residents only.
              </p>
              <a
                href="https://github.com/sambloom92/savings-planner"
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  color: 'var(--text-muted)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  letterSpacing: '0.06em',
                }}
              >
                github.com/sambloom92/savings-planner
              </a>
              <div style={{ marginTop: 10 }}>
                <VersionButton
                  onClick={() => {
                    closeSheet();
                    openChangelog();
                  }}
                  unseen={versionUnseen}
                />
                <span style={{ margin: '0 10px', color: 'var(--text-muted)' }}>·</span>
                <RoadmapButton
                  onClick={() => {
                    closeSheet();
                    openRoadmap();
                  }}
                />
                <span style={{ margin: '0 10px', color: 'var(--text-muted)' }}>·</span>
                <TourButton onClick={startTour} />
              </div>
            </Sheet>
          )}
          {infoPanel && (
            <Sheet
              title={infoPanel === 'roadmap' ? 'Roadmap' : "What's new"}
              onClose={closeInfoPanel}
            >
              <InfoPanelContent tab={infoPanel} onTab={setInfoPanel} />
            </Sheet>
          )}

          {sheet === 'results' && (
            <Sheet title="Results" onClose={closeSheet}>
              {solvencyReadout && <div style={{ marginBottom: 14 }}>{solvencyReadout}</div>}
              {statCards}
              {hiddenShortfallPrompt}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                  marginBottom: 6,
                }}
              >
                {chartRightControls}
              </div>
              {chartTab === 'mc' && mcExtras}
              {whatIfPanel}
              {snapshotTable}
            </Sheet>
          )}

          {detailRow && (
            <Sheet
              title={
                detailRow.year != null
                  ? `Age ${detailRow.age} · ${detailRow.year}`
                  : `Age ${detailRow.age}`
              }
              onClose={closeDetail}
              modal={false}
              side={landscape ? 'right' : 'bottom'}
              maxHeight="55%"
            >
              <YearDetailPanel row={detailRow} mobile />
            </Sheet>
          )}
          {tour}
        </div>
      </CompactContext.Provider>
    );
  }

  // ── Desktop layout ──────────────────────────────────────────────────────────
  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* ── Header ── */}
      <header
        style={{
          padding: '14px 28px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          gap: 14,
          background: 'var(--bg-panel)',
          flexShrink: 0,
        }}
      >
        <h1
          style={{
            fontFamily: 'var(--font-display)',
            fontSize: 22,
            fontWeight: 700,
            color: 'var(--text-primary)',
            letterSpacing: '-0.02em',
          }}
        >
          Savings Planner
        </h1>
        <span
          style={{
            color: 'var(--accent-gold)',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            letterSpacing: '0.1em',
          }}
        >
          RETIREMENT SAVINGS PROJECTION DASHBOARD
        </span>
        <div
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          {viewToggles}
          <span
            style={{ color: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-mono)' }}
          >
            ⚠ Illustrative only — not financial advice. England, Wales &amp; Northern Ireland
            residents only.
          </span>
        </div>
      </header>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {/* ── Sidebar ── */}
        <aside
          data-tour="settings"
          style={{
            width: 310,
            flexShrink: 0,
            background: 'var(--bg-panel)',
            borderRight: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* You, Partner, Household or Assumptions */}
          <ScopeSwitch scope={scope} onChange={setEditScope} couple={hasPartner} />
          {/* Tab bar */}
          <div
            style={{
              display: 'grid',
              // Rows of four person tabs, or of three (Household, Assumptions).
              gridTemplateColumns: `repeat(${visibleTabs.length % 3 === 0 ? 3 : 4}, 1fr)`,
              borderBottom: '1px solid var(--border)',
              flexShrink: 0,
            }}
          >
            {visibleTabs.map((tab) => (
              <button
                key={tab}
                title={TAB_HELP[tab]}
                onClick={() => setActiveTab(tab)}
                style={{
                  padding: '9px 4px',
                  background: shownTab === tab ? 'var(--bg-card)' : 'transparent',
                  border: 'none',
                  borderBottom:
                    shownTab === tab ? '2px solid var(--accent-gold)' : '2px solid transparent',
                  color: shownTab === tab ? 'var(--accent-gold)' : 'var(--text-muted)',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-body)',
                  fontSize: 11,
                  fontWeight: shownTab === tab ? 600 : 400,
                  letterSpacing: '0.03em',
                  transition: 'all 0.15s',
                }}
              >
                {tab}
              </button>
            ))}
          </div>

          {/* Scrollable tab content */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '20px 20px 8px' }}>{tabContent}</div>

          {/* Footer actions */}
          <div
            data-tour="actions"
            style={{
              padding: '12px 20px',
              borderTop: '1px solid var(--border)',
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {actionButtons}
          </div>
        </aside>

        {/* ── Main content ── */}
        <main style={{ flex: 1, padding: '22px 28px', overflowY: 'auto', minWidth: 0 }}>
          {errorBanner}

          <div data-tour="results">{statCards}</div>

          {/* Chart */}
          <div
            data-tour="chart"
            style={{
              background: 'var(--bg-panel)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              padding: '20px 16px 12px 8px',
            }}
          >
            {/* ── Chart card header — 3-column layout keeps tab switcher stable ── */}
            <div
              style={{
                paddingLeft: 16,
                paddingRight: 8,
                marginBottom: 14,
                display: 'flex',
                alignItems: 'flex-start',
                gap: 12,
              }}
            >
              {/* Left: title + subtitle (flex:1 so it absorbs spare space) */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontSize: 17,
                    fontWeight: 600,
                    color: 'var(--text-primary)',
                    letterSpacing: '-0.01em',
                    marginBottom: 3,
                  }}
                >
                  {chartTab === 'mc' ? 'Monte Carlo Simulation' : 'Asset & Debt Balances by Age'}
                </h2>
                <p
                  style={{
                    color: 'var(--text-muted)',
                    fontSize: 12,
                    fontFamily: 'var(--font-body)',
                  }}
                >
                  {chartTab === 'mc' ? (
                    <>
                      {fundsView === 'available' ? 'Available funds' : 'Total portfolio'} ·{' '}
                      {p.mcTrials} trials ·{' '}
                      {realTerms
                        ? `Real terms (today's £, ${p.inflationPct}% inflation)`
                        : 'Nominal terms'}
                      {mcPending && (
                        <span style={{ color: 'var(--text-muted)' }}> · computing…</span>
                      )}
                    </>
                  ) : (
                    <>
                      {fundsView === 'available' ? 'Available funds' : 'Assets above axis'} · Debts
                      below ·{' '}
                      {realTerms
                        ? `Real terms (today's £, ${p.inflationPct}% inflation)`
                        : 'Nominal terms'}
                    </>
                  )}
                </p>
              </div>

              {/* Centre: tab switcher + tooltip — fixed, never moves */}
              {chartSwitcher}

              {/* Right: tab-specific controls (flex:1, right-aligned) */}
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'flex-end',
                  gap: 12,
                  alignSelf: 'center',
                }}
              >
                {chartRightControls}
              </div>
            </div>

            {hiddenShortfallPrompt}

            {/* ── Monte Carlo tab ── */}
            {chartTab === 'mc' && (
              <>
                {mcChart}
                {mcExtras}
              </>
            )}

            {detChart}

            <HoveredYearDetail store={hoverStore} />
          </div>

          {whatIfPanel}
          {snapshotTable}
        </main>
      </div>
      <footer
        style={{
          padding: '10px 28px',
          borderTop: '1px solid var(--border)',
          background: 'var(--bg-panel)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 18,
          flexShrink: 0,
        }}
      >
        <VersionButton onClick={openChangelog} unseen={versionUnseen} />
        <RoadmapButton onClick={openRoadmap} />
        <TourButton onClick={startTour} />
        <a
          href="https://github.com/sambloom92/savings-planner"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            color: 'var(--text-muted)',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            textDecoration: 'none',
            letterSpacing: '0.06em',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-secondary)')}
          onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
        >
          github.com/sambloom92/savings-planner
        </a>
      </footer>
      {infoPanel && !mobile && (
        <Dialog title={infoPanel === 'roadmap' ? 'Roadmap' : "What's new"} onClose={closeInfoPanel}>
          <InfoPanelContent tab={infoPanel} onTab={setInfoPanel} />
        </Dialog>
      )}
      {tour}
    </div>
  );
}
