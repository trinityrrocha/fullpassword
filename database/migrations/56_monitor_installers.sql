-- Monitor Agent (migration 56): instaladores (MSI) do agente enviados pelo Super Admin pelo painel. Idempotente.
-- O arquivo fica no banco (BYTEA, no máximo 40 MiB) para o painel poder oferecer o download sem depender de volume nem do GitHub.
-- Guarda só as 5 versões mais novas. O servidor não valida a assinatura Authenticode: só registra o SHA-256 e se há indício de assinatura.
CREATE TABLE IF NOT EXISTS monitor_installers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    version VARCHAR(16) NOT NULL UNIQUE,
    file_name VARCHAR(120) NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    sha256 CHAR(64) NOT NULL,
    signature_marker BOOLEAN NOT NULL DEFAULT FALSE,
    content BYTEA NOT NULL,
    uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
