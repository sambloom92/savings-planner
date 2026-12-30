// The tutorial: a short guided tour for first-time users. Each step points at
// one part of the page (an element marked data-tour="<target>") with a card
// that says what it's for. A step without a target is a card in the middle of
// the page. A step can open a settings tab first (show: { scope, tab }), so
// what it describes is on screen. The tour only moves around the page: it
// never changes the plan.

// Whether to offer the tour when the page opens: on a first visit (no plan
// saved on this device) that hasn't already seen or dismissed it.
export function shouldOfferTour(storage) {
  try {
    return storage.getItem('tourSeen') == null && storage.getItem('inputs') == null;
  } catch {
    return false;
  }
}

export function markTourSeen(storage) {
  try {
    storage.setItem('tourSeen', '1');
  } catch {
    /* storage unavailable: the tour is offered again next time */
  }
}

// The steps for this layout: `couple` when planning with a partner, `mobile`
// for the phone layout (where the view switches, undo and saving are in the ⋯
// menu). Each step is { id, title, body, target?, show? }. In a body, {Label}
// is the name of a button or tab on screen, which the card shows as a label
// (see tourText), and a blank line starts a new paragraph.
export function tourSteps({ couple = false, mobile = false } = {}) {
  const menu = 'the {⋯} menu at the top';
  return [
    {
      id: 'welcome',
      title: 'Welcome to Savings Planner',
      body:
        'Savings Planner projects your pay, pensions, savings and debts year by year, ' +
        'with UK tax for England, Wales and Northern Ireland, to show whether your money ' +
        'lasts for the rest of your life. Your plan stays in this browser.\n\n' +
        'This tour takes about a minute.',
    },
    {
      id: 'plan-for',
      target: mobile ? 'menu' : 'plan-for',
      title: couple ? 'Planning with a partner' : 'On your own or with a partner',
      body:
        (couple
          ? 'You’re planning for two: each of you with your own pay, tax, pensions and ' +
            'savings, sharing spending and debts. {Together} shows the two of you, and ' +
            '{Just me} where you’d stand on your own, for example if you split up.'
          : 'Plan for yourself, or choose {With a partner} to plan for two: each of you ' +
            'with your own pay, tax, pensions and savings, sharing spending and debts.') +
        (mobile ? `\n\nThis switch is in ${menu}, with the theme, undo and saving.` : ''),
    },
    {
      id: 'groups',
      target: 'settings-groups',
      title: couple ? 'Your settings, in four groups' : 'Your settings, in three groups',
      body:
        '{You} holds your age, pay, pensions and savings. ' +
        (couple ? '{Partner} holds the same for your partner. ' : '') +
        '{Household} holds what you share: spending, your home and debts, one-off events ' +
        'and retirement. {Assumptions} holds the economy, investment returns and the ' +
        'Monte Carlo simulation.',
    },
    {
      id: 'you',
      target: 'settings',
      show: { scope: 'self', tab: 'Personal' },
      title: 'Start with you',
      body:
        'In {You} › {Personal}, set your age, when you’d like to retire and your salary. ' +
        'Then add what you have in {You} › {Pension} and {You} › {Savings}.\n\n' +
        'Every setting has a starting value, and the {ⓘ} next to it explains what it does.',
    },
    {
      id: 'spending',
      target: 'settings',
      show: { scope: 'household', tab: 'Spending' },
      title: 'What you spend',
      body:
        'In {Household} › {Spending}, say what you spend now and what you’d like to spend ' +
        'in retirement, in today’s money. Enter one total, or list your costs item by item.',
    },
    {
      id: 'results',
      target: 'results',
      title: 'Your results',
      body:
        'These figures change as soon as you change a setting: what you’ll have when you ' +
        'retire, and whether your money lasts.' +
        (mobile
          ? ' Tap here for all the results, the year-by-year table and what to change if ' +
            'you fall short.'
          : ''),
    },
    {
      id: 'chart',
      target: 'chart',
      title: 'Your money, year by year',
      body:
        'Along the bottom is your age. Your pension, ISA and GIA are stacked above the ' +
        'zero line, and your mortgage and other debts below it. They grow while you work ' +
        'and shrink as you live on them in retirement: if they reach zero before the end, ' +
        'your money has run out. ' +
        (mobile
          ? 'Tap a year to see its income, tax and spending.'
          : 'Point at a year to see its income, tax and spending.') +
        '\n\n' +
        'The upright dashed lines mark when ' +
        (couple ? 'each of you retires and when each state' : 'you retire and when your state') +
        ' pension starts. The level dashed line is the 4% rule, a rule of thumb ' +
        'that you need about 25 times your yearly spending to retire. It’s there to ' +
        'compare against: this plan works through each year instead, with your tax, ' +
        'your state pension and when each pot can be used.',
    },
    {
      id: 'view',
      target: mobile ? 'menu' : 'view',
      title: 'Ways to see it',
      body:
        '{Nominal} shows the pounds you’d have in each year. {Real} takes off ' +
        'inflation to show them in today’s money, which is easier to compare with what ' +
        'things cost now.\n\n' +
        '{All} counts every pot. {Available} leaves out a pension until you can take it, ' +
        'to check you can bridge the gap if you retire early. {Lin} and {Log} change the ' +
        'scale up the side.' +
        (mobile ? `\n\nThese are in ${menu}.` : ''),
    },
    {
      id: 'monte-carlo',
      target: 'chart-switcher',
      title: 'Steady returns, or many markets',
      body:
        '{Deterministic} assumes the same return every year, so it shows one future. Real ' +
        'markets rise and fall, and a crash soon after you retire hurts most, because ' +
        'you’re selling investments while they’re down to live on.\n\n' +
        '{Monte Carlo} runs your plan through hundreds of possible markets. The fan shows ' +
        'the range, from unlucky to lucky, with the chance your money lasts for life. Use ' +
        'it to check your plan survives bad years, not just average ones.',
    },
    {
      id: 'actions',
      target: mobile ? 'menu' : 'actions',
      title: 'Undo, save and start again',
      body:
        '{↶ Undo} takes back any change, so try things out. {Copy JSON} copies your plan to ' +
        'paste somewhere safe, and {Paste JSON} brings it back. {Reset to Defaults} starts ' +
        'again.' +
        (mobile ? `\n\nThese are in ${menu}.` : ''),
    },
    {
      id: 'done',
      title: 'That’s the tour',
      body:
        'Change anything and watch the results move. You can take the tour again from ' +
        '{Tour} ' +
        (mobile ? `in ${menu}.` : 'at the bottom of the page.') +
        '\n\nIllustrative only, not financial advice.',
    },
  ];
}

