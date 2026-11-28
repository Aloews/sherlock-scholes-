-- Centralize the transaction-scoped Telegram owner lookup for the training RLS policies.
CREATE OR REPLACE FUNCTION fd.current_owner_telegram_id()
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(current_setting('fd.telegram_id', true), '')::bigint
$$;
REVOKE ALL ON FUNCTION fd.current_owner_telegram_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fd.current_owner_telegram_id() TO fd_runtime;

DROP POLICY fd_runtime_access ON fd.player_training_plans;
CREATE POLICY fd_runtime_access ON fd.player_training_plans FOR ALL TO fd_runtime
USING (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT fd.current_owner_telegram_id())))
WITH CHECK (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT fd.current_owner_telegram_id())));

DROP POLICY fd_runtime_access ON fd.player_training_log;
CREATE POLICY fd_runtime_access ON fd.player_training_log FOR ALL TO fd_runtime
USING (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT fd.current_owner_telegram_id())))
WITH CHECK (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT fd.current_owner_telegram_id())));
