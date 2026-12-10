-- A fresh disposable stack only; intentionally fails on repeated seeding.
INSERT INTO products (id, sku, name, price_cents, stock) VALUES
  ('10000000-0000-4000-8000-000000000001', 'BENCH-STOCK', 'Contended test product', 1000, 4),
  ('10000000-0000-4000-8000-000000000002', 'BENCH-REPLAY', 'Replay test product', 1000, 5);
