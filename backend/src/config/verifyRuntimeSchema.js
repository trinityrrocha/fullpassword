const db=require('./database');
const {assertNavigationPreferencesSchema}=require('./navigationPreferences');
const verifyRuntimeSchema=async(queryable=db)=>{
  await assertNavigationPreferencesSchema(queryable);
  await queryable.query('SELECT u.vault_secret_changed_at,p.login_min_length,p.login_rotation_months,p.vault_min_length,p.vault_rotation_months FROM users u CROSS JOIN password_policy_settings p LIMIT 0');
  await queryable.query('SELECT u.crypto_identity,c.crypto_epoch,c.crypto_revision,c.rotation_required FROM users u CROSS JOIN clients c LIMIT 0');
  await queryable.query('SELECT s.scoped_items,i.envelope,e.user_id FROM vault_migration_stages s CROSS JOIN vault_item_crypto i CROSS JOIN vault_item_crypto_envelopes e LIMIT 0');
  await queryable.query('SELECT history_retention_days,history_interval_hours,history_interval_minutes,sent_interval_minutes,history_window_start,history_window_end,sent_window_start,sent_window_end,history_last_run_at FROM spfbl_settings LIMIT 0');
  await queryable.query('SELECT provider_limit,gap FROM spfbl_history_runs LIMIT 0');
  await queryable.query('SELECT r.record_key,r.event_type,r.sent_at,r.sender_domain,r.detail,r.direction,s.spam_enabled,s.spam_provider,s.sent_last_run_at,s.sent_collected_through FROM spfbl_sent_records r CROSS JOIN spfbl_whm_servers s LIMIT 0');
  await queryable.query('SELECT s.encrypted_token,s.server_kind,s.matrix_user,s.encrypted_matrix_password,s.history_last_run_at,d.server_id FROM spfbl_whm_servers s CROSS JOIN spfbl_domains d LIMIT 0');
  await queryable.query('SELECT s.mail_check_enabled,s.mail_check_interval_days,s.dkim_selectors,s.dns_servers,s.dmarc_no_report_warning,s.ssl_check_enabled,s.domain_sync_enabled,s.domain_sync_interval_hours,s.domain_sync_last_at,s.domain_sync_last_status,d.next_mail_check_at FROM dm_settings s CROSS JOIN dm_domains d LIMIT 0');
  await queryable.query('SELECT s.rbl_enabled,s.rbl_batch_size,s.rbl_interval_hours,s.rbl_domains_per_day,s.rbl_recheck_hours,s.rbl_zones,s.rbl_last_run_at,d.next_rbl_check_at,c.status,c.results,c.ips,c.detail,u.domains FROM dm_settings s CROSS JOIN dm_domains d CROSS JOIN dm_rbl_checks c CROSS JOIN dm_rbl_usage u LIMIT 0');
  await queryable.query('SELECT user_id,can_view,can_edit,can_add,can_delete FROM client_user_access LIMIT 0');
  await queryable.query('SELECT s.digest_times,s.weekly_day,s.weekly_time,s.last_digest_slot,s.last_weekly_slot,u.mailreport_enabled,u.reputation_enabled,u.last_digest_at FROM mailreport_notification_settings s CROSS JOIN user_mail_notifications u LIMIT 0');
  await queryable.query('SELECT id,name,responsible FROM monitor_companies LIMIT 0');
  await queryable.query('SELECT company_id,max_uses,uses,auto_approve,unit,profile_id,agent_name FROM monitor_enrollment_invites LIMIT 0');
  await queryable.query('SELECT company_id FROM monitor_agents LIMIT 0');
  await queryable.query('SELECT agent_id,kind,target,collected_at,company_id,n,loss_pct,latency_ms,jitter_ms,used_pct,max_pct,total_bytes,free_bytes FROM monitor_samples LIMIT 0');
  await queryable.query('SELECT instance_id,signing_public_key,signing_private_key_enc,window_open_until,window_remaining,remote_url_template FROM monitor_settings LIMIT 0');
  await queryable.query('SELECT remote_id FROM monitor_agents LIMIT 0');
  await queryable.query('SELECT id,version,file_name,size_bytes,sha256,signature_marker,content,uploaded_by,uploaded_at FROM monitor_installers LIMIT 0');
  await queryable.query('SELECT a.id,a.public_key,a.key_fingerprint,a.state,a.client_id,a.profile_id,a.overrides,a.config_revision,a.applied_revision,a.apply_state,a.local_ips,a.last_seq,a.last_seen_at,a.duplicate_flag,p.slug,p.settings,i.token_hash,i.used_by_agent,e.kind,e.detail,n.nonce FROM monitor_agents a CROSS JOIN monitor_profiles p CROSS JOIN monitor_enrollment_invites i CROSS JOIN monitor_agent_events e CROSS JOIN monitor_agent_nonces n LIMIT 0');
  await queryable.query('SELECT user_shares FROM vault_migration_stages LIMIT 0');
  const tables=['vault_crypto_epochs','vault_crypto_envelopes','vault_records','vault_record_history','vault_migration_stages','sensitive_auth_grants','sensitive_auth_attempts','email_change_requests','mfa_login_challenges','system_modules','spfbl_settings','spfbl_domains','spfbl_user_access','spfbl_user_domains','spfbl_requests','spfbl_operations','spfbl_release_events','spfbl_history_records','spfbl_history_runs','spfbl_whm_servers','dm_settings','dm_domains','dm_snapshots','dm_changes','dm_alert_settings','dm_notifications_sent','dm_user_access','dm_user_domains','dm_mail_checks','dm_mail_domain_settings','dm_rbl_checks','dm_rbl_usage'];
  for(const table of tables) {
    if(!(await queryable.query('SELECT to_regclass($1) AS present',[table])).rows[0].present) throw new Error('DATABASE_SCHEMA_OUTDATED');
  }
  const role=(await queryable.query(`SELECT rolsuper,rolcreatedb,rolcreaterole,rolbypassrls,
    has_schema_privilege(current_user,'public','CREATE') AS schema_create,
    has_database_privilege(current_user,current_database(),'CREATE') AS database_create,
    EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','S')
      AND pg_has_role(current_user,c.relowner,'MEMBER')) AS owns_objects
    FROM pg_roles WHERE rolname=current_user`)).rows[0];
  if(!role || Object.values(role).some(Boolean)) throw new Error('PRIVILEGED_RUNTIME_DATABASE_ROLE');
};
module.exports={verifyRuntimeSchema};
