-- ============================================================
-- Migrasi: Metode Pembayaran (COD / E-Wallet)
-- Jalankan sekali di Supabase Dashboard > SQL Editor > Run
-- ============================================================

-- 1. Kolom metode pembayaran di tabel orders
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'cod';

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_payment_method_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_payment_method_check
  CHECK (payment_method ~ '^(cod|ewallet:(dana|gopay|ovo|shopeepay))$');

-- 2. Ganti fungsi place_order (tambah parameter p_payment_method)
DROP FUNCTION IF EXISTS public.place_order(TEXT, TEXT, TEXT, JSONB);

CREATE OR REPLACE FUNCTION public.place_order(
  p_name TEXT,
  p_phone TEXT,
  p_address TEXT,
  p_items JSONB,
  p_payment_method TEXT DEFAULT 'cod'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := btrim(COALESCE(p_name, ''));
  v_phone TEXT := btrim(COALESCE(p_phone, ''));
  v_address TEXT := btrim(COALESCE(p_address, ''));
  v_payment TEXT := COALESCE(p_payment_method, 'cod');
  v_order_id TEXT;
  v_total INTEGER := 0;
  v_created_at TIMESTAMPTZ := now();
  v_item RECORD;
  v_prod RECORD;
  v_sold INTEGER;
  v_available INTEGER;
  v_clean JSONB := '[]'::JSONB;
BEGIN
  IF char_length(v_name) < 1 OR char_length(v_name) > 100
     OR char_length(v_phone) < 6 OR char_length(v_phone) > 30
     OR char_length(v_address) < 1 OR char_length(v_address) > 300
     OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 20 THEN
    RAISE EXCEPTION 'Nama, nomor telepon, alamat, dan menu wajib diisi.';
  END IF;

  IF v_payment !~ '^(cod|ewallet:(dana|gopay|ovo|shopeepay))$' THEN
    RAISE EXCEPTION 'Metode pembayaran tidak valid.';
  END IF;

  FOR v_item IN
    SELECT
      elem->>'productId' AS product_id,
      SUM((elem->>'qty')::INTEGER)::INTEGER AS qty
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY elem->>'productId'
    ORDER BY elem->>'productId'
  LOOP
    IF v_item.product_id IS NULL OR v_item.qty IS NULL OR v_item.qty < 1 OR v_item.qty > 100 THEN
      RAISE EXCEPTION 'Jumlah porsi tidak valid.';
    END IF;

    SELECT id, name, price, initial_stock
      INTO v_prod
      FROM public.products
      WHERE id = v_item.product_id
      FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Menu tidak ditemukan.';
    END IF;

    v_sold := public.hihu_sold_today(v_prod.id, NULL);
    v_available := CASE
      WHEN v_prod.initial_stock > 0 THEN v_prod.initial_stock - (v_sold % v_prod.initial_stock)
      ELSE 0
    END;

    IF v_item.qty > v_available THEN
      RAISE EXCEPTION 'Stok % tidak mencukupi.', v_prod.name;
    END IF;

    v_total := v_total + (v_prod.price * v_item.qty);
    v_clean := v_clean || jsonb_build_array(jsonb_build_object(
      'productId', v_prod.id,
      'name', v_prod.name,
      'price', v_prod.price,
      'qty', v_item.qty
    ));
  END LOOP;

  v_order_id := 'HIHU-' || upper(substr(md5(gen_random_uuid()::TEXT || clock_timestamp()::TEXT), 1, 10));

  INSERT INTO public.orders (id, customer_name, customer_phone, customer_address, total, status, created_at, payment_method)
  VALUES (v_order_id, v_name, v_phone, v_address, v_total, 'diterima', v_created_at, v_payment);

  INSERT INTO public.order_items (order_id, product_id, product_name, unit_price, qty)
  SELECT
    v_order_id,
    elem->>'productId',
    elem->>'name',
    (elem->>'price')::INTEGER,
    (elem->>'qty')::INTEGER
  FROM jsonb_array_elements(v_clean) AS elem;

  RETURN jsonb_build_object(
    'id', v_order_id,
    'name', v_name,
    'items', v_clean,
    'total', v_total,
    'status', 'diterima',
    'paymentMethod', v_payment,
    'reviewed', false,
    'createdAt', v_created_at
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.place_order(TEXT, TEXT, TEXT, JSONB, TEXT) TO anon, authenticated;
