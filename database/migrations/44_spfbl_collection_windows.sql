-- SPFBL: a coleta dos enviados (cPanel/WHM) ganha o seu próprio intervalo e cada coleta (recebidos e enviados) ganha uma janela do dia
-- (hora inicial e final, em minutos desde a meia-noite, America/Sao_Paulo). Janela 0 a 1439 = o dia todo; se a final for menor que a inicial, a janela passa da meia-noite.
ALTER TABLE spfbl_settings ADD COLUMN IF NOT EXISTS sent_interval_minutes INTEGER;
UPDATE spfbl_settings SET sent_interval_minutes = history_interval_minutes WHERE sent_interval_minutes IS NULL;
ALTER TABLE spfbl_settings ALTER COLUMN sent_interval_minutes SET DEFAULT 60;
ALTER TABLE spfbl_settings ALTER COLUMN sent_interval_minutes SET NOT NULL;
ALTER TABLE spfbl_settings DROP CONSTRAINT IF EXISTS spfbl_settings_sent_interval_options_check;
ALTER TABLE spfbl_settings ADD CONSTRAINT spfbl_settings_sent_interval_options_check CHECK (sent_interval_minutes IN (5, 10, 15, 30, 60, 120, 180));
ALTER TABLE spfbl_settings ADD COLUMN IF NOT EXISTS history_window_start SMALLINT NOT NULL DEFAULT 0 CHECK (history_window_start BETWEEN 0 AND 1439);
ALTER TABLE spfbl_settings ADD COLUMN IF NOT EXISTS history_window_end SMALLINT NOT NULL DEFAULT 1439 CHECK (history_window_end BETWEEN 0 AND 1439);
ALTER TABLE spfbl_settings ADD COLUMN IF NOT EXISTS sent_window_start SMALLINT NOT NULL DEFAULT 0 CHECK (sent_window_start BETWEEN 0 AND 1439);
ALTER TABLE spfbl_settings ADD COLUMN IF NOT EXISTS sent_window_end SMALLINT NOT NULL DEFAULT 1439 CHECK (sent_window_end BETWEEN 0 AND 1439);
