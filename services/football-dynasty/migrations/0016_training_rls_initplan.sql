-- Evaluate the transaction-local owner identity once per statement in RLS policies.
DROP POLICY fd_runtime_access ON fd.player_training_plans;
CREATE POLICY fd_runtime_access ON fd.player_training_plans FOR ALL TO fd_runtime
USING (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT NULLIF(current_setting('fd.telegram_id',true),'')::bigint)))
WITH CHECK (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT NULLIF(current_setting('fd.telegram_id',true),'')::bigint)));

DROP POLICY fd_runtime_access ON fd.player_training_log;
CREATE POLICY fd_runtime_access ON fd.player_training_log FOR ALL TO fd_runtime
USING (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT NULLIF(current_setting('fd.telegram_id',true),'')::bigint)))
WITH CHECK (EXISTS(SELECT 1 FROM fd.campaigns c WHERE c.id=campaign_id AND c.owner_telegram_id=(SELECT NULLIF(current_setting('fd.telegram_id',true),'')::bigint)));
