import { marketLabel } from './symbols.js';
import { sessionLabel } from './sessions.js';
import { fmtPrice } from './statsFormat.js';
import { fmtUsd } from './pnlFormat.js';

// Marks an activity row as "trade opened" (▸) or "trade closed" (✕), from the
// messages the worker writes: 'Auto-close … TP hit @ …' (checkOpenTrades.js),
// '… eröffnet @ …' (webhook.js), 'Forward-Test …: LONG @ …' (runForwardTests.js).
export function activityMark(message) {
  if (/geschlossen|^Auto-close /.test(message)) return '✕';
  if (/eröffnet @|^Forward-Test .*: (LONG|SHORT) @/.test(message)) return '▸';
  return '·';
}

const CLOSE_REASON = { TP: 'Ziel erreicht', SL: 'Stop erreicht', 'Trailing-SL': 'nachgezogener Stop erreicht' };
const STRATEGY_NAME = {
  crypto_ict_smc: 'Crypto ICT/SMC',
  ict_sweep_mss: 'ICT Sweep',
  ict_mtf_discretionary: 'ICT MTF',
  orderflow_setup1: 'Orderflow Setup 1',
};

const side = (direction) => (direction === 'LONG' ? 'Long' : 'Short');
const price = (text) => fmtPrice(Number(text));
// 'NaN' or a missing number in a message must not become a made-up value.
const isNumber = (text) => text !== '' && Number.isFinite(Number(text));

function strategyName(key) {
  const base = key.replace(/_sl$/, '');
  return (STRATEGY_NAME[base] ?? base.replace(/_/g, ' ')) + (base === key ? '' : ' (SL)');
}

// Reasons of riskEngine.js's describeRiskRejection: decimal comma, no keys.
function reasonText(reason) {
  return reason
    .replace(/Session "(\w+)" nicht in Strategie-Session-Filter \(([^)]*)\)/, (_, current, allowed) =>
      `Session ${sessionLabel(current)} ist für diese Strategie nicht freigegeben (erlaubt: ${allowed.split(', ').map(sessionLabel).join(', ')})`)
    .replace(/(\d)\.(\d)/g, '$1,$2')
    .replace(/-(?=\d+(,\d+)? %)/g, '−');
}

const RULES = [
  [/^Auto-close (\S+) (LONG|SHORT) \S+: (TP|SL|Trailing-SL) hit @ (\S+)(?: \(pnl (-?[\d.]+).*\))?$/, ([, symbol, dir, reason, at, pnl]) =>
    isNumber(at) && `${marketLabel(symbol)} ${side(dir)} geschlossen bei ${price(at)}: ${CLOSE_REASON[reason]}${pnl && isNumber(pnl) ? `, ${fmtUsd(Number(pnl))}` : ''}`],
  [/^Webhook \/webhook\/\S+ (\S+) (LONG|SHORT) \S+ eröffnet @ (\S+) \(.*\)$/, ([, symbol, dir, at]) =>
    isNumber(at) && `${marketLabel(symbol)} ${side(dir)} eröffnet bei ${price(at)}`],
  [/^Forward-Test (.+) (\S+): (LONG|SHORT) @ (\S+) \(SL (\S+), TP (\S+)\)(.*)$/, ([, , symbol, dir, at, sl, tp, rest]) =>
    [at, sl, tp].every(isNumber) && `Forward-Test: ${marketLabel(symbol)} ${side(dir)} eröffnet bei ${price(at)} (Stop ${price(sl)}, Ziel ${price(tp)})${rest}`],
  [/^Forward-Test (.+) (\S+): Signal (LONG|SHORT), aber kein Trade — (.+)$/, ([, strategy, symbol, dir, reason]) =>
    `Forward-Test: ${marketLabel(symbol)} ${side(dir)}-Signal, aber kein Trade: ${reasonText(reason)} · ${strategy}`],
  [/^Webhook \/webhook\/(\S+) (\S+): Signal angenommen, aber kein Trade — (.+)$/, ([, key, symbol, reason]) =>
    `${marketLabel(symbol)}: Signal, aber kein Trade: ${reasonText(reason)} · ${strategyName(key)}`],
  [/^Webhook \/webhook\/(\S+) (\S+): AI-Entscheidung (.+)$/, ([, key, symbol, decision]) =>
    `${marketLabel(symbol)}: KI-Entscheidung ${decision} · ${strategyName(key)}`],
  [/^Webhook \/webhook\/(\S+): (?:(abgelehnt|Warnung) — )?(.+)$/, ([, key, verdict, text]) =>
    `TradingView-Signal für ${strategyName(key)}${VERDICT[verdict] ?? ''}: ${SIGNAL_PROBLEM[text] ?? text}`],
  [/^Payload-Feld "(.+)" fehlt für (\S+) .*$/, ([, field, key]) =>
    `TradingView-Signal für ${strategyName(key)}: Angabe „${field}“ fehlt`],
];

// A warning is logged only, the signal is still processed.
const VERDICT = { abgelehnt: ' abgelehnt', Warnung: ' trotz Warnung verarbeitet' };

const SIGNAL_PROBLEM = {
  'Secret fehlt': 'Passwort fehlt',
  'falsches Secret': 'falsches Passwort',
  'fehlende oder ungültige direction': 'Richtung fehlt oder ist ungültig',
  'fehlendes symbol': 'Markt fehlt',
  'kein gültiger Preis (> 0) im Payload': 'kein gültiger Preis',
  'is_test-Signal ignoriert': 'Testsignal, nicht ausgeführt',
};

/**
 * A worker message in plain words: market names, rounded prices, no ids or
 * internal paths. The stored message stays as it is; one that matches no known
 * form is shown unchanged, minus ids.
 */
export function activityText(message) {
  for (const [pattern, build] of RULES) {
    const match = pattern.exec(message);
    const text = match && build(match);
    if (text) return text;
  }
  return message.replace(/\s\b[a-z][\w-]*-\d{13}-[a-z0-9]{1,6}\b/gi, '');
}
