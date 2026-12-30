import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tourSteps, tourText, placeTourCard, shouldOfferTour, markTourSeen } from './tour.js';

// ---------------------------------------------------------------------------
// Minimal test runner
// ---------------------------------------------------------------------------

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

function describe(group, fn) {
  console.log(`\n${group}`);
  fn();
}

const memoryStorage = (entries = {}) => {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
};

const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
const tourJsx = readFileSync(new URL('./Tour.jsx', import.meta.url), 'utf8');

describe('tourSteps', () => {
  const layouts = [
    { couple: false, mobile: false },
    { couple: true, mobile: false },
    { couple: false, mobile: true },
    { couple: true, mobile: true },
  ];

  it('starts with a welcome and ends with a closing card, neither pointing at anything', () => {
    for (const layout of layouts) {
      const steps = tourSteps(layout);
      assert.equal(steps[0].id, 'welcome');
      assert.equal(steps.at(-1).id, 'done');
      assert.equal(steps[0].target, undefined);
      assert.equal(steps.at(-1).target, undefined);
    }
  });

  it('every step has a title, a body and a unique id', () => {
    for (const layout of layouts) {
      const steps = tourSteps(layout);
      assert.equal(new Set(steps.map((s) => s.id)).size, steps.length);
      for (const s of steps) {
        assert.ok(s.title && s.body, s.id);
      }
    }
  });

  it('every target is marked in the page with data-tour', () => {
    for (const layout of layouts) {
      for (const { target } of tourSteps(layout)) {
        if (!target) continue;
        const marked = app.includes(`data-tour="${target}"`) || app.includes(`tour="${target}"`);
        assert.ok(marked, `no data-tour="${target}" in App.jsx`);
      }
    }
  });

  it('every tab a step opens exists in its group', () => {
    for (const { show } of tourSteps()) {
      if (!show) continue;
      assert.ok(['self', 'household', 'assumptions'].includes(show.scope));
      assert.ok(app.includes(`'${show.tab}'`), show.tab);
    }
  });

  it('mentions the partner only when planning with one', () => {
    const groups = (couple) => tourSteps({ couple }).find((s) => s.id === 'groups');
    assert.match(groups(true).body, /Partner/);
    assert.doesNotMatch(groups(false).body, /Partner/);
    assert.match(groups(true).title, /four groups/);
    assert.match(groups(false).title, /three groups/);
  });

  it('on a phone, points at the ⋯ menu for what lives there', () => {
    const steps = tourSteps({ mobile: true });
    for (const id of ['plan-for', 'actions']) {
      const s = steps.find((x) => x.id === id);
      assert.equal(s.target, 'menu');
      assert.match(s.body, /\{⋯\} menu/);
    }
    assert.equal(tourSteps({ mobile: false }).find((s) => s.id === 'actions').target, 'actions');
  });
});

describe('tourText', () => {
  it('splits paragraphs and picks out the names of things on screen', () => {
    assert.deepEqual(tourText('In {You} › {Personal}, set your age.\n\nThen {Next}'), [
      [
        { text: 'In ' },
        { label: 'You' },
        { text: ' › ' },
        { label: 'Personal' },
        { text: ', set your age.' },
      ],
      [{ text: 'Then ' }, { label: 'Next' }],
    ]);
  });

  it('leaves plain prose alone', () => {
    assert.deepEqual(tourText('No labels here'), [[{ text: 'No labels here' }]]);
  });

  it('every label in every layout names something on screen', () => {
    for (const couple of [false, true]) {
      for (const mobile of [false, true]) {
        for (const step of tourSteps({ couple, mobile })) {
          for (const para of tourText(step.body)) {
            for (const { label } of para) {
              if (!label) continue;
              const onScreen =
                app.includes(`'${label}'`) ||
                app.includes(`>${label}<`) ||
                app.includes(`${label}\n`) ||
                tourJsx.includes(`${label}\n`);
              assert.ok(onScreen, `{${label}} in ${step.id} isn't a label in App.jsx`);
            }
            // No stray braces left in the prose
            for (const { text } of para) assert.ok(!text || !/[{}]/.test(text), step.id);
          }
        }
      }
    }
  });
});

describe('placeTourCard', () => {
  const viewport = { width: 1000, height: 800 };
  const card = { width: 360, height: 200 };

  it('centres a card with nothing to point at', () => {
    const pos = placeTourCard(null, card, viewport);
    assert.deepEqual(pos, { top: 300, left: 320, width: 360 });
  });

  it('goes below a part with room beneath it, centred on it', () => {
    const pos = placeTourCard({ top: 20, left: 100, width: 200, height: 40 }, card, viewport);
    assert.equal(pos.top, 74);
    assert.equal(pos.left, 20); // centred on the part
  });

  it('stays inside the window near an edge', () => {
    const pos = placeTourCard({ top: 20, left: 0, width: 100, height: 40 }, card, viewport);
    assert.equal(pos.left, 12);
  });

  it('goes above a part near the bottom', () => {
    const pos = placeTourCard({ top: 600, left: 400, width: 200, height: 150 }, card, viewport);
    assert.equal(pos.top, 600 - 14 - 200);
    assert.equal(pos.left, 320);
  });

  it('goes beside a tall part with no room above or below', () => {
    const pos = placeTourCard({ top: 0, left: 0, width: 310, height: 800 }, card, viewport);
    assert.equal(pos.left, 324);
    assert.equal(pos.top, 12);
  });

  it('sits over the bottom of the window when nothing else fits', () => {
    const pos = placeTourCard({ top: 0, left: 0, width: 1000, height: 800 }, card, viewport);
    assert.equal(pos.top, 800 - 200 - 12);
  });

  it('fits a narrow phone', () => {
    const phone = { width: 390, height: 844 };
    const pos = placeTourCard(null, { width: 366, height: 300 }, phone);
    assert.equal(pos.width, 360);
    assert.ok(pos.left >= 12 && pos.left + pos.width <= 390 - 12);
  });
});

describe('shouldOfferTour', () => {
  it('offers the tour on a first visit', () => {
    assert.equal(shouldOfferTour(memoryStorage()), true);
  });

  it('not when a plan is already saved on this device', () => {
    assert.equal(shouldOfferTour(memoryStorage({ inputs: '{}' })), false);
  });

  it('not once seen or dismissed', () => {
    const storage = memoryStorage();
    markTourSeen(storage);
    assert.equal(shouldOfferTour(storage), false);
  });

  it('not when storage is unavailable', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    assert.equal(shouldOfferTour(broken), false);
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
