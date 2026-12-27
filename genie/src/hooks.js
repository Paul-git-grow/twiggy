import { useEffect, useRef, useState } from 'react';

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } };

/** Animates a number towards `value`. */
export function useCountUp(value, ms = 650) {
  const [shown, setShown] = useState(value);
  const cur = useRef(value);
  useEffect(() => {
    const from = cur.current;
    if (from === value) return undefined;
    const start = performance.now();
    let raf;
    const tick = (t) => {
      const p = Math.min(1, (t - start) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      cur.current = Math.round(from + (value - from) * eased);
      setShown(cur.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

export function useMedia(query) {
  const get = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false);
  const [m, setM] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(query);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return m;
}

/** 'system' | 'light' | 'dark', applied as data-theme on <html>. */
export function useTheme() {
  const [theme, setTheme] = useState(() => read('twiggy_theme') || 'system');
  useEffect(() => {
    const el = document.documentElement;
    if (theme === 'system') el.removeAttribute('data-theme'); else el.setAttribute('data-theme', theme);
    write('twiggy_theme', theme);
  }, [theme]);
  const isDark = theme === 'dark' || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  return { theme, isDark, toggle: () => setTheme(isDark ? 'light' : 'dark') };
}

/** Browser speech-to-text (Chrome / Edge / Safari). `supported` is false elsewhere and the mic button is hidden. */
export function useSpeech(lang, onText) {
  const SR = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
  const [listening, setListening] = useState(false);
  const ref = useRef(null);
  const cb = useRef(onText);
  cb.current = onText;
  const stop = () => { try { ref.current?.stop(); } catch { /* already stopped */ } };
  const start = () => {
    if (!SR || listening) return;
    const r = new SR();
    r.lang = lang;
    r.interimResults = true;
    r.continuous = false;
    r.onresult = (e) => cb.current(Array.from(e.results).map((x) => x[0].transcript).join(' '));
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    ref.current = r;
    setListening(true);
    try { r.start(); } catch { setListening(false); }
  };
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { supported: !!SR, listening, toggle: () => (listening ? stop() : start()) };
}

/** Browser text-to-speech for Genie's replies (the "speech out" half of voice ordering). */
export function useSpeak(lang) {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const [on, setOn] = useState(() => read('twiggy_voice_out') === '1');
  const stop = () => { try { window.speechSynthesis.cancel(); } catch { /* unsupported */ } };
  const speak = (text) => {
    if (!supported || !on || !text) return;
    stop();
    const clean = String(text).replace(/\*\*/g, '').replace(/^\s*[-•*]\s+/gm, '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!clean) return;
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = lang;
    try { window.speechSynthesis.speak(u); } catch { /* ignore */ }
  };
  const toggle = () => { setOn((v) => { write('twiggy_voice_out', v ? '0' : '1'); if (v) stop(); return !v; }); };
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { supported, on, speak, stop, toggle };
}
