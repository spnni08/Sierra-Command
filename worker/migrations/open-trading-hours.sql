-- Moves the former default trading window (6-22 UTC) to 0-24. Idempotent:
-- does nothing unless both rows still hold exactly the old pair.
UPDATE app_settings
SET value = CASE key WHEN 'trading_hours_start_utc' THEN '0' ELSE '24' END
WHERE key IN ('trading_hours_start_utc', 'trading_hours_end_utc')
  AND (SELECT COUNT(*) FROM app_settings
       WHERE (key = 'trading_hours_start_utc' AND value = '6')
          OR (key = 'trading_hours_end_utc' AND value = '22')) = 2;
