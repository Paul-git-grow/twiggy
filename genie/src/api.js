const BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage blocked */ } };

export const getToken = () => read('twiggy_token');
export const setToken = (t) => write('twiggy_token', t);

async function request(path, { method = 'GET', body, auth = true } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(auth && getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const issues = data.issues?.map((i) => `${i.path}: ${i.message}`).join('; ');
    const err = new Error(issues || data.message || data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const signup = (b) => request('/api/auth/signup', { method: 'POST', body: b, auth: false });
export const login = (b) => request('/api/auth/login', { method: 'POST', body: b, auth: false });
export const me = () => request('/api/me');
export const updateProfile = (b) => request('/api/me', { method: 'PUT', body: b });
export const getCart = () => request('/api/cart');
export const listOrders = () => request('/api/orders');

/** Streams Genie events. onEvent gets each parsed JSON event. Returns when the stream ends. */
export async function chat(messages, onEvent, signal) {
  const res = await fetch(BASE + '/api/genie/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${getToken()}` },
    body: JSON.stringify({ messages }),
    signal,
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.message || `Chat failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (block.startsWith('data:')) {
        try { onEvent(JSON.parse(block.slice(5).trim())); } catch { /* ignore a malformed block */ }
      }
    }
  }
}

/** Live order updates (SSE over fetch so the Authorization header can be sent). Resolves when the stream ends. */
export async function trackStream(onEvent, signal) {
  const res = await fetch(BASE + '/api/orders/stream', { headers: { authorization: `Bearer ${getToken()}` }, signal });
  if (!res.ok) throw new Error(`Tracking stream failed (${res.status})`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (block.startsWith('data:')) { try { onEvent(JSON.parse(block.slice(5).trim())); } catch { /* skip */ } }
    }
  }
}
