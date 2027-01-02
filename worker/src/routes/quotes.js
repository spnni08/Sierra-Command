import { getQuote, QUOTE_SYMBOLS } from '../market/quotes.js';

// GET /quotes?symbol=BTC,EURUSD -> { data: { quotes: { BTC: {...}|null, ... } } }
// Always 200 for known symbols: one failing source must not take the others
// down with it. See market/quotes.js for the shape of a quote.
export async function handleQuotesRoute(request, url, env) {
  if (url.pathname !== '/quotes' || request.method !== 'GET') {
    return Response.json({ error: 'not_found', path: url.pathname }, { status: 404 });
  }
  const symbols = [...new Set((url.searchParams.get('symbol') || '').toUpperCase().split(',').map((s) => s.trim()).filter(Boolean))];
  const unsupported = symbols.filter((s) => !QUOTE_SYMBOLS.includes(s));
  if (symbols.length === 0 || unsupported.length > 0) {
    return Response.json({ error: 'unsupported_symbol', symbol: unsupported.join(','), supported: QUOTE_SYMBOLS }, { status: 400 });
  }
  const quotes = await Promise.all(symbols.map((s) => getQuote(s, env)));
  return Response.json({ data: { quotes: Object.fromEntries(symbols.map((s, i) => [s, quotes[i]])) } });
}
