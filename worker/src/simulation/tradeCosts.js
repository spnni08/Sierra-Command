// Costs of a demo trade, charged once when it closes — the same model as the
// backtest (../backtest/engine.js): crypto pays half the spread plus the taker
// fee on each side.
import { marketSymbol } from '../market/exchangeCandles.js';
import { halfSpreadPrice as cryptoHalfSpread, takerFee } from './crypto-costs.js';
import { halfSpreadPrice as forexHalfSpread } from './oanda-costs.js';

export function tradeCosts({ symbol, source, entry, volume }, exitPrice) {
  // Both fills of a simulated forex/index trade already contain the spread
  // (execution-engine.js, checkOpenTrades.js) and there is no commission.
  if (source === 'oanda_demo_simulated') return 0;
  const crypto = marketSymbol(symbol);
  if (crypto) {
    return [entry, exitPrice].reduce(
      (sum, price) => sum + cryptoHalfSpread(crypto, price) * volume + takerFee(crypto, price * volume),
      0
    );
  }
  // A forex signal from the webhook enters at the mid price; its exit already
  // contains the spread.
  return forexHalfSpread(symbol) * volume;
}

/** What a closed trade stores: exit price, costs, and `pnl` after costs. */
export function closeResult(trade, exitPrice) {
  const move = trade.direction === 'long' ? exitPrice - trade.entry : trade.entry - exitPrice;
  const costs = tradeCosts(trade, exitPrice);
  return { exitPrice, costs, pnl: move * trade.volume - costs };
}
