-- Monitor Agent (migration 55): código de instalação de uso único com o nome do agente. Idempotente.
-- O código é um convite de 1 uso ligado a uma empresa; o nome vira o nome do agente quando ele se registra.
ALTER TABLE monitor_enrollment_invites ADD COLUMN IF NOT EXISTS agent_name VARCHAR(120);
