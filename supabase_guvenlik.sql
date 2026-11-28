-- ==============================================================================
-- KTÜ GTOK - GÜVENLİK ADIMI 2: VERİTABANI KURALLARINI SIKILAŞTIRMA
--
-- ⚠️ BUNU ANCAK ŞUNLARDAN SONRA ÇALIŞTIRIN:
--   1. Authentication → Sign In / Providers → "Allow new users to sign up" KAPALI
--   2. Authentication → Users → antrenör hesapları eklendi
--   3. Sitede bu hesaplarla giriş yapıp yoklama alınabildiği test edildi
--
-- Sonuç: Giriş yapmayan biri sporcu/yoklama verisini göremez ve hiçbir şeyi
-- değiştiremez. Herkese açık site sadece duyuru, seans ve yönetim kurulunu okur.
-- ==============================================================================

-- ---------- STUDENTS ----------
DROP POLICY IF EXISTS "Allow public read students"   ON public.students;
DROP POLICY IF EXISTS "Allow public insert students" ON public.students;
DROP POLICY IF EXISTS "Allow public update students" ON public.students;
DROP POLICY IF EXISTS "Allow public delete students" ON public.students;

DROP POLICY IF EXISTS "Antrenor tam erisim students" ON public.students;
CREATE POLICY "Antrenor tam erisim students" ON public.students
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Ana sayfadaki "Yönetim Kurulu" bölümü için: sadece kulüp ayarlarında görevi tanımlı kişiler herkese açık
DROP POLICY IF EXISTS "Herkes yonetim kurulunu okur" ON public.students;
CREATE POLICY "Herkes yonetim kurulunu okur" ON public.students
  FOR SELECT TO anon USING (
    id IN (
      SELECT jsonb_object_keys(coalesce(value->'rolesMap', '{}'::jsonb))
      FROM public.settings WHERE key = 'club_settings'
    )
  );

-- ---------- ATTENDANCE ----------
DROP POLICY IF EXISTS "Allow public read attendance"   ON public.attendance;
DROP POLICY IF EXISTS "Allow public insert attendance" ON public.attendance;
DROP POLICY IF EXISTS "Allow public update attendance" ON public.attendance;
DROP POLICY IF EXISTS "Allow public delete attendance" ON public.attendance;

DROP POLICY IF EXISTS "Antrenor tam erisim attendance" ON public.attendance;
CREATE POLICY "Antrenor tam erisim attendance" ON public.attendance
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ---------- SETTINGS (duyurular, seanslar, kulüp ayarları) ----------
DROP POLICY IF EXISTS "Allow public insert settings" ON public.settings;
DROP POLICY IF EXISTS "Allow public update settings" ON public.settings;
-- "Allow public read settings" kalıyor: site duyuru ve seansları buradan okuyor.

DROP POLICY IF EXISTS "Antrenor yazar settings" ON public.settings;
CREATE POLICY "Antrenor yazar settings" ON public.settings
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
