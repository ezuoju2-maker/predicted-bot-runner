// hyst.mjs — patch leader.mjs in place before the loop.
// 1) fix the typo pick.c -> pick.s (it made the bot sell the leader's spot leg every cycle)
// 2) add hysteresis: keep the symbol we hold when its 7d momentum is within HYST of the best
import fs from 'node:fs';
let s = fs.readFileSync('leader.mjs', 'utf8');
s = s.replace('it.symbol === pick.c;', 'it.symbol === pick.s;');
const anchor = '  const pick = sc[0];';
if (!s.includes('const HYST') && s.includes(anchor)) {
  const block = [
    '  let pick = sc[0];',
    "  const HYST = Number(process.env.HYST || '0.03');",
    '  if (pick) { for (const h of held) {',
    "    const hb = String(h.symbol).replace('-PERP.HYPERLIQUID', '-USD');",
    '    const cand = sc.find((x) => x.s === hb);',
    "    if (cand && cand.r >= pick.r - HYST) { console.log('keep held', hb, 'over', pick.s); pick = cand; break; }",
    '  } }',
  ].join('\n');
  s = s.replace(anchor, block);
}
fs.writeFileSync('leader.mjs', s);
console.log('hyst patched', s.includes('const HYST'), s.includes('pick.s;'));
