import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Icon from './Icons.jsx';
import { rupees, VegDot } from './format.jsx';
import { TrackCard } from './Cards.jsx';
import { useCountUp } from './hooks.js';

export default function CartPanel({ cart, orders, budget }) {
  const items = cart?.items ?? [];
  const total = cart?.total ?? 0;
  const shown = useCountUp(total);
  const recent = (orders ?? []).slice(0, 3);
  const ratio = budget ? Math.min(total / budget, 1) : 0;
  const over = budget && total > budget;
  return (
    <aside className="side">
      <section className="card cartcard">
        <h3><Icon name="cart" size={17} /> Your cart</h3>
        {cart?.restaurant?.name && <div className="muted small">{cart.restaurant.name}</div>}
        <AnimatePresence initial={false} mode="popLayout">
          {items.length === 0 ? (
            <motion.p key="empty" className="muted emptycart" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>Empty. Ask Genie for something tasty.</motion.p>
          ) : (
            <ul className="cart" key="list">
              <AnimatePresence initial={false}>
                {items.map((i) => (
                  <motion.li layout key={i.dish_id} initial={{ opacity: 0, x: 24, height: 0 }} animate={{ opacity: 1, x: 0, height: 'auto' }} exit={{ opacity: 0, x: -24, height: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 28 }}>
                    <VegDot type={i.veg_type} />
                    <span className="qty">{i.quantity}×</span><span className="nm">{i.name}</span><span className="pr">{rupees(i.line_total)}</span>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
        </AnimatePresence>
        <div className="total"><span>Total</span><strong>{rupees(shown)}</strong></div>
        {budget > 0 && (
          <div className="meter" aria-label={`Budget used ${Math.round(ratio * 100)} percent`}>
            <motion.i className={over ? 'over' : ''} initial={false} animate={{ width: `${ratio * 100}%` }} transition={{ type: 'spring', stiffness: 120, damping: 20 }} />
          </div>
        )}
        <AnimatePresence>
          {cart?.requires_high_value_confirmation && <motion.div key="hv" className="badge warn" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>Above ₹2,000, needs extra confirmation</motion.div>}
          {!cart?.requires_high_value_confirmation && over && <motion.div key="ov" className="badge" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>Above your ₹{budget} budget</motion.div>}
        </AnimatePresence>
      </section>

      <section className="card">
        <h3><Icon name="bike" size={17} /> Orders</h3>
        {recent.length === 0 ? <p className="muted">No orders yet.</p> : recent.map((o) => <TrackCard key={o.order_id} order={o} compact />)}
      </section>
    </aside>
  );
}
