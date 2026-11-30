-- ==============================================================================
-- KTÜ GTOK - SİTEDEKİ "SPORCU QR KODUMU AL" EKRANI İÇİN GÜNCEL SPORCU LİSTESİ
-- Supabase SQL Editor'de bir kez çalıştırın. Tekrar çalıştırılabilir.
--
-- students tablosu ziyaretçiye kapalı kalır. Bu fonksiyon sadece QR kartında zaten
-- görünen bilgileri döndürür: GTOK numarası, ad soyad, seans/grup.
-- Telefon, öğrenci numarası, notlar vb. DÖNMEZ.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.qr_sporcular()
RETURNS TABLE (id text, name text, seans text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.name, coalesce(s.department, '')
  FROM students s
  ORDER BY s.name;
$$;

REVOKE ALL ON FUNCTION public.qr_sporcular() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qr_sporcular() TO anon, authenticated;
