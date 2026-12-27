// Live order tracking (G3). One watcher per open SSE connection. It polls the user's recent orders
// and pushes an event only when something changed, so the chat can show "Your order is being prepared".
export function createOrderWatcher({ user, service, emit, intervalMs = 2000 }) {
  const seen = new Map(); // order_id -> status
  let primed = false;
  let timer = null;
  let busy = false;

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const orders = await service.recentOrders(user);
      for (const o of orders) {
        const prev = seen.get(o.order_id);
        seen.set(o.order_id, o.status);
        if (!primed) continue; // first pass only records the current state
        if (prev === undefined || prev !== o.status) emit({ type: 'order', order: o, previous_status: prev ?? null });
      }
      primed = true;
    } catch (e) {
      emit({ type: 'error', message: 'tracking temporarily unavailable' });
    } finally {
      busy = false;
    }
  }

  return {
    tick,
    start() { emit({ type: 'ready' }); tick(); timer = setInterval(tick, intervalMs); },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}
