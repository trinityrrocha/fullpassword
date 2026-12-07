-- Monitor Agent (migration 52): vínculo com uma ferramenta de acesso remoto (RustDesk, CortenDesk, DWService...).
-- O FullPassword NÃO executa acesso remoto: só guarda o ID do equipamento na ferramenta e abre o link dela. Idempotente.
ALTER TABLE monitor_agents ADD COLUMN IF NOT EXISTS remote_id VARCHAR(64);

ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS remote_url_template VARCHAR(300);
