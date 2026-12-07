-- Monitor Agent (migration 51): amostras de telemetria agregadas pelo agente (uma linha por janela, tipo e destino).
-- Idempotente. A chave primária torna o reenvio de um lote inofensivo. Alto volume e regenerável: fora do backup, retenção de 30 dias.
CREATE TABLE IF NOT EXISTS monitor_samples (
    agent_id UUID NOT NULL REFERENCES monitor_agents(id) ON DELETE CASCADE,
    kind VARCHAR(8) NOT NULL CHECK (kind IN ('ping', 'cpu', 'memory', 'disk')),
    target VARCHAR(253) NOT NULL DEFAULT '',
    collected_at TIMESTAMP WITH TIME ZONE NOT NULL,
    company_id UUID,
    n INTEGER NOT NULL DEFAULT 1 CHECK (n BETWEEN 1 AND 1000),
    loss_pct REAL,
    latency_ms REAL,
    jitter_ms REAL,
    used_pct REAL,
    max_pct REAL,
    total_bytes BIGINT,
    free_bytes BIGINT,
    received_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_id, kind, target, collected_at)
);

CREATE INDEX IF NOT EXISTS idx_monitor_samples_company ON monitor_samples(company_id, collected_at);

CREATE INDEX IF NOT EXISTS idx_monitor_samples_collected ON monitor_samples(collected_at);