// A step's body as paragraphs, each a list of pieces: { text } for prose and
// { label } for the name of something on screen, written {Label}.
export function tourText(body) {
  return body.split('\n\n').map((para) =>
    para
      .split(/\{([^{}]+)\}/)
      .map((part, i) => (i % 2 ? { label: part } : { text: part }))
      .filter((piece) => piece.label || piece.text)
  );
}

// Where the step's card goes, given the ringed part of the page (null for a
// card in the middle), the card's size and the window's: below the part if
// it fits, else above, else beside it (right, then left), else over the
// bottom of the window. Returns { top, left, width }, kept inside the window.
export function placeTourCard(
  rect,
  card,
  viewport,
  { margin = 12, gap = 14, maxWidth = 360 } = {}
) {
  const vw = viewport.width;
  const vh = viewport.height;
  const width = Math.max(0, Math.min(maxWidth, vw - 2 * margin));
  const h = card.height;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  const topIn = (t) => clamp(t, margin, vh - h - margin);
  if (!rect) {
    return { top: topIn((vh - h) / 2), left: Math.max(margin, (vw - width) / 2), width };
  }
  // Only the part of the target that's on screen counts.
  const top = Math.max(0, rect.top);
  const bottom = Math.min(vh, rect.top + rect.height);
  const leftEdge = Math.max(0, rect.left);
  const rightEdge = Math.min(vw, rect.left + rect.width);
  const centred = clamp((leftEdge + rightEdge) / 2 - width / 2, margin, vw - width - margin);
  if (vh - bottom - gap - margin >= h) return { top: bottom + gap, left: centred, width };
  if (top - gap - margin >= h) return { top: top - gap - h, left: centred, width };
  if (vw - rightEdge - gap - margin >= width)
    return { top: topIn(top), left: rightEdge + gap, width };
  if (leftEdge - gap - margin >= width)
    return { top: topIn(top), left: leftEdge - gap - width, width };
  return { top: topIn(vh - h - margin), left: centred, width };
}
