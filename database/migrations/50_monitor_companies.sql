-- Monitor Agent (migration 50): empresas monitoradas próprias do módulo (nome + responsável) e convites/links vinculados.
-- Idempotente. Não depende de clients nem de users. A coluna monitor_agents.client_id (migration 49) fica sem uso.
CREATE TABLE IF NOT EXISTS monitor_companies (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(120) NOT NULL,
    responsible VARCHAR(120),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_monitor_companies_name ON monitor_companies (lower(name));

ALTER TABLE monitor_agents ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES monitor_companies(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_monitor_agents_company ON monitor_agents(company_id);

ALTER TABLE monitor_agent_events ADD COLUMN IF NOT EXISTS company_id UUID;

ALTER TABLE monitor_enrollment_invites ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES monitor_companies(id) ON DELETE CASCADE;

ALTER TABLE monitor_enrollment_invites ADD COLUMN IF NOT EXISTS unit VARCHAR(120);

ALTER TABLE monitor_enrollment_invites ADD COLUMN IF NOT EXISTS profile_id UUID REFERENCES monitor_profiles(id) ON DELETE SET NULL;

ALTER TABLE monitor_enrollment_invites ADD COLUMN IF NOT EXISTS max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100);

ALTER TABLE monitor_enrollment_invites ADD COLUMN IF NOT EXISTS uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0);

ALTER TABLE monitor_enrollment_invites ADD COLUMN IF NOT EXISTS auto_approve BOOLEAN NOT NULL DEFAULT FALSE;
