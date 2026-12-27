import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { chat, getCart, listOrders, trackStream } from './api.js';
import { Md, rupees } from './format.jsx';
import ToolTrace from './ToolTrace.jsx';
import CartPanel from './CartPanel.jsx';
import Icon, { Logo } from './Icons.jsx';
import { RestaurantCards, PreviewCard, PlacedCard, TrackCard } from './Cards.jsx';
import { useMedia, useSpeech, useSpeak, useTheme } from './hooks.js';
import Profile from './Profile.jsx';

const SUGGESTIONS = [
  'Order something spicy under ₹300 that arrives in 30 minutes',
  'Suggest something light for lunch',
  'Mujhe kuch spicy chahiye, ₹300 ke andar',
  'Spicy ah ethavathu venum, 30 minutes la',
  'Where is my order?',
];
const LANGS = [['en-IN', 'EN'], ['hi-IN', 'HI'], ['ta-IN', 'TA']];
const ACTIVE = (o) => !['DELIVERED', 'CANCELLED'].includes(o.status);
const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : h < 22 ? 'Good evening' : 'Late night cravings'; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function Chat({ user, onUserChange, onLogout }) {
  const [view, setView] = useState([]);
  const [history, setHistory] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState(null);
  const [orders, setOrders] = useState([]);
  const [sheet, setSheet] = useState(false);
  const [editing, setEditing] = useState(false);
  const [toast, setToast] = useState('');
  const [lang, setLang] = useState('en-IN');
  const endRef = useRef(null);
  const abortRef = useRef(null);
  const curId = useRef(null);
  const seq = useRef(0);
  const nextId = () => `m${++seq.current}`;
  const mobile = useMedia('(max-width: 900px)');
  const { isDark, toggle } = useTheme();
  const speech = useSpeech(lang, setInput);
  const voice = useSpeak(lang);
  const replyText = useRef('');

  const refreshOrders = () => listOrders().then(setOrders).catch(() => {});
  const upsertOrder = (o) => setOrders((prev) => { const i = prev.findIndex((x) => x.order_id === o.order_id); if (i < 0) return [o, ...prev]; const c = prev.slice(); c[i] = o; return c; });
  const pushTrack = (o) => setView((v) => {
    const i = v.findIndex((x) => x.role === 'track' && x.order.order_id === o.order_id);
    if (i >= 0) { const c = v.slice(); c[i] = { ...c[i], order: o }; return c; }
    return [...v, { id: nextId(), role: 'track', order: o }];
  });

  useEffect(() => { getCart().then(setCart).catch(() => {}); refreshOrders(); }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [view]);

  // Live tracking (G3): the server pushes status changes, we show them in the chat and the orders panel.
  useEffect(() => {
    const ac = new AbortController();
    (async () => {
      while (!ac.signal.aborted) {
        try {
          await trackStream((e) => { if (e.type === 'order') { upsertOrder(e.order); pushTrack(e.order); } }, ac.signal);
        } catch { /* reconnect below */ }
        if (ac.signal.aborted) break;
        await sleep(3000);
        refreshOrders();
      }
    })();
    return () => ac.abort();
  }, []);
  // Fallback if the stream is blocked by a proxy: slow poll while something is moving.
  useEffect(() => {
    if (!orders.some(ACTIVE)) return undefined;
    const t = setInterval(refreshOrders, 8000);
    return () => clearInterval(t);
  }, [orders]);

  const patchAssistant = (fn) => setView((v) => v.map((m) => (m.id === curId.current ? fn(m) : m)));

  function onEvent(e) {
    if (e.type === 'text') {
      replyText.current += e.delta;
      patchAssistant((m) => {
        const parts = m.parts.slice();
        const last = parts.at(-1);
        if (last?.kind === 'text') parts[parts.length - 1] = { ...last, text: last.text + e.delta };
        else parts.push({ kind: 'text', text: e.delta });
        return { ...m, parts };
      });
    } else if (e.type === 'tool_call') {
      patchAssistant((m) => ({ ...m, parts: [...m.parts, { kind: 'tool', id: e.id, name: e.name, args: e.args, pending: true }] }));
    } else if (e.type === 'tool_result') {
      patchAssistant((m) => ({ ...m, parts: m.parts.map((p) => (p.id === e.id ? { ...p, pending: false, ok: e.ok, data: e.data } : p)) }));
      if (e.name === 'place_order' || e.name === 'cancel_order') refreshOrders();
    } else if (e.type === 'cart') setCart(e.cart);
    else if (e.type === 'history') setHistory((h) => [...h, ...e.messages]);
    else if (e.type === 'error') patchAssistant((m) => ({ ...m, parts: [...m.parts, { kind: 'text', text: e.message }], failed: true }));
    else if (e.type === 'done') { patchAssistant((m) => ({ ...m, streaming: false })); voice.speak(replyText.current); }
  }

  async function send(text) {
    const content = text.trim();
    if (!content || busy) return;
    speech.listening && speech.toggle();
    voice.stop(); replyText.current = '';
    const next = [...history, { role: 'user', content }];
    const aid = nextId();
    curId.current = aid;
    setHistory(next);
    setView((v) => [...v, { id: nextId(), role: 'user', text: content }, { id: aid, role: 'assistant', parts: [], streaming: true }]);
    setInput(''); setBusy(true);
    abortRef.current = new AbortController();
    try { await chat(next, onEvent, abortRef.current.signal); }
    catch (err) { if (err.name !== 'AbortError') onEvent({ type: 'error', message: err.message }); }
    finally { setBusy(false); patchAssistant((m) => ({ ...m, streaming: false })); getCart().then(setCart).catch(() => {}); }
  }

  const newChat = () => { voice.stop(); abortRef.current?.abort(); setView([]); setHistory([]); setBusy(false); };

  // Which preview card still offers the Yes button: the latest one, until the order is placed or the user moved on.
  const livePreview = useMemo(() => {
    let id = null; let usersSince = 0;
    for (const m of view) {
      if (m.role === 'user') usersSince += 1;
      if (m.role !== 'assistant') continue;
      for (const p of m.parts) {
        if (p.kind !== 'tool' || p.pending || !p.ok) continue;
        if (p.name === 'preview_order') { id = p.id; usersSince = 0; }
        if (p.name === 'place_order' || p.name === 'cancel_order') id = null;
      }
    }
    return id && usersSince <= 1 ? id : null;
  }, [view]);

  const cartCount = cart?.item_count ?? 0;
  const activeOrders = orders.filter(ACTIVE).length;
  const first = user.name ? user.name.split(' ')[0] : '';

  const renderAssistant = (m) => {
    const lastSearch = [...m.parts].reverse().find((p) => p.kind === 'tool' && p.name === 'search_restaurants' && !p.pending && p.ok)?.id;
    return (
      <>
        {m.parts.map((p, j) => {
          if (p.kind === 'text') return <motion.div key={j} className="bubble" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}><Md text={p.text} /></motion.div>;
          const done = !p.pending && p.ok;
          return (
            <React.Fragment key={p.id ?? j}>
              <ToolTrace part={p} />
              {done && p.name === 'search_restaurants' && p.id === lastSearch && <RestaurantCards data={p.data} />}
              {done && p.name === 'preview_order' && (
                <PreviewCard data={p.data} live={livePreview === p.id} busy={busy}
                  onYes={() => send(p.data.requires_high_value_confirmation ? `Yes, I confirm the total of ${rupees(p.data.cart.total)}` : 'Yes, place the order')}
                  onNo={() => send('Not yet, I want to change something')} />
              )}
              {done && p.name === 'place_order' && <PlacedCard data={p.data} />}
            </React.Fragment>
          );
        })}
        {m.streaming && m.parts.every((p) => p.kind !== 'text' || !p.text) && m.parts.every((p) => p.kind !== 'tool' || !p.pending) && (
          <div className="bubble typing" aria-label="Genie is thinking"><i /><i /><i /></div>
        )}
      </>
    );
  };

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><Logo size={32} /> <span>Twiggy <em>Genie</em></span></div>
        <div className="who">
          <button className="profile-btn" onClick={() => setEditing(true)} aria-label="Edit diet, allergies, city and budget" title="Edit profile">
            <span className="pill">{user.diet}</span>
            {user.allergens?.length > 0 && <span className="pill warn">no {user.allergens.join(', ').replaceAll('_', ' ')}</span>}
            <span className="pill">{rupees(user.budget)}</span>
            <span className="pill hide-sm">{user.address?.city}</span>
            <span className="pen"><Icon name="wrench" size={13} /> Edit</span>
          </button>
          <button className="icon-btn" onClick={toggle} aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'} title="Theme"><Icon name={isDark ? 'sun' : 'moon'} size={17} /></button>
          <button className="ghost" onClick={newChat}>New chat</button>
          <button className="ghost" onClick={onLogout}>Log out</button>
        </div>
      </header>

      <main className="layout">
        <section className="chat card">
          <div className="msgs" aria-live="polite">
            {view.length === 0 && (
              <motion.div className="empty" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
                <motion.div className="orb" animate={{ scale: [1, 1.06, 1], rotate: [0, 6, 0] }} transition={{ duration: 6, repeat: Infinity }}><Logo size={56} /></motion.div>
                <h2>{greeting()}{first ? `, ${first}` : ''}. What are you in the mood for?</h2>
                <p className="muted">I know your diet and allergies. I show a summary and wait for your yes before ordering. Hinglish and Tanglish are fine.</p>
                <div className="chips">
                  {SUGGESTIONS.map((s, i) => (
                    <motion.button key={s} className="chip" onClick={() => send(s)} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 + i * 0.07 }} whileHover={{ y: -2 }} whileTap={{ scale: 0.97 }}>{s}</motion.button>
                  ))}
                </div>
              </motion.div>
            )}
            <AnimatePresence initial={false}>
              {view.map((m) => {
                if (m.role === 'user') return <motion.div key={m.id} className="msg user" initial={{ opacity: 0, y: 12, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 320, damping: 26 }}><div className="bubble">{m.text}</div></motion.div>;
                if (m.role === 'track') return <motion.div key={m.id} className="msg bot wide" layout><div className="avatar"><Icon name="bike" size={15} /></div><div className="stack"><TrackCard order={m.order} /></div></motion.div>;
                return (
                  <motion.div key={m.id} className={`msg bot ${m.failed ? 'failed' : ''}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                    <div className="avatar"><Icon name="spark" size={15} /></div>
                    <div className="stack">{renderAssistant(m)}</div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
            <div ref={endRef} />
          </div>

          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            {speech.supported && (
              <>
                <select className="langsel" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Voice language">{LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                <button type="button" className={`icon-btn mic ${speech.listening ? 'on' : ''}`} onClick={speech.toggle} aria-label={speech.listening ? 'Stop listening' : 'Speak your order'}><Icon name="mic" size={18} /></button>
              </>
            )}
            {voice.supported && <button type="button" className={`icon-btn ${voice.on ? 'on' : ''}`} onClick={voice.toggle} aria-pressed={voice.on} aria-label={voice.on ? 'Turn off spoken replies' : 'Read replies aloud'} title="Read replies aloud"><Icon name="volume" size={18} /></button>}
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={speech.listening ? 'Listening…' : 'Ask for food, change your cart, or say yes…'} aria-label="Message Genie" autoFocus />
            <motion.button className="primary send" disabled={busy || !input.trim()} whileTap={{ scale: 0.92 }} aria-label="Send"><Icon name="send" size={17} /></motion.button>
          </form>
        </section>

        {!mobile && <CartPanel cart={cart} orders={orders} budget={user.budget} />}
      </main>

      <AnimatePresence>
        {editing && (
          <Profile user={user} onClose={() => setEditing(false)} onSaved={(u, removed) => {
            onUserChange?.(u); setEditing(false); getCart().then(setCart).catch(() => {});
            setToast(removed.length ? `Profile saved. Removed from your cart: ${removed.join(', ')}.` : 'Profile saved. Genie will use it from your next message.');
            setTimeout(() => setToast(''), 4500);
          }} />
        )}
      </AnimatePresence>
      <AnimatePresence>{toast && <motion.div className="toast" role="status" initial={{ opacity: 0, y: -16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{toast}</motion.div>}</AnimatePresence>

      {mobile && (
        <>
          <motion.button className="fab" onClick={() => setSheet(true)} initial={{ y: 80 }} animate={{ y: 0 }} whileTap={{ scale: 0.96 }}>
            <Icon name="cart" size={17} /> {cartCount ? `${cartCount} item${cartCount > 1 ? 's' : ''} · ${rupees(cart?.total)}` : 'Cart'}
            {activeOrders > 0 && <span className="dotlive" title="Order in progress" />}
          </motion.button>
          <AnimatePresence>
            {sheet && (
              <>
                <motion.div className="scrim" onClick={() => setSheet(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
                <motion.div className="sheet" role="dialog" aria-label="Cart and orders" initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ type: 'spring', stiffness: 300, damping: 34 }}
                  drag="y" dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.6 }} onDragEnd={(_, i) => { if (i.offset.y > 90) setSheet(false); }}>
                  <div className="grab" />
                  <button className="icon-btn closebtn" onClick={() => setSheet(false)} aria-label="Close"><Icon name="x" size={17} /></button>
                  <CartPanel cart={cart} orders={orders} budget={user.budget} />
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </>
      )}
    </div>
  );
}
