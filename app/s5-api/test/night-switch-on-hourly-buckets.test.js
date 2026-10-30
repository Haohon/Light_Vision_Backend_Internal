import test from 'node:test';
import assert from 'node:assert/strict';
import { analyticsSource } from './helpers/analyticsSource.js';

// The Statistics "Hourly first ON distribution" bars must add up to the On time
// and Late On cards. On 7 Oct the bars after 21:00 summed to 102 beside a Late
// On of 10: 92 on-time lanterns first heard after the grace, already lit (76 on
// s3-gw-58 at 02:00), were placed in the hour they were first heard.
const source = analyticsSource();
const query = source.slice(
  source.indexOf('WITH switched AS ('),
  source.indexOf("CASE turn_on_status WHEN 'on_time' THEN 0 ELSE 1 END"),
);

test('an on-time lantern with no known switch-on time is placed at its scheduled switch-on', () => {
  assert.match(
    query,
    /WHEN d\.turn_on_status = 'on_time'\s+AND d\.turn_on_delay_minutes IS NULL\s+AND d\.expected_on_at IS NOT NULL\s+THEN d\.expected_on_at\s+ELSE d\.first_on_at/,
  );
});

test('the hours are grouped on that switch-on time, not on the first reading', () => {
  assert.match(
    query,
    /GROUP BY date_trunc\('hour', switched_on_at AT TIME ZONE 'Asia\/Kuala_Lumpur'\), turn_on_status/,
  );
  assert.doesNotMatch(query, /GROUP BY date_trunc\('hour', d\.first_on_at/);
});
