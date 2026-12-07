-- Monitor Agent (migration 54): link de instalação do agente de acesso remoto (MeshCentral) por empresa. Idempotente.
-- É o endereço do convite gerado no MeshCentral para o grupo daquela empresa; não é um segredo guardado aqui além do próprio link.
ALTER TABLE monitor_companies ADD COLUMN IF NOT EXISTS remote_install_url VARCHAR(300);
