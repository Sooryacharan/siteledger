-- A vendor may upload a bill. That write must leave an audit row.
-- The vendor can read back only the audit rows they wrote.
DROP POLICY IF EXISTS staff_only ON audit_events;
CREATE POLICY staff_only ON audit_events AS RESTRICTIVE FOR ALL TO siteledger_app
  USING (app.is_staff() OR (app.role() = 'VENDOR' AND actor_id = app.user_id()))
  WITH CHECK (app.is_staff() OR app.role() = 'VENDOR');
