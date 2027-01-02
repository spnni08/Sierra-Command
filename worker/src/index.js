import { handleBinanceRoute } from './routes/binance.js';
import { handleOandaRoute } from './routes/oanda.js';
import { handleCoinGeckoRoute } from './routes/coingecko.js';
import { handleTwelveDataRoute } from './routes/twelvedata.js';
import { handleQuotesRoute } from './routes/quotes.js';
import { handleApiRoute } from './routes/api.js';
import { handlePublicRoute } from './routes/public.js';
import { handleSimulationRoute } from './routes/simulation.js';
import { handleWebhookRoute } from './routes/webhook.js';
import { handleBacktestRoute } from './routes/backtest.js';
import { handleStatsRoute } from './routes/stats.js';
import { handleWavescoutPriceRoute } from './routes/wavescout-price.js';
import { withCors, handlePreflight } from './cors.js';
import { checkOpenTrades } from './cron/checkOpenTrades.js';
import { getForwardStatus, runForwardTests } from './forward/runForwardTests.js';
import { checkHistorySource, getHistoryStatus } from './market/exchangeCandles.js';
import { isPublicPath, checkBearerToken, unauthorized } from './auth.js';

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return handlePreflight(request, env);
    }

    const url = new URL(request.url);
    let response;

    // Single-user bearer-token gate: everything except the explicitly public
    // prefixes (see auth.js's PUBLIC_PREFIXES) requires
    // `Authorization: Bearer <API_ACCESS_TOKEN>`. /webhook is inbound from an
    // external signal source (TradingView), not the frontend, so it checks
    // its own separate secret instead — see routes/webhook.js's
    // checkWebhookSecret and its comment for why. Checked before any route
    // handler runs, so an unauthenticated request never reaches D1 or an
    // upstream call.
    if (!isPublicPath(url.pathname) && !url.pathname.startsWith('/webhook')) {
      if (!(await checkBearerToken(request, env))) {
        return withCors(unauthorized(), request, env);
      }
    }

    // /webhook/<strategy> is called by an external signal source (TradingView
    // alerts), never by the frontend, so it can't carry the frontend's
    // Authorization bearer token — TradingView alert bodies only support a
    // fixed JSON body, no custom headers or query-param configuration beyond
    // the URL itself. The secret check therefore lives inside
    // routes/webhook.js's checkWebhookSecret (a "secret" field read from the
    // JSON payload, timing-safe compared against WEBHOOK_SECRET), not here —
    // it needs to run after the payload is parsed, and needs
    // WEBHOOK_SECRET_ENFORCED to decide warn-only vs. hard-401, both of which
    // are payload/route-specific concerns this top-level dispatcher doesn't
    // otherwise have.
    try {
      if (url.pathname === '/health') {
        response = await getHealth(env);
      } else if (url.pathname.startsWith('/binance')) {
        response = await handleBinanceRoute(request, url, env);
      } else if (url.pathname.startsWith('/oanda')) {
        response = await handleOandaRoute(request, url, env);
      } else if (url.pathname.startsWith('/coingecko')) {
        response = await handleCoinGeckoRoute(request, url, env);
      } else if (url.pathname.startsWith('/twelvedata')) {
        response = await handleTwelveDataRoute(request, url, env);
      } else if (url.pathname.startsWith('/quotes')) {
        response = await handleQuotesRoute(request, url, env);
      } else if (url.pathname.startsWith('/api/public')) {
        response = await handlePublicRoute(url, env);
      } else if (url.pathname.startsWith('/api')) {
        response = await handleApiRoute(request, url, env);
      } else if (url.pathname.startsWith('/simulation')) {
        response = await handleSimulationRoute(request, url, env);
      } else if (url.pathname.startsWith('/webhook')) {
        response = await handleWebhookRoute(request, url, env);
      } else if (url.pathname.startsWith('/backtest')) {
        response = await handleBacktestRoute(request, url, env);
      } else if (url.pathname.startsWith('/stats')) {
        response = await handleStatsRoute(request, url, env);
      } else if (url.pathname.startsWith('/wavescout')) {
        response = await handleWavescoutPriceRoute(request, url, env);
      } else {
        response = Response.json({ error: 'not_found' }, { status: 404 });
      }
    } catch (err) {
      response = Response.json({ error: 'internal_error', message: err.message }, { status: 500 });
    }

    return withCors(response, request, env);
  },

  // Scheduled via wrangler.toml [triggers].crons: first close demo
  // trades whose SL/TP was hit, then evaluate newly closed 15m bars for the
  // forward tests (moves trailing stops, opens new demo trades).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCron(env));
  },
};

async function runCron(env) {
  for (const job of [checkOpenTrades, runForwardTests, checkHistorySource]) {
    try {
      const { errors } = await job(env);
      if (errors.length > 0) console.error(`${job.name}: ${errors.join(' | ')}`);
    } catch (err) {
      console.error(`${job.name} cron failed:`, err);
    }
  }
}

// forward_tests shows the last evaluated 15m bar per market (UTC), so a
// standstill like the one from 2026-11-06 is visible from outside.
async function getHealth(env) {
  let forwardTests = null;
  let history = null;
  try {
    forwardTests = await getForwardStatus(env);
    history = await getHistoryStatus(env);
  } catch {
    // health must answer even without a database
  }
  return Response.json({ status: 'ok', service: 'sierra-command-worker', forward_tests: forwardTests, backtest_history: history });
}
