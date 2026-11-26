-- =============================================================================
-- A/B Testing Lab — aggregating experiment results from raw event logs
-- Dialect: SQLite 3.25+ (window functions). Runs against the synthetic
-- tables created by analysis.py:
--
--   assignments(user_id, experiment_id, variant, assigned_at)
--   events(event_id, user_id, event_name, event_time, revenue)
--     event_name ∈ checkout_view, begin_checkout, payment_info, purchase
--
-- Analysis rules (match the experiment design in README.md):
--   * unit of analysis = user; a user's FIRST assignment defines their variant
--   * users who were exposed to BOTH variants are excluded (contamination)
--   * a conversion = at least one purchase within 7 days after assignment
--   * duplicate purchase events count once (COUNT DISTINCT user)
-- =============================================================================


-- name: assignment_counts
-- Sample-ratio-mismatch input: raw assignment counts and contamination by variant.
SELECT
    variant,
    COUNT(DISTINCT user_id)                                       AS assigned_users,
    ROUND(100.0 * COUNT(DISTINCT user_id)
          / SUM(COUNT(DISTINCT user_id)) OVER (), 2)              AS pct_of_users
FROM assignments
WHERE experiment_id = 'checkout_redesign'
GROUP BY variant
ORDER BY variant;


-- name: conversion_by_variant
-- Visitors and converters per variant — the inputs to the two-proportion z-test.
WITH ranked AS (
    SELECT user_id, variant, assigned_at,
           ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY assigned_at) AS rn
    FROM assignments
    WHERE experiment_id = 'checkout_redesign'
),
contaminated AS (
    SELECT user_id
    FROM assignments
    WHERE experiment_id = 'checkout_redesign'
    GROUP BY user_id
    HAVING COUNT(DISTINCT variant) > 1
),
exposed AS (
    SELECT r.user_id, r.variant, r.assigned_at
    FROM ranked r
    LEFT JOIN contaminated c ON c.user_id = r.user_id
    WHERE r.rn = 1 AND c.user_id IS NULL
),
converters AS (
    SELECT DISTINCT e.user_id
    FROM events e
    JOIN exposed x ON x.user_id = e.user_id
    WHERE e.event_name = 'purchase'
      AND e.event_time >= x.assigned_at
      AND e.event_time <  datetime(x.assigned_at, '+7 days')
)
SELECT
    x.variant,
    COUNT(*)                                        AS visitors,
    COUNT(cv.user_id)                               AS conversions,
    ROUND(1.0 * COUNT(cv.user_id) / COUNT(*), 5)    AS conversion_rate
FROM exposed x
LEFT JOIN converters cv ON cv.user_id = x.user_id
GROUP BY x.variant
ORDER BY x.variant;


-- name: funnel_by_variant
-- Step-by-step checkout funnel (users reaching each step within the window).
WITH exposed AS (
    SELECT user_id, variant, assigned_at FROM (
        SELECT user_id, variant, assigned_at,
               ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY assigned_at) AS rn,
               MIN(variant) OVER (PARTITION BY user_id)                    AS v_min,
               MAX(variant) OVER (PARTITION BY user_id)                    AS v_max
        FROM assignments WHERE experiment_id = 'checkout_redesign'
    ) WHERE rn = 1 AND v_min = v_max   -- single-variant users only (SQLite lacks COUNT(DISTINCT) OVER)
),
steps AS (
    SELECT x.variant, x.user_id,
           MAX(CASE WHEN e.event_name = 'checkout_view'  THEN 1 ELSE 0 END) AS viewed,
           MAX(CASE WHEN e.event_name = 'begin_checkout' THEN 1 ELSE 0 END) AS began,
           MAX(CASE WHEN e.event_name = 'payment_info'   THEN 1 ELSE 0 END) AS paid_info,
           MAX(CASE WHEN e.event_name = 'purchase'       THEN 1 ELSE 0 END) AS purchased
    FROM exposed x
    LEFT JOIN events e
           ON e.user_id = x.user_id
          AND e.event_time >= x.assigned_at
          AND e.event_time <  datetime(x.assigned_at, '+7 days')
    GROUP BY x.variant, x.user_id
)
SELECT variant,
       SUM(viewed)                                          AS checkout_view,
       SUM(began)                                           AS begin_checkout,
       SUM(paid_info)                                       AS payment_info,
       SUM(purchased)                                       AS purchase,
       ROUND(1.0 * SUM(began) / NULLIF(SUM(viewed), 0), 4)     AS view_to_begin,
       ROUND(1.0 * SUM(paid_info) / NULLIF(SUM(began), 0), 4)  AS begin_to_payment,
       ROUND(1.0 * SUM(purchased) / NULLIF(SUM(paid_info), 0), 4) AS payment_to_purchase
