// Monitor Agent (migration 49): enrolment invites, profiles, agents, their history and the anti-replay nonces.
// One statement per query, like the other ensure* helpers.
const MONITOR_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS monitor_settings (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    instance_id UUID NOT NULL DEFAULT uuid_generate_v4(),
    signing_public_key TEXT,
    signing_private_key_enc TEXT,
    window_open_until TIMESTAMP WITH TIME ZONE,
    window_remaining INTEGER NOT NULL DEFAULT 0 CHECK (window_remaining >= 0),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `INSERT INTO monitor_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS monitor_enrollment_invites (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    token_hash CHAR(64) NOT NULL UNIQUE,
    label VARCHAR(120),
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    used_at TIMESTAMP WITH TIME ZONE,
    used_by_agent UUID,
    revoked_at TIMESTAMP WITH TIME ZONE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS monitor_profiles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    slug VARCHAR(40) UNIQUE,
    name VARCHAR(80) NOT NULL UNIQUE,
    description VARCHAR(255),
    builtin BOOLEAN NOT NULL DEFAULT FALSE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS monitor_agents (
    id UUID PRIMARY KEY,
    public_key TEXT NOT NULL,
    key_fingerprint CHAR(64) NOT NULL UNIQUE,
    hostname VARCHAR(255),
    display_name VARCHAR(120),
    os VARCHAR(40),
    os_version VARCHAR(120),
    agent_version VARCHAR(40),
    state VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'suspended', 'revoked', 'rejected')),
    client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
    unit VARCHAR(120),
    profile_id UUID REFERENCES monitor_profiles(id) ON DELETE SET NULL,
    overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
    config_revision INTEGER NOT NULL DEFAULT 0,
    applied_revision INTEGER NOT NULL DEFAULT 0,
    apply_state VARCHAR(16) NOT NULL DEFAULT 'waiting' CHECK (apply_state IN ('waiting', 'applying', 'applied', 'rejected', 'failed')),
    apply_error VARCHAR(255),
    local_ips JSONB NOT NULL DEFAULT '[]'::jsonb,
    observed_ip VARCHAR(64),
    boot_id VARCHAR(64),
    last_seq BIGINT NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMP WITH TIME ZONE,
    duplicate_flag BOOLEAN NOT NULL DEFAULT FALSE,
    enrolled_via UUID,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    approved_at TIMESTAMP WITH TIME ZONE,
    approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_agents_state ON monitor_agents(state)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_agents_client ON monitor_agents(client_id)`,
  // History of an agent: who/what changed it. Keeps the customer it belonged to AT THE TIME, so a transfer never rewrites the past.
  `CREATE TABLE IF NOT EXISTS monitor_agent_events (
    id BIGSERIAL PRIMARY KEY,
    agent_id UUID NOT NULL REFERENCES monitor_agents(id) ON DELETE CASCADE,
    kind VARCHAR(40) NOT NULL,
    client_id UUID,
    actor_id UUID,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_agent_events_agent ON monitor_agent_events(agent_id, created_at DESC)`,
  // Short-lived: a signed request is only accepted once inside its time window. Not part of the backup.
  `CREATE TABLE IF NOT EXISTS monitor_agent_nonces (
    agent_id UUID NOT NULL,
    nonce VARCHAR(64) NOT NULL,
    seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_id, nonce)
)`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_agent_nonces_seen ON monitor_agent_nonces(seen_at)`
];

const ensureMonitorSchema = async (queryable) => {
  for (const statement of MONITOR_STATEMENTS) await queryable.query(statement);
};

module.exports = { ensureMonitorSchema, MONITOR_STATEMENTS };
