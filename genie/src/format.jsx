import React from 'react';

/** Tiny markdown subset: paragraphs, "- " lists, **bold**. No HTML is ever injected. */
const inline = (s) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong> : p));

export function Md({ text }) {
  const blocks = [];
  let list = null;
  for (const line of text.split('\n')) {
    const m = /^\s*[-•*]\s+(.*)$/.exec(line);
    if (m) { (list ||= []).push(m[1]); continue; }
    if (list) { blocks.push({ ul: list }); list = null; }
    if (line.trim()) blocks.push({ p: line });
  }
  if (list) blocks.push({ ul: list });
  return blocks.map((b, i) => (b.ul ? <ul key={i}>{b.ul.map((x, j) => <li key={j}>{inline(x)}</li>)}</ul> : <p key={i}>{inline(b.p)}</p>));
}

export const rupees = (n) => `₹${Number(n ?? 0).toLocaleString('en-IN')}`;
export const nice = (s) => String(s || '').replaceAll('_', ' ').toLowerCase();

/** Indian-style food mark: green = veg, yellow = egg, red = non-veg. */
export function VegDot({ type }) {
  const c = type === 'veg' ? '#1f9d55' : type === 'egg' ? '#d9a21b' : '#c0392b';
  return <span className="vegdot" style={{ borderColor: c }} title={type}><i style={{ background: c }} /></span>;
}

export const LABELS = {
  search_restaurants: ['Searching restaurants', 'Searched restaurants'],
  get_menu: ['Opening the menu', 'Opened the menu'],
  add_to_cart: ['Updating your cart', 'Updated your cart'],
  view_cart: ['Checking your cart', 'Checked your cart'],
  preview_order: ['Preparing a summary', 'Prepared a summary'],
  place_order: ['Placing your order', 'Placed your order'],
  track_order: ['Checking your order', 'Checked your order'],
  cancel_order: ['Cancelling your order', 'Cancelled your order'],
};

export function summarize(name, ok, data) {
  if (!ok) return `${data?.error ?? 'error'}: ${data?.message ?? ''}`.slice(0, 140);
  switch (name) {
    case 'search_restaurants': return `${data.restaurants?.length ?? 0} restaurants (${data.total_matches} matches)`;
    case 'get_menu': return `${data.restaurant?.name}: ${data.dishes?.length} dishes`;
    case 'add_to_cart': case 'view_cart': return `${data.item_count} item(s), ${rupees(data.total)}`;
    case 'preview_order': return `Preview ${rupees(data.cart?.total)}, ETA ${data.delivery?.eta_minutes} min`;
    case 'place_order': return `Order ${data.order_id} ${data.status}`;
    case 'track_order': case 'cancel_order': return `${data.order_id} ${data.status}`;
    default: return 'done';
  }
}

export function argSummary(args) {
  if (!args || typeof args !== 'object') return '';
  return Object.entries(args).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ').slice(0, 90);
}
