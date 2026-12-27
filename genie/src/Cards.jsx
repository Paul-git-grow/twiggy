import React from 'react';
import { motion } from 'framer-motion';
import Icon from './Icons.jsx';
import { rupees, nice, VegDot } from './format.jsx';

export const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const spring = { type: 'spring', stiffness: 260, damping: 26 };

/** Horizontal strip of restaurant results. */
export function RestaurantCards({ data }) {
  const list = (data?.restaurants ?? []).slice(0, 6);
  if (!list.length) return null;
  return (
    <div className="rcards" role="list">
      {list.map((r, i) => (
        <motion.article role="listitem" className="rcard" key={r.id} initial={{ opacity: 0, y: 12, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ ...spring, delay: i * 0.05 }} whileHover={{ y: -3 }}>
          <div className="rtop">
            <strong>{r.name}</strong>
            <span className="rate"><Icon name="star" size={12} /> {Number(r.rating).toFixed(1)}</span>
          </div>
          <div className="muted small">{r.cuisine} · {'₹'.repeat(r.price_band || 1)}</div>
          <div className="rmeta">
            <span><Icon name="clock" size={13} /> {r.eta_minutes} min</span>
            <span><Icon name="pin" size={13} /> {Math.round(r.distance_km * 10) / 10} km</span>
          </div>
          {r.matching_dishes?.[0] && (
            <div className="rdish"><VegDot type={r.matching_dishes[0].veg_type} /><span className="dn">{r.matching_dishes[0].name}</span><b>{rupees(r.matching_dishes[0].price)}</b></div>
          )}
        </motion.article>
      ))}
    </div>
  );
}

/** The summary Genie shows before ordering. Buttons are live only while this is the latest unanswered preview. */
export function PreviewCard({ data, live, busy, onYes, onNo }) {
  const c = data.cart;
  const high = data.requires_high_value_confirmation;
  return (
    <motion.section className={`pcard ${live ? 'live' : ''}`} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={spring} aria-label="Order summary">
      <header><Icon name="receipt" size={16} /><strong>Order summary</strong><span className="muted small">{c.restaurant?.name}</span></header>
      <ul className="plines">
        {c.items.map((i) => (
          <li key={i.dish_id}><VegDot type={i.veg_type} /><span className="nm">{i.quantity}× {i.name}</span><span>{rupees(i.line_total)}</span></li>
        ))}
      </ul>
      <div className="ptotal"><span>Total</span><strong>{rupees(c.total)}</strong></div>
      <div className="pmeta">
        <span><Icon name="clock" size={13} /> ETA {data.delivery?.eta_minutes} min</span>
        <span><Icon name="pin" size={13} /> {data.delivery?.address}</span>
      </div>
      {high && <div className="badge warn"><Icon name="alert" size={13} /> Above ₹2,000, I will ask you to confirm the amount</div>}
      {(data.warnings || []).map((w) => <div className={`badge ${/budget/i.test(w) ? 'warn' : ''}`} key={w}>{/budget/i.test(w) && <Icon name="alert" size={13} />} {w}</div>)}
      {live && (
        <div className="pactions">
          <button className="primary" disabled={busy} onClick={onYes}><Icon name="check" size={16} /> {high ? `Yes, I confirm ${rupees(c.total)}` : (data.warnings || []).some((w) => /budget/i.test(w)) ? 'Yes, place it anyway' : 'Yes, place order'}</button>
          <button className="ghost" disabled={busy} onClick={onNo}>Not yet</button>
        </div>
      )}
    </motion.section>
  );
}

const BITS = Array.from({ length: 14 }, (_, i) => i);
export function PlacedCard({ data }) {
  return (
    <motion.section className="placed" initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={spring}>
      <div className="confetti" aria-hidden="true">
        {BITS.map((i) => (
          <motion.i key={i} style={{ background: ['#f5a623', '#2fa56b', '#e4572e', '#3b82f6'][i % 4], left: `${(i / BITS.length) * 100}%` }}
            initial={{ y: 0, opacity: 1, rotate: 0 }} animate={{ y: 70 + (i % 5) * 12, opacity: 0, rotate: 200 + i * 20 }} transition={{ duration: 1.3 + (i % 4) * 0.15, ease: 'easeOut' }} />
        ))}
      </div>
      <svg className="tick" viewBox="0 0 52 52" width="46" height="46" aria-hidden="true">
        <motion.circle cx="26" cy="26" r="23" fill="none" strokeWidth="3" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.6 }} />
        <motion.path d="M15 27l8 8 15-17" fill="none" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, delay: 0.5 }} />
      </svg>
      <div>
        <strong>Order placed</strong>
        <div className="muted small">{data.restaurant?.name} · {rupees(data.total)} · ETA {data.eta_minutes} min</div>
        <code className="oid">{data.order_id}</code>
      </div>
    </motion.section>
  );
}

/** Progress track with a rider that moves between statuses. */
export function Tracker({ status }) {
  const idx = Math.max(0, STEPS.indexOf(status));
  const cancelled = status === 'CANCELLED';
  const pct = cancelled ? 0 : (idx / (STEPS.length - 1)) * 100;
  return (
    <div className={`tracker ${cancelled ? 'cancelled' : ''}`} role="img" aria-label={`Status ${nice(status)}`}>
      <div className="rail"><motion.div className="fill" initial={false} animate={{ width: `${pct}%` }} transition={{ type: 'spring', stiffness: 90, damping: 18 }} /></div>
      <div className="dots">{STEPS.map((s, n) => <i key={s} className={n <= idx && !cancelled ? 'on' : ''} title={nice(s)} />)}</div>
      {!cancelled && <motion.span className="rider" initial={false} animate={{ left: `${pct}%` }} transition={{ type: 'spring', stiffness: 90, damping: 18 }}><Icon name={status === 'DELIVERED' ? 'check' : 'bike'} size={15} /></motion.span>}
    </div>
  );
}

const HEADLINE = {
  PLACED: 'Order placed, waiting for the restaurant',
  ACCEPTED: 'The restaurant accepted your order',
  PREPARING: 'Your food is being prepared',
  OUT_FOR_DELIVERY: 'Out for delivery, on its way',
  DELIVERED: 'Delivered. Enjoy your meal!',
  CANCELLED: 'This order was cancelled',
};

/** Live tracking card that Genie pushes into the chat. */
export function TrackCard({ order, compact = false }) {
  return (
    <motion.section layout className={`track ${compact ? 'compact' : ''}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={spring} aria-live="polite">
      <div className="thead">
        <strong>{order.restaurant?.name}</strong>
        <span>{rupees(order.total)}</span>
      </div>
      {!compact && <div className="muted small">{HEADLINE[order.status] || nice(order.status)}</div>}
      <Tracker status={order.status} />
      <div className="tfoot"><span className={`st st-${order.status}`}>{nice(order.status)}</span><code className="oid">{order.order_id}</code></div>
    </motion.section>
  );
}
