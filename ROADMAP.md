# Roadmap

Ideas for what Savings Planner could do next. The site shows this page under **Roadmap** in the footer, so anyone can see what's coming.

To add an idea, edit this file (on GitHub: the pencil icon) and add a line under **Ideas**:

    - **Name of the idea** — what it would do and why it's useful.

Move it up to **Planned** once it's decided, and when it ships it goes in the changelog instead. The site picks up changes the next time it's deployed.

## Planned

- **Tutorial mode** — a guided introduction for first-time users. To be described: what it should walk through, and how.
- **State pension triple lock changes** — from April 2030 the state pension would rise by the higher of CPI and 2.5%, or more to hold its value relative to earnings, instead of the triple lock (announced September 2026, confirmed in the Budget on 28 October). Modelled in #34, with a setting to compare it against the triple lock; it merges once the change is law.

## Ideas

- **Left to heirs** — what passes to your heirs after the second death in couple mode (or yours, planning alone), net of inheritance tax, including the nil-rate band a spouse can pass on and the home allowance. The estate snapshot already records what's needed.
- **Chart by person** — in couple mode, stack the chart by partner instead of by pot.
- **Debt owners** — mark each debt as yours, your partner's or joint, so a death settles it from the right estate.
- **Joint-life annuities** — an annuity that keeps paying the survivor.
- **Gains across both tax bands** — when a married couple sells investments at a taxable gain, split the sales between them so both basic-rate bands are used before either pays the higher CGT rate.
- **Itemised spending** — optionally enter your living costs item by item (bills, food, travel, holidays…), each with its own slider, instead of one total. The single total stays the default. Each item can also say:
  - what it becomes in retirement (the same, a different amount, or nothing), so retirement spending is worked out from the list rather than guessed
  - whether it's essential, so essential spending (the guardrails' floor, and what an annuity can cover) comes from the list too
  - with a partner, how it changes while one of you works, instead of one setting for the whole household
  - starting from the Retirement Living Standards categories; amounts typed or slid, monthly or yearly; saved as `household.spending.items` alongside the total, so older versions still load
  - later, an end age for things like childcare or school fees
