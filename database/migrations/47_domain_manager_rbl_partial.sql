-- Domain Manager, reputação em listas de bloqueio (RBL): estado "partial" (verificação parcial) e o detalhe de uma verificação incompleta.
-- Uma verificação em que alguma lista recusou ou falhou, algum servidor ficou sem endereço ou houve truncamento deixa de ser gravada como "clean".
-- Aditiva e repetível: não altera a migration 46 e preserva as linhas existentes (que continuam válidas; sem detalhe, a completude é desconhecida).
ALTER TABLE dm_rbl_checks ADD COLUMN IF NOT EXISTS detail JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE dm_rbl_checks DROP CONSTRAINT IF EXISTS dm_rbl_checks_status_check;
ALTER TABLE dm_rbl_checks ADD CONSTRAINT dm_rbl_checks_status_check CHECK (status IN ('clean', 'listed', 'partial', 'inconclusive', 'no_ip'));
