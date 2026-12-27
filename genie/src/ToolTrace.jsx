import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Icon from './Icons.jsx';
import { summarize, argSummary, rupees, LABELS, VegDot } from './format.jsx';

const ICON = { search_restaurants: 'search', get_menu: 'book', add_to_cart: 'cart', view_cart: 'cart', preview_order: 'eye', place_order: 'check', track_order: 'bike', cancel_order: 'x' };

function Readable({ name, data }) {
  if (!data) return null;
  if (data.error) return <p className="err">{data.message || data.error}</p>;
  if (name === 'search_restaurants') {
    return (
      <ul className="rl">
        {data.restaurants?.map((r) => <li key={r.id}><b>{r.name}</b> <span className="muted">{r.id} · ★ {r.rating} · {r.eta_minutes} min · {rupees(r.matching_dishes?.[0]?.price)}</span></li>)}
        {data.safety_filter && <li className="muted">Safety filter applied: {data.safety_filter.diet}{data.safety_filter.allergens?.length ? `, no ${data.safety_filter.allergens.join(', ')}` : ''}</li>}
      </ul>
    );
  }
  if (name === 'get_menu') {
    return <ul className="rl">{data.dishes?.slice(0, 8).map((d) => <li key={d.id}><VegDot type={d.veg_type} /> {d.name} <span className="muted">{rupees(d.price)}{d.allowed_for_you === false ? ' · blocked for you' : ''}</span></li>)}</ul>;
  }
  const cart = name === 'preview_order' ? data.cart : name === 'add_to_cart' || name === 'view_cart' ? data : null;
  if (cart?.items) {
    return <ul className="rl">{cart.items.map((i) => <li key={i.dish_id}>{i.quantity}× {i.name} <span className="muted">{rupees(i.line_total)}</span></li>)}<li><b>Total {rupees(cart.total)}</b></li></ul>;
  }
  if (data.order_id) return <p>Order <code>{data.order_id}</code> is <b>{data.status}</b>.</p>;
  return null;
}

export default function ToolTrace({ part }) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState(false);
  const state = part.pending ? 'pending' : part.ok ? 'ok' : 'err';
  const [doing, did] = LABELS[part.name] || [part.name, part.name];
  return (
    <motion.div layout className={`trace ${state}`} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 28 }}>
      <button type="button" className="trace-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="ticon">{part.pending ? <span className="spin" /> : <Icon name={part.ok ? ICON[part.name] || 'wrench' : 'alert'} size={14} />}</span>
        <span className="tlabel">{part.pending ? `${doing}…` : did}</span>
        <code className="tname">{part.name}</code>
        <span className="tsum">{part.pending ? '' : summarize(part.name, part.ok, part.data)}</span>
        <Icon name="chevron" size={14} className={`chev ${open ? 'up' : ''}`} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="trace-body" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }}>
            <div className="tin">
              <div className="targs">{argSummary(part.args) || 'no arguments'}</div>
              {!raw && <Readable name={part.name} data={part.data} />}
              <button type="button" className="linkbtn" onClick={() => setRaw(!raw)}>{raw ? 'Hide raw JSON' : 'Show raw JSON'}</button>
              {raw && <pre>{JSON.stringify({ arguments: part.args, result: part.data }, null, 2)}</pre>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
