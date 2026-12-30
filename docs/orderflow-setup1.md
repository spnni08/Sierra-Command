# Orderflow Setup 1: Regeln und Backtest

Stand 30.12.2026. BTC, ETH und SOL (Binance USDⓈ-M Futures), 01.01.2025 bis 29.12.2026.

**Ergebnis: kein belastbarer Vorteil.** Über beide Jahre war keine der 24 getesteten Kombinationen (Stop, Zeitebene, Einstieg, Ziel) nach Futures-Gebühren im Plus. Die Strategie ist eingetragen, aber inaktiv (`active = 0`).

## Daten

Offizielle aggTrades-Tagesdateien von Binance, jede gegen ihre SHA-256-Prüfsumme geprüft. Jeder Trade trägt die Aggressor-Seite; Delta und VPOC sind damit gerechnet, nicht geschätzt.

- Gegenprobe mit Binances eigenen 1-Minuten-Kerzen (BTC und ETH 12/2025, alle drei 07/2026 und 11/2026): Tagesvolumen und Kaufvolumen weichen höchstens 0,003 % ab.
- Lücken: 27 Minuten am 27.10.2026 und 19 Minuten am 29.08.2025, an allen drei Märkten gleich. Bei SOL gibt es am 16.07.2025 einen Sprung in den Trade-IDs. Nichts wurde aufgefüllt.
- Je ein Trade pro Markt wurde unabhängig aus den Rohdaten nachgerechnet (Kerzen, Delta, VPOC, Einstieg, Ausgang) und stimmte.

## Regeln und Startwerte

Short läuft über denselben Code auf gespiegelten Kerzen. Die Zahlen sind Annahmen, weil die Regeln keine nennen. Sie stehen in `DEFAULT_PARAMS` (`worker/src/backtest/orderflow/setup1.js`).

| Regel | Umsetzung |
|---|---|
| Daily-Support | Tagestief, tiefer als je 2 Tage davor und danach, höchstens 30 Tage alt, seither kein Schlusskurs darunter. Zone = untere Lunte der Tageskerze |
| Ungefüllter LVN | gestriges Tagesprofil (UTC), Bereich unter 35 % des Durchschnittsvolumens zwischen zwei Volumenbergen, heute noch nicht gehandelt |
| Fallende Kerze in die Zone | öffnet über der Zone, läuft hinein, schließt nicht darunter |
| Deutlicher Delta-Wechsel | Vorkerze höchstens −10 %, Umkehrkerze mindestens +10 % Delta am Volumen |
| Schluss über dem VPOC | VPOC der Umkehrkerze, Preisstufen 5 / 0,20 / 0,01 USDT (BTC / ETH / SOL) |
| Einstieg | Kerzenschluss, oder Limit eine Preisstufe über dem VPOC (3 Kerzen gültig) |
| Stop | 0,25 ATR(14) unter der Zone; bei Zone höher als 2 ATR(14): 0,1 ATR unter dem Tief der Umkehrkerze |
| TP A | 2R oder 3R |
| TP B | nächster Magnet ab 1R: ungetesteter Tages-VPOC (30 Tage), Zero Print oder unfertiges Hoch (288 Kerzen) |

Ein Trade zugleich je Markt und Richtung. Trifft eine Minute Stop und Ziel, zählt der Stop.

Kosten je Seite: Futures = 0,05 % Taker plus halber Spread aus `crypto-costs.js`; App = das bestehende Modell mit 0,1 % Spot-Gebühr. Für Limit-Einstiege gilt vorsichtig dieselbe Gebühr. Funding ist nicht enthalten.

## Ergebnisse

R = Gewinn oder Verlust im Verhältnis zum Risiko, Durchschnitt je Trade. Trefferquote nach Futures-Gebühren. Ein t-Wert unter etwa 2 ist nicht von Zufall zu unterscheiden.

### Stop und Zeitebene (Einstieg Kerzenschluss, 2R)

| Stop | Zeitebene | Jahr | Trades | Trefferquote | ohne Kosten | t-Wert | Futures-Gebühren | Kostenmodell der App |
|---|---|---|--:|--:|--:|--:|--:|--:|
| Startwerte (enger Stop bei Zone > 2 ATR) | 5 min | 2025 | 476 | 31 % | −0,01 R | −0,2 | −0,85 R | −1,53 R |
| Startwerte (enger Stop bei Zone > 2 ATR) | 5 min | 2026 | 508 | 31 % | +0,05 R | +0,7 | −1,04 R | −1,89 R |
| Startwerte (enger Stop bei Zone > 2 ATR) | 15 min | 2025 | 242 | 32 % | −0,03 R | −0,3 | −0,46 R | −0,81 R |
| Startwerte (enger Stop bei Zone > 2 ATR) | 15 min | 2026 | 221 | 30 % | −0,10 R | −1,1 | −0,65 R | −1,08 R |
| Stop immer unter der Zone | 5 min | 2025 | 176 | 35 % | +0,00 R | +0,0 | −0,12 R | −0,21 R |
| Stop immer unter der Zone | 5 min | 2026 | 176 | 40 % | +0,20 R | +1,8 | +0,08 R | −0,01 R |
| Stop immer unter der Zone | 15 min | 2025 | 129 | 29 % | −0,17 R | −1,4 | −0,27 R | −0,36 R |
| Stop immer unter der Zone | 15 min | 2026 | 112 | 33 % | −0,03 R | −0,2 | −0,12 R | −0,19 R |

