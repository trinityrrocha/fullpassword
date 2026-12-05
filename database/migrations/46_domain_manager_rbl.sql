-- Domain Manager: reputação dos domínios em listas internacionais de bloqueio (RBL/DNSBL), consultadas por DNS (mesmo princípio do plugin check_rbl).
-- Desligada por padrão. Os limites existem para não estourar o limite de consultas das listas: domínios por consulta, intervalo entre rodadas,
-- teto de domínios por dia e intervalo mínimo entre duas verificações do mesmo domínio.
ALTER TABLE dm_settings ADD COLUMN IF NOT EXISTS rbl_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dm_settings ADD COLUMN IF NOT EXISTS rbl_batch_size SMALLINT NOT NULL DEFAULT 5 CHECK (rbl_batch_size BETWEEN 1 AND 100);
ALTER TABLE dm_settings ADD COLUMN IF NOT EXISTS rbl_interval_hours SMALLINT NOT NULL DEFAULT 6 CHECK (rbl_interval_hours IN (1, 2, 3, 4, 6, 8, 12, 24));
ALTER TABLE dm_settings ADD COLUMN IF NOT EXISTS rbl_domains_per_day INTEGER NOT NULL DEFAULT 50 CHECK (rbl_domains_per_day BETWEEN 1 AND 5000);
ALTER TABLE dm_settings ADD COLUMN IF NOT EXISTS rbl_recheck_hours SMALLINT NOT NULL DEFAULT 24 CHECK (rbl_recheck_hours BETWEEN 1 AND 720);
ALTER TABLE dm_settings ADD COLUMN IF NOT EXISTS rbl_zones TEXT[] NOT NULL DEFAULT ARRAY['zen.spamhaus.org', 'bl.spamcop.net', 'b.barracudacentral.org', 'dnsbl.dronebl.org', 'psbl.surriel.com', 'dnsbl.spfbl.net', 'dbl.spamhaus.org']::text[];
ALTER TABLE dm_settings ADD COLUMN IF NOT EXISTS rbl_last_run_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE dm_domains ADD COLUMN IF NOT EXISTS next_rbl_check_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS dm_domains_rbl_due_idx ON dm_domains (next_rbl_check_at) WHERE active;
CREATE TABLE IF NOT EXISTS dm_rbl_checks (
    domain_id UUID PRIMARY KEY REFERENCES dm_domains(id) ON DELETE CASCADE,
    checked_at TIMESTAMP WITH TIME ZONE NOT NULL,
    status VARCHAR(14) NOT NULL CHECK (status IN ('clean', 'listed', 'inconclusive', 'no_ip')),
    listed_count SMALLINT NOT NULL DEFAULT 0,
    zones_total SMALLINT NOT NULL DEFAULT 0,
    queries SMALLINT NOT NULL DEFAULT 0,
    ips JSONB NOT NULL DEFAULT '[]'::jsonb,
    results JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE TABLE IF NOT EXISTS dm_rbl_usage (
    day DATE PRIMARY KEY,
    domains INTEGER NOT NULL DEFAULT 0 CHECK (domains >= 0),
    queries INTEGER NOT NULL DEFAULT 0 CHECK (queries >= 0)
);
ALTER TABLE dm_changes DROP CONSTRAINT IF EXISTS dm_changes_field_check;
ALTER TABLE dm_changes ADD CONSTRAINT dm_changes_field_check CHECK (field IN
    ('expires_on', 'nameservers', 'dnssec', 'rdap_statuses', 'ssl_state', 'registrar', 'spf_status', 'spf_record', 'dmarc_status', 'dmarc_policy', 'dkim_status', 'rbl_status'));
