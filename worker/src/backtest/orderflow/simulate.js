// Simuliert Setup-1-Signale auf 1-Minuten-Kursen (Long; Short über gespiegelte Kerzen).
//
// Konservative Annahmen: Trifft eine Minute Stop und Ziel, zählt der Stop. Ein
// Limit gilt erst als gefüllt, wenn der Kurs es unterschreitet. In der Minute
// einer Limit-Füllung zählt nur der Stop, das Ziel erst ab der nächsten Minute.
import { findMagnet } from './setup1.js';

/** Index der ersten Minute mit t >= time. */
function lowerBound(minutes, time) {
  let a = 0;
  let b = minutes.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (minutes[m].t < time) a = m + 1;
    else b = m;
  }
  return a;
}

/**
 * @param entryMode 'market' (Eröffnung der Minute nach Kerzenschluss) | 'limit' (knapp über dem VPOC)
 * @param target    { r: 2 } | { magnet: true }
 * Rückgabe je Trade: entry/exit/stop/target ohne Kosten, dazu Gründe und Zeiten.
 */
export function simulate({ minutes, signals, ctx, tfMin, entryMode, target, from = -Infinity }) {
  const { params, rowSize } = ctx;
  const tf = tfMin * 60_000;
  const trades = [];
  const skipped = { busy: 0, unfilled: 0, noMagnet: 0, badRisk: 0 };
  let busyUntil = -Infinity;

  for (const s of signals) {
    const signalTime = s.t + tf;
    if (signalTime < from) continue;
    if (signalTime < busyUntil) {
      skipped.busy++;
      continue;
    }
    let m = lowerBound(minutes, signalTime);
    if (m >= minutes.length) break;

    let entry = null;
    let entryIsLimit = false;
    if (entryMode === 'market') {
      entry = minutes[m].o;
    } else {
      const limit = s.vpoc + params.limitOffsetRows * rowSize;
      const expiry = signalTime + params.limitValidBars * tf;
      for (; m < minutes.length && minutes[m].t < expiry; m++) {
        if (minutes[m].o <= limit) entry = minutes[m].o;
        else if (minutes[m].l < limit) {
          entry = limit;
          entryIsLimit = true;
        }
        if (entry !== null) break;
      }
      if (entry === null) {
        skipped.unfilled++;
        continue;
      }
    }

    const risk = entry - s.stop;
    if (!(risk > 0)) {
      skipped.badRisk++;
      continue;
    }
    let tp;
    let magnet = null;
    if (target.magnet) {
      magnet = findMagnet(ctx, s.i, entry, risk * params.magnetMinR);
      if (!magnet) {
        skipped.noMagnet++;
        continue;
      }
      tp = magnet.price;
    } else tp = entry + target.r * risk;

    let exit = null;
    let reason = 'period_end';
    let k = m;
    for (; k < minutes.length; k++) {
      const b = minutes[k];
      if (b.l <= s.stop) {
        // Eröffnet die Minute schon unter dem Stop, gilt der schlechtere Eröffnungskurs.
        exit = k > m ? Math.min(b.o, s.stop) : s.stop;
        reason = 'sl';
        break;
      }
      if (b.h >= tp && !(k === m && entryIsLimit)) {
        exit = tp;
        reason = 'tp';
        break;
      }
    }
    if (exit === null) {
      k = minutes.length - 1;
      exit = minutes[k].c;
    }
    busyUntil = minutes[k].t + 60_000;
    trades.push({ signalTime, openedAt: minutes[m].t, closedAt: minutes[k].t, entry, exit, stop: s.stop, target: tp, risk, reason, magnet: magnet?.type ?? null, zoneType: s.zone.type, wide: s.wide });
  }
  return { trades, skipped };
}

/** Ergebnis eines Trades in R nach Kosten. costPct = Gebühr plus halber Spread je Seite (0.0005 = 0,05 %). */
export function netR(trade, costPct) {
  const gross = trade.exit - trade.entry;
  const cost = (Math.abs(trade.entry) + Math.abs(trade.exit)) * costPct;
  return (gross - cost) / trade.risk;
}

export function summarize(rs) {
  const n = rs.length;
  if (!n) return { n: 0, winRate: null, avgR: null, totalR: 0, profitFactor: null, maxDrawdownR: 0, tStat: null };
  const total = rs.reduce((a, b) => a + b, 0);
  const avg = total / n;
  const sd = Math.sqrt(rs.reduce((a, r) => a + (r - avg) ** 2, 0) / Math.max(1, n - 1));
  const win = rs.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const loss = -rs.filter((r) => r <= 0).reduce((a, b) => a + b, 0);
  let eq = 0;
  let peak = 0;
  let dd = 0;
  for (const r of rs) {
    eq += r;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  return {
    n,
    winRate: rs.filter((r) => r > 0).length / n,
    avgR: avg,
    totalR: total,
    profitFactor: loss > 0 ? win / loss : null,
    maxDrawdownR: dd,
    tStat: sd > 0 ? avg / (sd / Math.sqrt(n)) : null,
  };
}