Mit dem Startwert „sehr breit = über 2 ATR“ bekommen 92 % der 5-min-Trades den engen Stop, denn Tageslunten sind an 5-min-Kerzen gemessen fast immer breit. Das Risiko beträgt dann im Median nur rund 0,2 % des Kurses, und die Gebühren kosten im Median 0,64 R je Trade.

Die Variante „Stop immer unter der Zone“ kam erst dazu, nachdem die Ergebnisse von 2026 bekannt waren. 2025 wurde danach als unbekannte Gegenprobe geladen. Der Vorteil von 2026 hat sich dort nicht bestätigt.

### Je Markt (5 min, Kerzenschluss, 2R, Stop unter der Zone)

| Markt | Jahr | Trades | Trefferquote | ohne Kosten | t-Wert | Futures-Gebühren | Kostenmodell der App |
|---|---|--:|--:|--:|--:|--:|--:|
| BTC | 2025 | 64 | 39 % | +0,12 R | +0,7 | −0,05 R | −0,18 R |
| BTC | 2026 | 62 | 40 % | +0,21 R | +1,1 | +0,09 R | −0,02 R |
| ETH | 2025 | 61 | 28 % | −0,21 R | −1,3 | −0,30 R | −0,37 R |
| ETH | 2026 | 68 | 44 % | +0,32 R | +1,8 | +0,19 R | +0,09 R |
| SOL | 2025 | 51 | 37 % | +0,12 R | +0,6 | +0,01 R | −0,05 R |
| SOL | 2026 | 46 | 35 % | +0,01 R | +0,0 | −0,08 R | −0,14 R |

### Einstieg und Ziel (5 min, Stop unter der Zone)

| Einstieg | Ziel | Jahr | Trades | Trefferquote | ohne Kosten | t-Wert | Futures-Gebühren | Kostenmodell der App |
|---|---|---|--:|--:|--:|--:|--:|--:|
| Kerzenschluss | 2R | 2025 | 176 | 35 % | +0,00 R | +0,0 | −0,12 R | −0,21 R |
| Kerzenschluss | 2R | 2026 | 176 | 40 % | +0,20 R | +1,8 | +0,08 R | −0,01 R |
| Kerzenschluss | 3R | 2025 | 157 | 23 % | −0,16 R | −1,2 | −0,28 R | −0,37 R |
| Kerzenschluss | 3R | 2026 | 152 | 31 % | +0,22 R | +1,5 | +0,11 R | +0,02 R |
| Kerzenschluss | Magnet | 2025 | 194 | 44 % | −0,03 R | −0,4 | −0,15 R | −0,24 R |
| Kerzenschluss | Magnet | 2026 | 172 | 47 % | +0,14 R | +1,4 | +0,03 R | −0,06 R |
| Limit über VPOC | 2R | 2025 | 153 | 36 % | +0,04 R | +0,3 | −0,09 R | −0,18 R |
| Limit über VPOC | 2R | 2026 | 163 | 40 % | +0,20 R | +1,8 | +0,07 R | −0,03 R |
| Limit über VPOC | 3R | 2025 | 141 | 24 % | −0,12 R | −0,9 | −0,24 R | −0,34 R |
| Limit über VPOC | 3R | 2026 | 150 | 34 % | +0,34 R | +2,2 | +0,21 R | +0,12 R |
| Limit über VPOC | Magnet | 2025 | 166 | 46 % | +0,01 R | +0,1 | −0,12 R | −0,21 R |
| Limit über VPOC | Magnet | 2026 | 159 | 48 % | +0,17 R | +1,6 | +0,03 R | −0,08 R |

### Je Zonenart (5 min, Kerzenschluss, 2R, Stop unter der Zone)

| Zone | Jahr | Trades | Trefferquote | ohne Kosten | t-Wert | Futures-Gebühren | Kostenmodell der App |
|---|---|--:|--:|--:|--:|--:|--:|
| Daily-Support/-Widerstand | 2025 | 136 | 34 % | −0,03 R | −0,3 | −0,10 R | −0,14 R |
| Daily-Support/-Widerstand | 2026 | 146 | 36 % | +0,08 R | +0,6 | +0,01 R | −0,04 R |
| LVN von gestern | 2025 | 40 | 38 % | +0,12 R | +0,5 | −0,18 R | −0,42 R |
| LVN von gestern | 2026 | 30 | 60 % | +0,80 R | +2,9 | +0,43 R | +0,15 R |

LVN-Zonen schnitten ohne Kosten in beiden Jahren besser ab als Daily-Zonen. Bei 70 Trades in zwei Jahren und einem Minus nach Gebühren in 2025 ist das ein Hinweis, kein Beleg.

## Grenzen

- Der Backtest läuft offline, nicht über `POST /backtest/run`: Der Worker hat keine Trade-Daten.
- Es gibt noch keinen Absender für Live-Signale. Binance blockiert die IPs des Cloudflare-Workers.
- „Robuste“ Zonen erkennt das Auge anders als diese Definition. Getestet ist die Tabelle oben, nicht Marvins eigene Auswahl im Chart.

## Wiederholen

```
cd worker
node scripts/orderflow/build-footprints.mjs --from 2025-12-01 --to 2026-12-29 --out /tmp/fp
node scripts/orderflow/verify-footprints.mjs --data /tmp/fp --month 2026-11
node scripts/orderflow/run-backtest.mjs --data /tmp/fp --symbol BTCUSDT --from 2026-01-01 --out /tmp/btc.json
# Stop immer unter der Zone:  --params '{"wideZoneAtr":1e9}'
```
