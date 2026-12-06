// Mailreport notifications (migration 48). One statement per query, like the other ensure* helpers.
const MAILREPORT_NOTIFICATION_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS mailreport_notification_settings (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    digest_times TEXT[] NOT NULL DEFAULT ARRAY['08:00'],
    weekly_day SMALLINT NOT NULL DEFAULT 1 CHECK (weekly_day BETWEEN 0 AND 6),
    weekly_time VARCHAR(5) NOT NULL DEFAULT '08:00' CHECK (weekly_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    last_digest_slot TIMESTAMP WITH TIME ZONE,
    last_weekly_slot TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `INSERT INTO mailreport_notification_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS user_mail_notifications (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mailreport_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    reputation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    last_digest_at TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
)`
];

const ensureMailreportNotificationsSchema = async (queryable) => {
  for (const statement of MAILREPORT_NOTIFICATION_STATEMENTS) await queryable.query(statement);
};

module.exports = { ensureMailreportNotificationsSchema, MAILREPORT_NOTIFICATION_STATEMENTS };
