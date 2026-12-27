import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { updateProfile } from './api.js';
import { CITIES, DIETS, ALLERGENS } from './Auth.jsx';
import Icon from './Icons.jsx';

const label = (a) => a.replace('_', ' ');

/** Edit diet, allergies, city, budget and address. Genie reads the saved profile on its next message. */
export default function Profile({ user, onSaved, onClose }) {
  const [f, setF] = useState({
    diet: user.diet, allergens: user.allergens || [], budget: user.budget ?? 500,
    city: user.address?.city || 'Bengaluru', line: user.address?.line || '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const toggle = (a) => setF({ ...f, allergens: f.allergens.includes(a) ? f.allergens.filter((x) => x !== a) : [...f.allergens, a] });

  async function save(e) {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      const r = await updateProfile({ diet: f.diet, allergens: f.allergens, budget: Number(f.budget), address: { city: f.city, line: f.line || undefined } });
      onSaved(r.user, r.cart_items_removed || []);
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  return (
    <>
      <motion.div className="scrim" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
      <motion.form className="modal card" role="dialog" aria-label="Edit profile" onSubmit={save}
        initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 24, scale: 0.97 }} transition={{ type: 'spring', stiffness: 320, damping: 30 }}>
        <header><h3>Your profile</h3><button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button></header>
        <p className="muted small">Genie follows this on every message. Changes apply from your next message. Cart items that no longer fit are removed.</p>
        <div className="field"><span>Diet</span>
          <div className="diets" role="radiogroup" aria-label="Diet">
            {DIETS.map(([v, e, l]) => (
              <button type="button" role="radio" aria-checked={f.diet === v} key={v} className={`diet ${f.diet === v ? 'on' : ''}`} onClick={() => setF({ ...f, diet: v })}><span className="de">{e}</span>{l}</button>
            ))}
          </div>
        </div>
        <div className="field"><span>Allergies</span>
          <div className="chips">{ALLERGENS.map((a) => <button type="button" key={a} className={`chip ${f.allergens.includes(a) ? 'on' : ''}`} aria-pressed={f.allergens.includes(a)} onClick={() => toggle(a)}>{f.allergens.includes(a) && <Icon name="check" size={13} />} {label(a)}</button>)}</div>
        </div>
        <div className="row">
          <label>City<select value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label>Budget per order (₹)<input type="number" min="1" required value={f.budget} onChange={(e) => setF({ ...f, budget: e.target.value })} /></label>
        </div>
        <label>Delivery address<input value={f.line} onChange={(e) => setF({ ...f, line: e.target.value })} placeholder="Flat, street, area" /></label>
        {err && <div className="error">{err}</div>}
        <div className="pactions"><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button><button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
      </motion.form>
    </>
  );
}
