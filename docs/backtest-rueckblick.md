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

Nicht dabei: `ict_mtf_discretionary` (KI-Entscheidungen lassen sich nicht nachspielen) und `sc_keylevel_sweep` (noch kein Backtest).

- **Ergebnis in R** nach Kosten: je Seite 0,05 % Futures-Gebühr plus halber Spread aus `crypto-costs.js`. Funding fehlt.
- Ein Trade zählt zu dem Tag (Berliner Zeit), an dem er geschlossen wurde. Offene Trades zählen noch nicht.
- Trifft eine Kerze Stop und Ziel, zählt der Stop.
- Werte aus `strategy_settings` in D1 kennt der Lauf nicht, er nutzt die Standardwerte im Code.
- Der Backtest in Sierra Command selbst (`POST /backtest/run`) rechnet mit gröberen CoinGecko-Kerzen und kommt deshalb auf andere Zahlen.

Neue Strategie: in `STRATEGIES` in `build-report.mjs` eintragen. Sie braucht einen Adapter in `worker/src/backtest/adapters.js`.

## Auffällig: `ict_sweep_mss` handelt fast nie

Auf 15-min-Kerzen gab es 2026 nur 2 Trades bei SOL und keinen bei BTC und ETH. Im Datenzeitraum ab 12/2025: Von rund 20.600 Sweeps bleiben nach Displacement und MSS etwa 1.470 übrig. Davon scheitern etwa 1.400 daran, dass kein FVG gefunden wird: Der Adapter sucht es erst ab der zweiten Kerze nach dem Displacement und nur bis zum MSS. Bricht die Displacement-Kerze selbst die Struktur, kann es deshalb kein FVG geben. Hier wurde nichts geändert.
