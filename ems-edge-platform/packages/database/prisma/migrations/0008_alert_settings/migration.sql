-- =============================================================================
-- 0008_alert_settings — per-plant settings for the dashboard's daily e-mail.
--
-- Recipients, send time and alert limits are edited on the dashboard's
-- "E-mail alerts" page, so they live in the DB like the rest of the registry;
-- the mailbox that sends (and its password) stays in the server environment.
-- Additive: no row means "use the server defaults" (EMS_ALERT_TO etc.).
-- =============================================================================
CREATE TABLE IF NOT EXISTS "alert_settings" (
  "plant_id"        text PRIMARY KEY REFERENCES "plant"("id") ON DELETE CASCADE,
  "enabled"         boolean      NOT NULL DEFAULT true,
  -- comma-separated e-mail addresses
  "recipients"      text         NOT NULL DEFAULT '',
  -- "HH:MM" on the IST clock, 06:00 or later (the shop day ends at 06:00)
  "send_time_ist"   text         NOT NULL DEFAULT '06:15',
  -- a full 15-minute block on an incomer below this PF is an alert
  "pf_min"          numeric(4,3) NOT NULL DEFAULT 0.900,
  -- a meter short of readings for this long is reported as offline
  "offline_minutes" integer      NOT NULL DEFAULT 30,
  "updated_at"      timestamptz  NOT NULL DEFAULT now()
);

-- The dashboard (ems_reader) edits these settings and the plant's contract
-- demand; the role exists only where reader-role.sql has been run.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_reader') THEN
    GRANT SELECT, INSERT, UPDATE ON "alert_settings" TO ems_reader;
    GRANT UPDATE ("contract_kva") ON "plant" TO ems_reader;
  END IF;
END $$;
