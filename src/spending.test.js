import assert from 'node:assert/strict';
import {
  SPENDING_CATEGORIES,
  SPENDING_ITEM_NEW,
  itemRetirement,
  itemWhileOneWorks,
  itemWorking,
  spendingTotals,
  startingItems,
  withSpendingItems,
} from './spending.js';
import { DEFAULTS } from './inputs.js';

let passed = 0;
let failed = 0;
function it(label, fn) {
  try {
    fn();
    console.log(`  ✓ ${label}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${label}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

const item = (fields) => ({ ...SPENDING_ITEM_NEW, ...fields });

console.log('\nItemised spending');

it('turns monthly amounts into yearly ones', () => {
  assert.equal(itemWorking(item({ amount: 250 })), 3_000);
  assert.equal(itemWorking(item({ amount: 3_000, per: 'year' })), 3_000);
  assert.equal(itemWorking(item({ amount: -5 })), 0);
});

it('works out what each item becomes in retirement', () => {
  assert.equal(itemRetirement(item({ amount: 100 })), 1_200);
  assert.equal(itemRetirement(item({ amount: 100, inRetirement: 'none' })), 0);
  assert.equal(
    itemRetirement(item({ amount: 100, inRetirement: 'different', retirementAmount: 150 })),
    1_800
  );
});

it('moves each item on its own while one of you works', () => {
  const commute = { amount: 200, inRetirement: 'none' };
  assert.equal(itemWhileOneWorks(item({ ...commute, whileOneWorks: 'working' })), 2_400);
  assert.equal(itemWhileOneWorks(item({ ...commute, whileOneWorks: 'halfway' })), 1_200);
  assert.equal(itemWhileOneWorks(item({ ...commute, whileOneWorks: 'retirement' })), 0);
});

it('adds the list up into the totals', () => {
  const items = [
    item({ amount: 500, essential: true }),
    item({ amount: 300, inRetirement: 'different', retirementAmount: 500 }),
    item({ amount: 2_400, per: 'year', inRetirement: 'none', whileOneWorks: 'retirement' }),
  ];
  assert.deepEqual(spendingTotals(items), {
    livingCosts: 6_000 + 3_600 + 2_400,
    retirement: 6_000 + 6_000,
    essential: 6_000,
    whileOneWorks: 6_000 + 4_800 + 0,
  });
  assert.deepEqual(spendingTotals([]), {
    livingCosts: 0,
    retirement: 0,
    essential: 0,
    whileOneWorks: 0,
  });
});

it('sets the totals from the list only when itemised spending is on', () => {
  const items = [item({ amount: 1_000, essential: true })];
  const off = { ...DEFAULTS, spendingItems: items };
  assert.equal(withSpendingItems(off).annualLivingExpenses, DEFAULTS.annualLivingExpenses);
  assert.equal(withSpendingItems(off).spendingWhileOneWorksReal ?? null, null);
  const on = withSpendingItems({ ...off, spendingItemised: true });
  assert.equal(on.annualLivingExpenses, 12_000);
  assert.equal(on.targetNetExpenses, 12_000);
  assert.equal(on.essentialExpenses, 12_000);
  assert.equal(on.spendingWhileOneWorksReal, 12_000);
});

it('starts from your totals, so switching changes nothing', () => {
  for (const whileOneWorks of ['working', 'halfway', 'retirement']) {
    const p = {
      ...DEFAULTS,
      annualLivingExpenses: 26_000,
      targetNetExpenses: 31_000,
      essentialExpenses: 19_000,
      spendingWhileOneWorks: whileOneWorks,
    };
    const items = startingItems(p);
    const t = spendingTotals(items);
    assert.equal(t.livingCosts, 26_000);
    assert.equal(t.retirement, 31_000);
    assert.equal(t.essential, 19_000);
    const shift = { working: 0, halfway: 0.5, retirement: 1 }[whileOneWorks];
    assert.equal(t.whileOneWorks, 26_000 + shift * 5_000);
    // Then the Retirement Living Standards' categories, empty.
    assert.deepEqual(
      items.slice(2).map((i) => i.label),
      SPENDING_CATEGORIES.map((c) => c.label)
    );
    assert.ok(items.slice(2).every((i) => itemWorking(i) === 0));
  }
});

it('starts from totals where essentials exceed living costs', () => {
  const p = {
    ...DEFAULTS,
    annualLivingExpenses: 15_000,
    targetNetExpenses: 30_000,
    essentialExpenses: 20_000,
  };
  const t = spendingTotals(startingItems(p));
  assert.deepEqual([t.livingCosts, t.retirement, t.essential], [15_000, 30_000, 20_000]);
});

console.log(`\n${'─'.repeat(50)}`);
if (failed === 0) {
  console.log(`All ${passed} tests passed.`);
} else {
  console.log(`${passed} passed, ${failed} failed.`);
  process.exitCode = 1;
}
