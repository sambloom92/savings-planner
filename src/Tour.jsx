import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { placeTourCard, tourText } from './tour.js';

// The guided tour (see tour.js for the steps). Dims the page, rings the part
// each step describes and puts the step's card beside it. The page underneath
// can't be clicked while the tour is open; Escape or Skip ends it, and the
// arrow keys move between steps.

const findTarget = (name) =>
  name
    ? ([...document.querySelectorAll(`[data-tour="${name}"]`)].find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) ?? null)
    : null;

const sameRect = (a, b) =>
  a === b ||
  (a && b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

// The name of a button or tab, set like a label so it stands out from the prose.
const labelStyle = {
  display: 'inline-block',
  padding: '0 5px',
  margin: '0 1px',
  border: '1px solid var(--border-bright)',
  borderRadius: 4,
  background: 'var(--bg-input)',
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-mono)',
  fontSize: 11.5,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
};

export function Tour({ steps, onShow, onClose }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState(null);
  const [cardSize, setCardSize] = useState(null);
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const cardRef = useRef(null);
  const nextRef = useRef(null);
  const step = steps[Math.min(index, steps.length - 1)];
  const last = index >= steps.length - 1;

  const next = useCallback(() => {
    if (last) onClose();
    else setIndex((i) => i + 1);
  }, [last, onClose]);
  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  // Open the step's settings tab, then find what it points at and keep the
  // ring on it as the page scrolls, resizes or re-renders.
  useEffect(() => {
    if (step.show) onShow(step.show);
    let frame = 0;
    let scrolled = false;
    const measure = () => {
      frame = 0;
      setViewport((v) =>
        v.width === window.innerWidth && v.height === window.innerHeight
          ? v
          : { width: window.innerWidth, height: window.innerHeight }
      );
      const el = findTarget(step.target);
      if (el && !scrolled) {
        scrolled = true;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      const r = el?.getBoundingClientRect();
      const next = r ? { top: r.top, left: r.left, width: r.width, height: r.height } : null;
      setRect((prev) => (sameRect(prev, next) ? prev : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    schedule();
    // Layout settles over a few frames after a tab change (and the chart
    // draws late), so measure again shortly after.
    const settle = setTimeout(schedule, 120);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      observer?.disconnect();
    };
  }, [step, onShow]);

  // The card's size, for placing it.
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    setCardSize((s) => (s && s.width === size.width && s.height === size.height ? s : size));
  }, [step, viewport]);

  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true });
  }, [index]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') back();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [next, back, onClose]);

  const ring = step.target ? rect : null;
  const pos = placeTourCard(ring, cardSize ?? { width: 340, height: 200 }, viewport);
  const paragraphs = tourText(step.body);
  const welcome = index === 0;

  const button = (primary) => ({
    padding: '7px 14px',
    background: primary ? 'var(--accent-gold)' : 'transparent',
    color: primary ? 'var(--accent-gold-text)' : 'var(--text-secondary)',
    border: primary ? '1px solid var(--accent-gold)' : '1px solid var(--border-bright)',
    borderRadius: 6,
    cursor: 'pointer',
    fontFamily: 'var(--font-body)',
    fontSize: 13,
    fontWeight: 600,
  });

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 1100 }}>
      {/* Catches clicks so the page can't be changed mid-tour */}
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: ring ? 'transparent' : 'rgba(0, 0, 0, 0.55)',
        }}
      />
      {ring && (
        <div
          aria-hidden="true"
          data-testid="tour-ring"
          style={{
            position: 'fixed',
            top: ring.top - 4,
            left: ring.left - 4,
            width: ring.width + 8,
            height: ring.height + 8,
            borderRadius: 8,
            border: '2px solid var(--accent-gold)',
            boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.55)',
            pointerEvents: 'none',
            transition: 'top 0.2s, left 0.2s, width 0.2s, height 0.2s',
          }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        style={{
          position: 'fixed',
          top: pos.top,
          left: pos.left,
          width: pos.width,
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-bright)',
          borderRadius: 10,
          boxShadow: '0 16px 48px rgba(0, 0, 0, 0.5)',
          padding: '16px 18px 14px',
          fontFamily: 'var(--font-body)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 8,
          }}
        >
          <h2
            id="tour-title"
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 17,
              fontWeight: 600,
              color: 'var(--text-primary)',
              margin: 0,
            }}
          >
            {step.title}
          </h2>
          <span
            style={{
              color: 'var(--text-muted)',
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              whiteSpace: 'nowrap',
            }}
          >
            {index + 1} of {steps.length}
          </span>
        </div>
        <div id="tour-body">
          {paragraphs.map((para, i) => (
            <p
              key={i}
              style={{
                color: 'var(--text-secondary)',
                fontSize: 13,
                lineHeight: 1.55,
                margin: i ? '8px 0 0' : 0,
              }}
            >
              {para.map((piece, j) =>
                piece.label ? (
                  <span key={j} style={labelStyle}>
                    {piece.label}
                  </span>
                ) : (
                  piece.text
                )
              )}
            </p>
          ))}
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            marginTop: 14,
          }}
        >
          {!last && (
            <button
              onClick={onClose}
              style={{
                ...button(false),
                border: 'none',
                padding: '7px 0',
                color: 'var(--text-muted)',
                fontWeight: 400,
              }}
            >
              {welcome ? 'Not now' : 'Skip tour'}
            </button>
          )}
          <span style={{ flex: 1 }} />
          {!welcome && (
            <button onClick={back} style={button(false)}>
              Back
            </button>
          )}
          <button ref={nextRef} onClick={next} style={button(true)}>
            {welcome ? 'Start the tour' : last ? 'Finish' : 'Next'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// Footer and menu button that starts the tour.
export function TourButton({ onClick }) {
  return (
    <button
      onClick={onClick}
      title="A one-minute tour of Savings Planner"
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
      Tour
    </button>
  );
}
