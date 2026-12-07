-- Monitor Agent (migration 53): integração com o MeshCentral (acesso remoto embutido no painel). Idempotente.
-- A chave de token (mesh_login_key_enc) é um segredo poderoso: fica cifrada e nunca volta nas respostas da API.
ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS mesh_base_url VARCHAR(200);

ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS mesh_login_key_enc TEXT;

ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS mesh_domain VARCHAR(32) NOT NULL DEFAULT '';

ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS mesh_user_view VARCHAR(64);

ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS mesh_user_control VARCHAR(64);

ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS mesh_token_minutes SMALLINT NOT NULL DEFAULT 5 CHECK (mesh_token_minutes BETWEEN 1 AND 30);

ALTER TABLE monitor_settings ADD COLUMN IF NOT EXISTS mesh_embed BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE monitor_agents ADD COLUMN IF NOT EXISTS mesh_node_id VARCHAR(80);
