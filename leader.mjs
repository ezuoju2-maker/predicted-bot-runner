// leader6.mjs — hold the strongest 7-day momentum coin on predicted.gg. No perp on
// the leader (e.g. STRK-USD) -> buy the spot leg chunked at up to 0.9x equity.
// Original header:
// levered perpetual leg on top of the spot position.
//
// Target: total leader exposure = TARGET_X * equity (default 2.0x).
//   - spot keeps what it has (up to ~0.9x)
//   - the rest is bought as <SYM>-PERP.HYPERLIQUID (5x max margin per venue)
// Buys are chunked (CHUNK_USD) because an opening order is capped at 10% of the
// instrument's last-minute volume; a capped order fills what it can and returns
// reason "volume_cap", so we wait ~65s and try again.
// Orders carry client_order_id mf1.<commit8>.<n>.

const K = process.env.CT_API_KEY;
const C8 = String(process.env.RACE_COMMIT8 || '').toLowerCase();
if (!K) { console.error('no CT_API_KEY'); process.exit(1); }
if (!/^[0-9a-f]{8}$/.test(C8)) { console.error('bad RACE_COMMIT8'); process.exit(1); }

const API = 'https://api.predicted.gg';
const S = (process.env.TRADE_SYMBOLS || 'BTC-USD,ETH-USD,SOL-USD,ALGO-USD,ENA-USD,NEAR-USD,PEPE-USD,STRK-USD,TAO-USD,ZEC-USD,QNT-USD,UNI-USD,AAVE-USD,SUI-USD,XLM-USD,ADA-USD,AVAX-USD,DOGE-USD,LINK-USD,LTC-USD,HYPE-USD,XRP-USD').split(',').map((x) => x.trim()).filter(Boolean);
const TARGET_X = Number(process.env.TARGET_X || '2.0');
const CHUNK = Number(process.env.CHUNK_USD || '1500');
const ATTEMPTS = Number(process.env.ATTEMPTS || '8');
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
    console.log('order', side, sym, size, id, r?.order?.id || '', st, r?.order?.reason || '', 'filled', r?.order?.filled_qty || '');
    return { st, filled: r?.order?.filled_qty || '0', reason: r?.order?.reason || '' };
  } catch (e) { console.error('refused', side, sym, e.message); return { st: 'refused', filled: '0', reason: e.message }; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const [a, p, inst] = await Promise.all([api('/v1/account'), api('/v1/positions'), api('/v1/instruments?asset_class=crypto&limit=500')]);
  const eq = Number(a.equity || 0);
  const perps = new Set((inst.items || []).filter((x) => x.instrument_type === 'perp').map((x) => x.symbol));
  const items = p.items || [];
  const held = items.filter((x) => Number(x.qty || 0) > 0);
  console.log('equity', eq, 'held', JSON.stringify(held.map((x) => [x.symbol, Number(x.qty)])));

  const sc = [];
  for (const s of S) { try { const x = await r7(s); if (x) sc.push(x); } catch (e) {} }
  sc.sort((x, y) => y.r - x.r);
  console.log('top', sc.slice(0, 3).map((x) => x.s + ':' + (x.r * 100).toFixed(1) + '%').join(' '));
  const pick = sc[0];
  if (!pick || pick.r <= 0) { console.log('no leader'); return; }
  const perpSym = pick.s.replace('-USD', '-PERP.HYPERLIQUID');
  const usePerp = perps.has(perpSym);
  console.log('leader', pick.s, 'perp', usePerp ? perpSym : 'none');

  // close anything that is not the leader
  for (const it of held) {
    const isLeaderSpot = it.symbol === pick.c;
    const isLeaderPerp = usePerp && it.symbol === perpSym;
    if (isLeaderSpot || isLeaderPerp) continue;
    await ord(it.symbol, 'sell', Number(it.qty).toFixed(6));
  }

  const spotMv = held.filter((x) => x.symbol === pick.s).reduce((t, x) => t + Number(x.market_value || 0), 0);
  const perpMv = held.filter((x) => x.symbol === perpSym).reduce((t, x) => t + Number(x.market_value || 0), 0);
  const cur = spotMv + perpMv;
  const target = eq * (usePerp ? TARGET_X : Math.min(TARGET_X, 0.9));
  let need = target - cur;
  console.log('exposure', cur.toFixed(0), 'target', target.toFixed(0), 'need', need.toFixed(0));

  // When the leader has no perp (e.g. STRK-USD), buy the spot leg instead:
  // the target is min(TARGET_X, 0.9) * equity and the same chunked buy loop runs.
  const buySym = usePerp ? perpSym : pick.s;
  if (need > eq * 0.01) {
    let tries = 0;
    while (need > eq * 0.01 && tries < ATTEMPTS) {
      const amt = Math.min(need, CHUNK);
      const r = await ord(buySym, 'buy', amt.toFixed(2));
      need -= Number(r.filled || 0) * pick.p;
      tries++;
      if (r.st === 'cancelled' && r.reason === 'volume_cap') { console.log('cap hit, wait 65s; need', need.toFixed(0)); await sleep(65000); continue; }
      if (r.st === 'refused' || r.st === 'rejected') break;
      await sleep(1500);
    }
  } else if (need < -eq * 0.05) {
    // too much exposure: trim the spot leg first
    const q = Math.floor(((-need) / pick.p) * 1e6) / 1e6;
    if (q > 0) await ord(pick.s, 'sell', q.toFixed(6));
  }
  console.log('done, need', need.toFixed(0));
})();
