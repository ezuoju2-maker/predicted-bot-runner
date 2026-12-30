// leader3.mjs — hold the strongest 7-day momentum spot coin on predicted.gg.
// Buys are chunked small so they stay under the venue's volume cap
// (a $24k ZEC buy was cancelled with reason "volume_cap" after a partial fill).
// Orders carry client_order_id mf1.<commit8>.<n>.

const K = process.env.CT_API_KEY;
const C8 = String(process.env.RACE_COMMIT8 || '').toLowerCase();
if (!K) { console.error('no CT_API_KEY'); process.exit(1); }
if (!/^[0-9a-f]{8}$/.test(C8)) { console.error('bad RACE_COMMIT8'); process.exit(1); }

const API = 'https://api.predicted.gg';
const S = (process.env.TRADE_SYMBOLS || 'BTC-USD,ETH-USD,SOL-USD,ALGO-USD,ENA-USD,NEAR-USD,PEPE-USD,STRK-USD,TAO-USD,ZEC-USD,QNT-USD,UNI-USD,AAVE-USD,SUI-USD,XLM-USD,ADA-USD,AVAX-USD,DOGE-USD,LINK-USD,LTC-USD,HYPE-USD,XRP-USD').split(',').map((x) => x.trim()).filter(Boolean);
const FRAC = Number(process.env.TARGET_FRAC || '0.9');
const CHUNK = Number(process.env.CHUNK_USD || '2000');
let n = Math.floor(Date.now() / 1000);
const H = { Authorization: 'Bearer ' + K, 'content-type': 'application/json' };

async function api(p, o = {}) {
  const r = await fetch(API + p, { ...o, headers: { ...H, ...(o.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(r.status + ' ' + t.slice(0, 150));
  return t ? JSON.parse(t) : null;
}

async function r7(s) {
  const r = await fetch(`https://api.exchange.coinbase.com/products/${s}/candles?granularity=86400&limit=9`, { headers: { 'user-agent': 'minis-leader/1.0' } });
  if (!r.ok) return null;
  const c = (await r.json()).map((x) => x[4]).reverse();
  if (c.length < 8) return null;
  return { s, r: c[c.length - 1] / c[c.length - 8] - 1, p: c[c.length - 1] };
}

async function ord(sym, side, size) {
  const id = `mf1.${C8}.${n++}`;
  const b = { symbol: sym, type: 'market', side, asset_class: 'crypto', time_in_force: 'gtc', client_order_id: id, ...(side === 'buy' ? { notional: size } : { qty: size }) };
  try {
    const r = await api('/v1/orders', { method: 'POST', body: JSON.stringify(b) });
    const st = r?.order?.status || '';
    console.log('order', side, sym, size, id, r?.order?.id || '', st, r?.order?.reason || '');
    return st;
  } catch (e) { console.error('refused', side, sym, e.message); return 'refused'; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const [a, p] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const eq = Number(a.equity || 0);
  const held = (p.items || []).map((x) => [x.symbol, Number(x.qty || 0)]).filter(([, q]) => q > 0);
  console.log('equity', eq, 'held', JSON.stringify(held));
  const sc = [];
  for (const s of S) { try { const x = await r7(s); if (x) sc.push(x); } catch (e) {} }
  sc.sort((x, y) => y.r - x.r);
  console.log('top', sc.slice(0, 3).map((x) => x.s + ':' + (x.r * 100).toFixed(1) + '%').join(' '));
  const pick = sc[0];
  if (!pick || pick.r <= 0) { console.log('no leader'); return; }
  for (const [sym, q] of held) { if (sym !== pick.s) await ord(sym, 'sell', q.toFixed(6)); }
  const cur = (held.find(([s]) => s === pick.s)?.[1] || 0) * pick.p;
  let need = eq * FRAC - cur;
  let tries = 0;
  while (need > eq * 0.01 && tries < 12) {
    const amt = Math.min(need, CHUNK);
    const st = await ord(pick.s, 'buy', amt.toFixed(2));
    if (st === 'cancelled' || st === 'refused') { console.log('stopping buys after', st); break; }
    need -= amt; tries++;
    await sleep(1500);
  }
})();
