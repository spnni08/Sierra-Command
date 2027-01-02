// Backtest der ICT-Strategien auf echten 15-Minuten-Kerzen, Ergebnis in R.
//
// Signale und Regeln kommen unverändert aus den Adaptern und dem
// Strategie-Register. Genutzt vom Rückblick und vom Backtest der App
// (../engine.js); der Forward-Test folgt denselben Regeln Kerze für Kerze.
// Trifft eine Kerze Stop und Ziel, zählt der Stop; höchstens ein offener Trade.
// Auf der Einstiegskerze wird kein Ausstieg geprüft, außer bei Limit-Einstiegen
// (signal.entryPrice): Läuft die Kerze danach bis zum Stop, ist der Trade verloren.
//
// Zwei vorsichtige Annahmen, beide zu Ungunsten des Ergebnisses:
//   - Ein nachgezogener Stop gilt erst ab der nächsten Kerze.
//   - Eröffnet eine Kerze hinter dem Stop, gilt der schlechtere Eröffnungskurs.
import { atr as computeAtr } from '../indicators.js';

function bracket(strategy, signal, entry, dir, atrValue) {
  const { exit } = strategy;
  if (exit.mode === 'levels' || exit.mode === 'levels_trailing') return { stop: signal.slPrice, target: signal.tpPrice };
  const risk = exit.mode === 'trailing' ? atrValue * exit.trailing.atrMult : entry * (exit.slPct / 100);
  return { stop: entry - dir * risk, target: entry + dir * risk * exit.tp2RMultiple };
}

/**
 * @param candles  { timestamp, open, high, low, close }, chronologisch
 * @param from     Trades werden erst ab diesem Zeitpunkt eröffnet (davor nur Vorlauf)
 * @param settings Schwellenwerte der Strategie (strategy_settings.params_json)
 * Rückgabe: Trades ohne Kosten; reason 'period_end' = am Datenende noch offen.
 */
export function simulateCandles({ candles, strategy, adapter, warmupBars, from = -Infinity, settings = {} }) {
  const built = adapter(candles, settings);
  const signalAt = typeof built === 'function' ? built : built.signalAt;
  const trailAnchorAt = built.trailAnchorAt ?? null;
  const { mode } = strategy.exit;
  const atr = mode === 'trailing' ? computeAtr(candles, strategy.exit.trailing.atrLen) : null;
  const barMs = candles.length > 1 ? candles[1].timestamp - candles[0].timestamp : 0;

  const trades = [];
  let open = null;
  const close = (i, exit, reason) => {
    const { dir, anchorStop, ...t } = open;
    trades.push({ ...t, exit, reason, closedAt: candles[i].timestamp + barMs });
    open = null;
  };

  for (let i = warmupBars; i < candles.length; i++) {
    const c = candles[i];
    if (open) {
      const { dir } = open;
      const hitStop = dir > 0 ? c.low <= open.anchorStop : c.high >= open.anchorStop;
      const hitTarget = dir > 0 ? c.high >= open.target : c.low <= open.target;
      if (hitStop) {
        close(i, dir > 0 ? Math.min(c.open, open.anchorStop) : Math.max(c.open, open.anchorStop), 'sl');
      } else if (hitTarget) {
        close(i, open.target, 'tp');
      } else {
        const tighten = (price) => {
          if (Number.isFinite(price)) open.anchorStop = dir > 0 ? Math.max(open.anchorStop, price) : Math.min(open.anchorStop, price);
        };
        if (mode === 'trailing') tighten(c.close - dir * atr[i] * strategy.exit.trailing.atrMult);
        if (mode === 'levels_trailing') {
          if (dir * (c.close - open.entry) >= open.risk) tighten(open.entry);
          const anchor = trailAnchorAt?.(i, open.side);
          if (anchor != null) tighten(anchor);
        }
      }
      continue;
    }
    if (c.timestamp + barMs < from) continue; // Einstieg frühestens bei Kerzenschluss

    for (const side of ['long', 'short']) {
      const signal = signalAt(i, side);
      if (!signal || !strategy.evaluate(signal).legacyPassed) continue;
      const dir = side === 'long' ? 1 : -1;
      const entry = Number.isFinite(signal.entryPrice) ? signal.entryPrice : c.close;
      const { stop, target } = bracket(strategy, signal, entry, dir, atr?.[i]);
      const risk = dir * (entry - stop);
      if (!(risk > 0)) continue;
      open = { side, dir, entry, stop, target, risk, anchorStop: stop, openedAt: c.timestamp + barMs };
      if (Number.isFinite(signal.entryPrice) && (dir > 0 ? c.low <= stop : c.high >= stop)) close(i, stop, 'sl');
      break;
    }
  }
  if (open) close(candles.length - 1, candles.at(-1).close, 'period_end');
  return trades;
}

/** Ergebnis in R nach Kosten; costPct = Gebühr plus halber Spread je Seite. */
export function tradeNetR(t, costPct) {
  const dir = t.side === 'long' ? 1 : -1;
  return (dir * (t.exit - t.entry) - (Math.abs(t.entry) + Math.abs(t.exit)) * costPct) / t.risk;
}
