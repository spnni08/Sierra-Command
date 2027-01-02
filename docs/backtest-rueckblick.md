# Backtest-Rückblick für die 0.9 Library

Der Ordner „Backtest“ in der [0.9 Library](https://github.com/spnni08/0-9libary) zeigt Rückblicke pro Kalenderwoche, Monat und Quartal. Die Zahlen kommen von hier. Es sind nur simulierte Trades, nie echte.

## Ablauf

`.github/workflows/backtest-rueckblick.yml` läuft jeden Tag um 06:23 und 12:23 UTC:

1. Lädt die Binance-Trades (USDⓈ-M Futures) der neuen Tage für BTC, ETH und SOL.
2. Rechnet alle Backtests ab 01.01.2026 neu (`worker/scripts/rueckblick/build-report.mjs`).
3. Legt `backtest.json` im Branch `backtest-daten` ab. Der Branch hat immer genau einen Commit.

Die App lädt die Datei direkt von GitHub. Dafür muss dieses Repo öffentlich bleiben. Cloudflare und Secrets sind nicht beteiligt.

Der erste Lauf lädt ein ganzes Jahr und dauert länger. Danach liegen die Tage im Actions-Cache. Von Hand starten: Actions → Backtest-Rückblick → Run workflow.

## Was gerechnet wird

| Strategie | Kerzen | Regeln |
|---|---|---|
| `crypto_ict_smc`, `_sl` | 15 min | Adapter und Ausstiege aus `worker/src`, unverändert |
| `ict_sweep_mss`, `_sl` | 15 min | ebenso, mit den Standardwerten des Adapters |
| `orderflow_setup1` | 5 min | `DEFAULT_PARAMS`, Einstieg bei Kerzenschluss, Ziel 2R. Ausgeschaltet, zählt in der App nicht in die Summen |

Nicht dabei: `ict_mtf_discretionary` (KI-Entscheidungen lassen sich nicht nachspielen).

- **Ergebnis in R** nach Kosten: je Seite 0,05 % Futures-Gebühr plus halber Spread aus `crypto-costs.js`. Funding fehlt.
- Ein Trade zählt zu dem Tag (Berliner Zeit), an dem er geschlossen wurde. Offene Trades zählen noch nicht.
- Trifft eine Kerze Stop und Ziel, zählt der Stop.
- Werte aus `strategy_settings` in D1 kennt der Lauf nicht, er nutzt die Standardwerte im Code.
- Der Backtest in Sierra Command selbst (`POST /backtest/run`) nutzt dieselbe Simulation, aber Spot-Kerzen von Coinbase und als Vorgabe Spot-Gebühren (0,1 % je Seite). Er kommt deshalb auf andere Zahlen. Die Kerzen legt `.github/workflows/backtest-kerzen.yml` alle 6 Stunden im Branch `kerzen-daten` ab.

Neue Strategie: in `STRATEGIES` in `build-report.mjs` eintragen. Sie braucht einen Adapter in `worker/src/backtest/adapters.js`.

## `ict_sweep_mss`: zwei Fehler im Adapter behoben

Bis zum 30.12.2026 machte die Strategie im Rückblick 2026 nur 2 Trades. Zwei Ursachen:

1. **FVG zu spät gesucht.** Der Adapter prüfte nie die Lücke, die die Displacement-Kerze selbst hinterlässt. In rund 60 % der Fälle bricht genau diese Kerze die Struktur, dann war gar kein FVG möglich. Von 1.478 Setups mit MSS (Kerzen ab 12/2025) fanden nur 82 ein FVG, jetzt 1.245.
2. **Verluste aussortiert.** Lief eine Kerze durch den Einstieg und weiter durch FVG oder Sweep-Tief, galt das Setup als ungültig. Die Limit-Order wäre da aber schon gefüllt. Solche Trades zählen jetzt; erreicht die Einstiegskerze den Stop, ist es ein Verlust.

Ergebnis auf 15-min-Kerzen, BTC, ETH und SOL zusammen, Kosten wie oben:

| | Trades vorher | Trades jetzt | Treffer | vor Kosten | nach Kosten |
|---|---|---|---|---|---|
| 2025 | 6 | 199 | 30,7 % | +7,6 R | −41,4 R |
| 2026 | 2 | 209 | 22,5 % | −52,4 R | −121,2 R |
| 2025, Stop nachgezogen | 6 | 199 | 31,7 % | +10,1 R | −38,9 R |
| 2026, Stop nachgezogen | 2 | 209 | 20,6 % | −38,2 R | −107,1 R |

Die Strategie zeigt damit in keinem der beiden Jahre einen Vorteil nach Kosten.
