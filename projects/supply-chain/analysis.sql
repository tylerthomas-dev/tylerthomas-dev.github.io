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
--   low stock      = inventory_level < reorder_point when the order was placed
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


-- name: low_stock_impact
-- The headline finding: are orders placed below the reorder point late more often,
-- and what share of all late deliveries do they cause? (JOIN + CASE + window share)
WITH flagged AS (
    SELECT
        CASE WHEN o.inventory_level < c.reorder_point THEN 'Low stock' ELSE 'Stock OK' END AS stock_position,
        o.fulfillment_status,
        CASE WHEN o.actual_delivery_date > o.promised_delivery_date THEN 1 ELSE 0 END    AS is_late
    FROM orders o
    JOIN product_categories c ON c.category_id = o.category_id
)
SELECT
    stock_position,
    COUNT(*)                                                                    AS orders,
    ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 1)                         AS pct_of_orders,
    ROUND(AVG(CASE WHEN fulfillment_status = 'Delivered' THEN is_late END), 4)  AS late_rate,
    ROUND(100.0 * SUM(CASE WHEN fulfillment_status = 'Delivered' THEN is_late ELSE 0 END)
          / SUM(SUM(CASE WHEN fulfillment_status = 'Delivered' THEN is_late ELSE 0 END)) OVER (), 1)
                                                                                AS pct_of_late_orders
FROM flagged
GROUP BY stock_position
ORDER BY stock_position;
