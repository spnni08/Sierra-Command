// POST /backtest/run — triggers a real backtest (see ../backtest/engine.js).
//
// Runs synchronously in one Worker invocation: a handful of candle
// requests, then an in-memory pass over at most a year of 15m bars.
import { runBacktest } from '../backtest/engine.js';

export async function handleBacktestRoute(request, url, env) {
  const path = url.pathname.replace(/^\/backtest/, '');

  if (path === '/run' && request.method === 'POST') {
    return runRoute(request, env);
  }

  return Response.json({ error: 'not_found', path }, { status: 404 });
}

async function runRoute(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 });
  }

  const { strategy_id: strategyId, symbol, start, end, options } = body || {};
  if (!strategyId || !symbol) {
    return Response.json({ error: 'invalid_body', message: 'Expected { strategy_id, symbol, start?, end?, options? }' }, { status: 400 });
  }

  try {
    const result = await runBacktest({ strategyId, symbol, start, end, options: options ?? {} }, env);
    if (result.error) {
      return Response.json({ error: result.error, ...result }, { status: 400 });
    }
    return Response.json({ data: result });
  } catch (err) {
    return Response.json({ error: 'backtest_failed', message: err.message }, { status: 500 });
  }
}
