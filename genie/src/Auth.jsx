import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { signup, login } from './api.js';
import Icon, { Logo } from './Icons.jsx';

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish'];
export const DIETS = [['veg', '🥬', 'Vegetarian'], ['jain', '🌿', 'Jain'], ['eggetarian', '🥚', 'Eggetarian'], ['nonveg', '🍗', 'Non-veg']];
const label = (a) => a.replace('_', ' ');
const PHRASES = ['something spicy under ₹300', 'a light jain lunch', 'biryani for the whole office', 'my usual, but less oily'];
const FLOAT = [['🍛', '8%', '14%', 0], ['🥘', '74%', '10%', 1.2], ['🌮', '64%', '76%', 0.6], ['🍜', '80%', '58%', 1.8], ['🧆', '28%', '84%', 0.9]];

export default function Auth({ onAuthed }) {
  const [mode, setMode] = useState('signup');
  const [f, setF] = useState({ email: '', password: '', name: '', city: 'Bengaluru', line: '', diet: 'veg', allergens: [], budget: 500 });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [ph, setPh] = useState(0);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggle = (a) => setF({ ...f, allergens: f.allergens.includes(a) ? f.allergens.filter((x) => x !== a) : [...f.allergens, a] });
  useEffect(() => { const t = setInterval(() => setPh((p) => (p + 1) % PHRASES.length), 2600); return () => clearInterval(t); }, []);

  async function submit(e) {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      const r = mode === 'signup'
        ? await signup({ email: f.email, password: f.password, name: f.name || undefined, diet: f.diet, allergens: f.allergens, budget: Number(f.budget), address: { city: f.city, line: f.line || undefined } })
        : await login({ email: f.email, password: f.password });
      onAuthed(r.token, r.user);
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  }

  return (
    <div className="auth-page">
      <section className="hero" aria-hidden="false">
        <div className="blob b1" /><div className="blob b2" />
        {FLOAT.map(([e, x, y, d]) => (
          <motion.span key={e} className="floaty" style={{ left: x, top: y }} animate={{ y: [0, -14, 0], rotate: [-4, 4, -4] }} transition={{ duration: 5 + d, repeat: Infinity, delay: d, ease: 'easeInOut' }}>{e}</motion.span>
        ))}
        <div className="hero-in">
          <div className="brand light"><Logo size={38} /> <span>Twiggy <em>Genie</em></span></div>
          <motion.h1 initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}>Hungry?<br />Just ask Genie.</motion.h1>
          <div className="typer" aria-live="off">
            <span className="muted-l">Try:</span>
            <AnimatePresence mode="wait"><motion.span key={ph} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }}>“{PHRASES[ph]}”</motion.span></AnimatePresence>
          </div>
          <ul className="perks">
            <li><Icon name="check" size={16} /> Your diet and allergies are enforced in code, every time</li>
            <li><Icon name="check" size={16} /> Nothing is ordered until you say yes</li>
            <li><Icon name="check" size={16} /> Live tracking, right in the chat</li>
          </ul>
        </div>
      </section>

      <div className="auth-wrap">
        <motion.form className="card auth" onSubmit={submit} initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ type: 'spring', stiffness: 200, damping: 24 }}>
          <div className="brand mobile-only"><Logo size={30} /> <span>Twiggy <em>Genie</em></span></div>
          <div className="tabs">
            {['signup', 'login'].map((m) => (
              <button type="button" key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                {mode === m && <motion.i layoutId="tabpill" className="pill-bg" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
                <span>{m === 'signup' ? 'Sign up' : 'Log in'}</span>
              </button>
            ))}
          </div>
          <label>Email<input type="email" required value={f.email} onChange={set('email')} autoComplete="email" /></label>
          <label>Password<input type="password" required minLength={8} value={f.password} onChange={set('password')} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>
          <AnimatePresence initial={false}>
            {mode === 'signup' && (
              <motion.div key="more" className="more" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.28 }}>
                <div className="more-in">
                  <label>Name<input value={f.name} onChange={set('name')} /></label>
                  <div className="row">
                    <label>City<select value={f.city} onChange={set('city')}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
                    <label>Default budget (₹)<input type="number" min="1" value={f.budget} onChange={set('budget')} /></label>
                  </div>
                  <label>Delivery address<input value={f.line} onChange={set('line')} placeholder="Flat, street, area" /></label>
                  <div className="field"><span>Diet</span>
                    <div className="diets" role="radiogroup" aria-label="Diet">
                      {DIETS.map(([v, e, l]) => (
                        <button type="button" role="radio" aria-checked={f.diet === v} key={v} className={`diet ${f.diet === v ? 'on' : ''}`} onClick={() => setF({ ...f, diet: v })}>
                          <span className="de">{e}</span>{l}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field"><span>Allergies</span>
                    <div className="chips">{ALLERGENS.map((a) => <button type="button" key={a} className={`chip ${f.allergens.includes(a) ? 'on' : ''}`} aria-pressed={f.allergens.includes(a)} onClick={() => toggle(a)}>{f.allergens.includes(a) && <Icon name="check" size={13} />} {label(a)}</button>)}</div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence>{err && <motion.div className="error" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: [0, -6, 6, -3, 0] }} exit={{ opacity: 0 }}>{err}</motion.div>}</AnimatePresence>
          <motion.button className="primary big" disabled={busy} whileTap={{ scale: 0.98 }}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Log in'}</motion.button>
        </motion.form>
      </div>
    </div>
  );
}
