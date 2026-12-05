-- Mail Report: o serviço de SPAM (provedor homologado, hoje só o SPFBL) passa a ser ligado por servidor, e os e-mails que o cPanel/WHM registra ganham direção
-- (saída ou entrada). Sem serviço de SPAM ativo, os recebidos vêm do cPanel.
ALTER TABLE spfbl_whm_servers ADD COLUMN IF NOT EXISTS spam_enabled BOOLEAN;
ALTER TABLE spfbl_whm_servers ADD COLUMN IF NOT EXISTS spam_provider VARCHAR(16) NOT NULL DEFAULT 'spfbl';
ALTER TABLE spfbl_whm_servers DROP CONSTRAINT IF EXISTS spfbl_whm_servers_spam_provider_check;
ALTER TABLE spfbl_whm_servers ADD CONSTRAINT spfbl_whm_servers_spam_provider_check CHECK (spam_provider IN ('spfbl'));
UPDATE spfbl_whm_servers SET spam_enabled = (matrix_user <> '' AND encrypted_matrix_password IS NOT NULL) WHERE spam_enabled IS NULL;
ALTER TABLE spfbl_whm_servers ALTER COLUMN spam_enabled SET DEFAULT FALSE;
ALTER TABLE spfbl_whm_servers ALTER COLUMN spam_enabled SET NOT NULL;
ALTER TABLE spfbl_sent_records ADD COLUMN IF NOT EXISTS direction VARCHAR(3) NOT NULL DEFAULT 'out';
ALTER TABLE spfbl_sent_records DROP CONSTRAINT IF EXISTS spfbl_sent_records_direction_check;
ALTER TABLE spfbl_sent_records ADD CONSTRAINT spfbl_sent_records_direction_check CHECK (direction IN ('out', 'in'));
ALTER TABLE spfbl_sent_records DROP CONSTRAINT IF EXISTS spfbl_sent_records_event_type_check;
ALTER TABLE spfbl_sent_records ADD CONSTRAINT spfbl_sent_records_event_type_check CHECK (event_type IN ('success', 'defer', 'failure', 'inprogress', 'rejected'));
UPDATE spfbl_sent_records SET direction = 'in' WHERE direction = 'out' AND detail->>'user' = '-remote-';
CREATE INDEX IF NOT EXISTS spfbl_sent_records_direction_idx ON spfbl_sent_records (direction, sent_at DESC);
