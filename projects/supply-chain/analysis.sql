-- =============================================================================
-- Supply Chain Intelligence — analytical SQL
-- Dialect: SQLite 3.25+ (window functions). Portable to PostgreSQL / SQL Server
-- with minor date-function changes (julianday → DATE_PART / DATEDIFF).
--
-- Star schema built by run_analysis.py from data/supply_chain_orders.csv:
--   orders              (fact)  one row per sales order
--   warehouses          (dim)   warehouse_id, warehouse_name, region
--   suppliers           (dim)   supplier_id, supplier_name
--   product_categories  (dim)   category_id, category_name, reorder_point
--
-- KPI definitions (identical to the dashboard and to generate_data.py):
--   on-time rate   = delivered orders with actual <= promised / delivered orders
--   late rate      = 1 - on-time rate (delivered orders only)
--   fulfillment days = actual_delivery_date - order_date (delivered orders only)
--   order value    = SUM(order_value) excluding cancelled orders
--   inventory risk = Critical if inventory_level < quantity,
--                    Low if inventory_level < reorder_point, else Healthy
--
-- Each query is preceded by a "-- name:" marker so run_analysis.py can execute
-- and report it individually.
-- =============================================================================


-- name: kpi_summary
-- Headline KPIs using conditional aggregation (CASE inside aggregates).
SELECT
    COUNT(*)                                                         AS total_orders,
    ROUND(SUM(CASE WHEN fulfillment_status <> 'Cancelled' THEN order_value ELSE 0 END), 2)
                                                                     AS total_order_value,
    SUM(CASE WHEN fulfillment_status = 'Delivered' THEN 1 ELSE 0 END) AS delivered_orders,
    ROUND(1.0 * SUM(CASE WHEN fulfillment_status = 'Delivered'
                          AND actual_delivery_date <= promised_delivery_date THEN 1 ELSE 0 END)
          / SUM(CASE WHEN fulfillment_status = 'Delivered' THEN 1 ELSE 0 END), 4) AS on_time_rate,
    ROUND(1.0 * SUM(CASE WHEN fulfillment_status = 'Delivered'
                          AND actual_delivery_date >  promised_delivery_date THEN 1 ELSE 0 END)
          / SUM(CASE WHEN fulfillment_status = 'Delivered' THEN 1 ELSE 0 END), 4) AS late_rate,
    ROUND(AVG(CASE WHEN fulfillment_status = 'Delivered'
                   THEN julianday(actual_delivery_date) - julianday(order_date) END), 2)
                                                                     AS avg_fulfillment_days
FROM orders;


-- name: supplier_ranking
-- Supplier scorecard: CTE + JOIN + RANK() window function.
-- Suppliers need >= 30 delivered orders to be ranked (avoids small-sample noise).
WITH delivered AS (
    SELECT
        o.supplier_id,
        o.order_value,
        julianday(o.actual_delivery_date) - julianday(o.promised_delivery_date) AS days_vs_promise,
        julianday(o.actual_delivery_date) - julianday(o.order_date)             AS fulfillment_days
    FROM orders o
    WHERE o.fulfillment_status = 'Delivered'
),
scorecard AS (
    SELECT
        s.supplier_name,
        COUNT(*)                                                         AS delivered_orders,
        ROUND(AVG(CASE WHEN d.days_vs_promise <= 0 THEN 1.0 ELSE 0.0 END), 4) AS on_time_rate,
        ROUND(AVG(CASE WHEN d.days_vs_promise > 0 THEN d.days_vs_promise END), 2) AS avg_days_late_when_late,
        ROUND(AVG(d.fulfillment_days), 2)                                AS avg_fulfillment_days,
        ROUND(SUM(d.order_value), 2)                                     AS delivered_value
    FROM delivered d
    JOIN suppliers s ON s.supplier_id = d.supplier_id
    GROUP BY s.supplier_name
    HAVING COUNT(*) >= 30
)
SELECT
    RANK() OVER (ORDER BY on_time_rate DESC)                     AS otd_rank,
    supplier_name,
    delivered_orders,
    on_time_rate,
    ROUND(on_time_rate - AVG(on_time_rate) OVER (), 4)           AS vs_supplier_avg,
    avg_days_late_when_late,
    avg_fulfillment_days,
    delivered_value,
    CASE
        WHEN on_time_rate >= 0.88 THEN 'Preferred'
        WHEN on_time_rate >= 0.82 THEN 'Monitor'
        ELSE 'Corrective action'
    END                                                          AS performance_tier
FROM scorecard
ORDER BY otd_rank;