FROM steps
GROUP BY variant
ORDER BY variant;


-- name: daily_cumulative_conversion
-- Cumulative conversion rate by assignment day (for spotting novelty effects
-- and — importantly — NOT for stopping the test early when p dips below 0.05).
WITH exposed AS (
    SELECT user_id, variant, assigned_at FROM (
        SELECT user_id, variant, assigned_at,
               ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY assigned_at) AS rn,
               MIN(variant) OVER (PARTITION BY user_id)                    AS v_min,
               MAX(variant) OVER (PARTITION BY user_id)                    AS v_max
        FROM assignments WHERE experiment_id = 'checkout_redesign'
    ) WHERE rn = 1 AND v_min = v_max   -- single-variant users only (SQLite lacks COUNT(DISTINCT) OVER)
),
daily AS (
    SELECT date(x.assigned_at) AS day, x.variant,
           COUNT(*) AS visitors,
           SUM(CASE WHEN EXISTS (
                   SELECT 1 FROM events e
                   WHERE e.user_id = x.user_id AND e.event_name = 'purchase'
                     AND e.event_time >= x.assigned_at
                     AND e.event_time <  datetime(x.assigned_at, '+7 days')
               ) THEN 1 ELSE 0 END) AS conversions
    FROM exposed x
    GROUP BY day, x.variant
)
SELECT day, variant,
       SUM(visitors)    OVER w AS cum_visitors,
       SUM(conversions) OVER w AS cum_conversions,
       ROUND(1.0 * SUM(conversions) OVER w / SUM(visitors) OVER w, 4) AS cum_conversion_rate
FROM daily
WINDOW w AS (PARTITION BY variant ORDER BY day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
ORDER BY day, variant;


-- name: revenue_guardrail
-- Guardrail metric: revenue per visitor and average order value by variant.
WITH exposed AS (
    SELECT user_id, variant, assigned_at FROM (
        SELECT user_id, variant, assigned_at,
               ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY assigned_at) AS rn,
               MIN(variant) OVER (PARTITION BY user_id)                    AS v_min,
               MAX(variant) OVER (PARTITION BY user_id)                    AS v_max
        FROM assignments WHERE experiment_id = 'checkout_redesign'
    ) WHERE rn = 1 AND v_min = v_max   -- single-variant users only (SQLite lacks COUNT(DISTINCT) OVER)
),
purchases AS (
    -- de-duplicate double-fired purchase events by (user, timestamp)
    SELECT DISTINCT e.user_id, e.event_time, e.revenue
    FROM events e JOIN exposed x ON x.user_id = e.user_id
    WHERE e.event_name = 'purchase'
      AND e.event_time >= x.assigned_at AND e.event_time < datetime(x.assigned_at, '+7 days')
)
SELECT x.variant,
       COUNT(DISTINCT x.user_id)                                         AS visitors,
       COUNT(p.user_id)                                                  AS orders,
       ROUND(COALESCE(SUM(p.revenue), 0), 2)                             AS revenue,
       ROUND(COALESCE(SUM(p.revenue), 0) / COUNT(DISTINCT x.user_id), 4) AS revenue_per_visitor,
       ROUND(AVG(p.revenue), 2)                                          AS avg_order_value
FROM exposed x
LEFT JOIN purchases p ON p.user_id = x.user_id
GROUP BY x.variant
ORDER BY x.variant;
