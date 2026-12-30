/**
 * Itemised spending: living costs entered item by item instead of as totals.
 *
 * Each item has an amount (a month or a year, in today's money) and says:
 * - what it becomes in retirement: the same, a different amount, or nothing
 * - whether it's essential: essential spending (the guardrails' floor, and
 *   what an annuity can cover) is the retirement amount of the essential items
 * - with a partner, what it is while one of you has retired and the other
 *   works: the working amount, halfway, or the retirement amount
 *
 * The list sets the household's totals — living costs while working,
 * retirement spending and essential spending — so the rest of the app and
 * the engine work from those, as they do when you enter the totals yourself.
 */

// The Retirement Living Standards' categories (retirementlivingstandards.org.uk/details).
// Housing costs such as rent or a mortgage aren't in them, and mortgages and
// debts are entered under Household > Home & debts.
export const SPENDING_CATEGORIES = [
  { label: 'House', essential: true },
  { label: 'Food', essential: true },
  { label: 'Transport', essential: true },
  { label: 'Holidays and leisure', essential: false },
  { label: 'Clothing and personal', essential: false },
  { label: 'Helping others', essential: false },
];

// A new item's starting values.
export const SPENDING_ITEM_NEW = {
  label: '',
  amount: 0,
  per: 'month', // 'month' | 'year'
  inRetirement: 'same', // 'same' | 'different' | 'none'
  retirementAmount: 0, // 'different' only, same `per` as amount
  essential: false,
  whileOneWorks: 'halfway', // couple mode: 'working' | 'halfway' | 'retirement'
};

const yearly = (amount, per) => Math.max(0, Number(amount) || 0) * (per === 'month' ? 12 : 1);

/** An item's yearly amount while working (today's £). */
export const itemWorking = (item) => yearly(item.amount, item.per);

/** An item's yearly amount in retirement (today's £). */
export function itemRetirement(item) {
  if (item.inRetirement === 'none') return 0;
  if (item.inRetirement === 'different') return yearly(item.retirementAmount, item.per);
  return itemWorking(item);
}

const SHIFT = { working: 0, halfway: 0.5, retirement: 1 };

/** An item's yearly amount while one of you has retired and the other works. */
export function itemWhileOneWorks(item) {
  const w = itemWorking(item);
  return w + (SHIFT[item.whileOneWorks] ?? 0.5) * (itemRetirement(item) - w);
}

const sum = (items, f) => Math.round(items.reduce((t, item) => t + f(item), 0) * 100) / 100;

/** The list's totals (today's £ a year). */
export function spendingTotals(items = []) {
  return {
    livingCosts: sum(items, itemWorking),
    retirement: sum(items, itemRetirement),
    essential: sum(items, (item) => (item.essential ? itemRetirement(item) : 0)),
    whileOneWorks: sum(items, itemWhileOneWorks),
  };
}

/**
 * The inputs with itemised spending applied: when it's on, the totals come
 * from the list, and `spendingWhileOneWorksReal` holds the household's
 * spending while one of you works. Otherwise that is null and nothing changes.
 */
export function withSpendingItems(p) {
  if (!p.spendingItemised) {
    return p.spendingWhileOneWorksReal == null ? p : { ...p, spendingWhileOneWorksReal: null };
  }
  const t = spendingTotals(p.spendingItems);
  return {
    ...p,
    annualLivingExpenses: t.livingCosts,
    targetNetExpenses: t.retirement,
    essentialExpenses: t.essential,
    spendingWhileOneWorksReal: t.whileOneWorks,
  };
}

/**
 * The list to start from when you switch to itemised spending: the
 * Retirement Living Standards' categories, empty, after two items that carry
 * over your totals so the plan doesn't change — your essential spending, and
 * the rest. Move amounts from those two into the categories.
 */
export function startingItems(p) {
  const living = Math.max(0, p.annualLivingExpenses);
  const target = Math.max(0, p.targetNetExpenses);
  const essential = Math.max(0, Math.min(p.essentialExpenses, target));
  const essentialWorking = Math.min(essential, living);
  const item = (label, working, retirement, isEssential) => ({
    ...SPENDING_ITEM_NEW,
    label,
    amount: working,
    per: 'year',
    inRetirement: retirement === working ? 'same' : 'different',
    retirementAmount: retirement,
    essential: isEssential,
    whileOneWorks: p.spendingWhileOneWorks ?? 'halfway',
  });
  return [
    item('Essentials (to split up)', essentialWorking, essential, true),
    item('Everything else (to split up)', living - essentialWorking, target - essential, false),
    ...SPENDING_CATEGORIES.map(({ label, essential: e }) => ({
      ...SPENDING_ITEM_NEW,
      label,
      essential: e,
      whileOneWorks: p.spendingWhileOneWorks ?? 'halfway',
    })),
  ];
}