-- name: monthly_trend_mom
-- Monthly volume, value and on-time rate with month-over-month change (LAG).
WITH monthly AS (
    SELECT
        strftime('%Y-%m', order_date)                                        AS month,
        COUNT(*)                                                             AS orders,
        ROUND(SUM(CASE WHEN fulfillment_status <> 'Cancelled' THEN order_value ELSE 0 END), 2) AS order_value,
        AVG(CASE WHEN fulfillment_status = 'Delivered'
                 THEN CASE WHEN actual_delivery_date <= promised_delivery_date THEN 1.0 ELSE 0.0 END
            END)                                                             AS on_time_rate
    FROM orders
    GROUP BY strftime('%Y-%m', order_date)
)
SELECT
    month,
    orders,
    LAG(orders) OVER (ORDER BY month)                                         AS prev_month_orders,
    ROUND(100.0 * (orders - LAG(orders) OVER (ORDER BY month))
          / LAG(orders) OVER (ORDER BY month), 1)                             AS orders_mom_pct,
    order_value,
    ROUND(on_time_rate, 4)                                                    AS on_time_rate,
    ROUND(on_time_rate - LAG(on_time_rate) OVER (ORDER BY month), 4)          AS on_time_mom_change,
    ROUND(AVG(orders) OVER (ORDER BY month ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 1)
                                                                              AS orders_3m_rolling_avg
FROM monthly
ORDER BY month;


-- name: warehouse_comparison
-- Warehouse performance with a within-region rank (PARTITION BY).
WITH wh AS (
    SELECT
        w.region,
        w.warehouse_name,
        COUNT(*)                                                             AS orders,
        SUM(CASE WHEN o.fulfillment_status = 'Delivered' THEN 1 ELSE 0 END)  AS delivered,
        AVG(CASE WHEN o.fulfillment_status = 'Delivered'
                 THEN CASE WHEN o.actual_delivery_date <= o.promised_delivery_date THEN 1.0 ELSE 0.0 END
            END)                                                             AS on_time_rate,
        AVG(CASE WHEN o.fulfillment_status = 'Delivered'
                 THEN julianday(o.actual_delivery_date) - julianday(o.order_date) END) AS avg_fulfillment_days
    FROM orders o
    JOIN warehouses w ON w.warehouse_id = o.warehouse_id
    GROUP BY w.region, w.warehouse_name
)
SELECT
    region,
    warehouse_name,
    orders,
    ROUND(on_time_rate, 4)                                                   AS on_time_rate,
    ROUND(avg_fulfillment_days, 2)                                           AS avg_fulfillment_days,
    RANK() OVER (PARTITION BY region ORDER BY on_time_rate DESC)             AS rank_in_region,
    RANK() OVER (ORDER BY on_time_rate DESC)                                 AS network_rank
FROM wh
ORDER BY network_rank;


-- name: inventory_risk_impact
-- Does low stock at order time predict late delivery? CASE-based risk tiers.
WITH tiered AS (
    SELECT
        o.*,
        CASE
            WHEN o.inventory_level < o.quantity        THEN 'Critical'
            WHEN o.inventory_level < c.reorder_point   THEN 'Low'
            ELSE 'Healthy'
        END AS risk_tier
    FROM orders o
    JOIN product_categories c ON c.category_id = o.category_id
)
SELECT
    risk_tier,
    COUNT(*)                                                                 AS orders,
    ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 1)                      AS pct_of_orders,
    ROUND(AVG(CASE WHEN fulfillment_status = 'Delivered'
                   THEN CASE WHEN actual_delivery_date > promised_delivery_date THEN 1.0 ELSE 0.0 END
              END), 4)                                                       AS late_rate,
    ROUND(AVG(CASE WHEN fulfillment_status = 'Cancelled' THEN 1.0 ELSE 0.0 END), 4) AS cancel_rate
FROM tiered
GROUP BY risk_tier
ORDER BY CASE risk_tier WHEN 'Critical' THEN 1 WHEN 'Low' THEN 2 ELSE 3 END;


-- name: inventory_hotspots
-- Warehouse × category combinations with the most at-risk orders in the last 90 days of data.
WITH bounds AS (SELECT date(MAX(order_date), '-90 days') AS since FROM orders),
recent AS (
    SELECT w.warehouse_name, c.category_name,
           CASE WHEN o.inventory_level < c.reorder_point THEN 1 ELSE 0 END AS at_risk
    FROM orders o
    JOIN warehouses w         ON w.warehouse_id = o.warehouse_id
    JOIN product_categories c ON c.category_id  = o.category_id
    CROSS JOIN bounds b
    WHERE o.order_date >= b.since
)
SELECT warehouse_name, category_name,
       COUNT(*)                      AS orders,
       SUM(at_risk)                  AS at_risk_orders,
       ROUND(1.0 * SUM(at_risk) / COUNT(*), 4) AS at_risk_share
FROM recent
GROUP BY warehouse_name, category_name
HAVING COUNT(*) >= 10
ORDER BY at_risk_share DESC, at_risk_orders DESC
LIMIT 10;


-- name: supplier_rolling_otd
-- Rolling 3-month on-time rate per supplier (window frame over monthly aggregates),
-- latest month only — highlights suppliers whose recent performance is drifting.
WITH sm AS (
    SELECT s.supplier_name,
           strftime('%Y-%m', o.order_date) AS month,
           SUM(CASE WHEN o.actual_delivery_date <= o.promised_delivery_date THEN 1 ELSE 0 END) AS on_time,
           COUNT(*) AS delivered
    FROM orders o
    JOIN suppliers s ON s.supplier_id = o.supplier_id
    WHERE o.fulfillment_status = 'Delivered'
    GROUP BY s.supplier_name, month
),
rolling AS (
    SELECT supplier_name, month,
           1.0 * SUM(on_time)   OVER w / SUM(delivered) OVER w AS otd_3m,
           ROW_NUMBER() OVER (PARTITION BY supplier_name ORDER BY month DESC) AS rn
    FROM sm
    WINDOW w AS (PARTITION BY supplier_name ORDER BY month ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)
)
SELECT supplier_name, month AS latest_month, ROUND(otd_3m, 4) AS rolling_3m_on_time_rate
FROM rolling
WHERE rn = 1
ORDER BY rolling_3m_on_time_rate;
