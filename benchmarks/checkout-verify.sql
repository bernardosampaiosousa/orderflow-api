-- Independent database checks after the HTTP workload.
-- Run only on the disposable benchmark database.
SELECT CONCAT(
  (SELECT stock FROM products WHERE sku = 'BENCH-STOCK'), ',',
  (SELECT stock FROM products WHERE sku = 'BENCH-REPLAY'), ',',
  (SELECT COUNT(*) FROM orders o JOIN users u ON u.id = o.user_id
    WHERE u.email = 'checkout-benchmark@example.com'), ',',
  (SELECT COUNT(*) FROM checkout_requests c JOIN users u ON u.id = c.user_id
    WHERE u.email = 'checkout-benchmark@example.com' AND c.response_json IS NOT NULL), ',',
  (SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i JOIN products p ON p.id = i.product_id
    WHERE p.sku = 'BENCH-STOCK'), ',',
  (SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i JOIN products p ON p.id = i.product_id
    WHERE p.sku = 'BENCH-REPLAY')
);
