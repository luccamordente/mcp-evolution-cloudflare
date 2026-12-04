-- Rebuild the subscription CHECK constraint with foreign keys still enabled.
CREATE TABLE event_subscriptions_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_user_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  principal_key TEXT NOT NULL,
  connection_id TEXT NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  event_name TEXT NOT NULL CHECK (event_name IN ('message.received', 'message.activity')),
  arguments_json TEXT NOT NULL,
  conversation_id TEXT,
  callback_url TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'cancelled', 'revoked')),
  encrypted_secret TEXT,
  secret_hash TEXT,
  encrypted_previous_secret TEXT,
  previous_secret_until INTEGER,
  verified_until INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  activated_at INTEGER,
  version INTEGER NOT NULL DEFAULT 0,
  destination_id TEXT REFERENCES webhook_destinations(id) ON DELETE CASCADE CHECK (
    (destination_id IS NULL AND length(callback_url) > 0)
    OR (destination_id IS NOT NULL AND callback_url = '' AND conversation_id IS NOT NULL AND length(trim(conversation_id)) > 0 AND encrypted_secret IS NULL)
  ),
  -- A previous Worker treats NULL as connection-wide. It cannot match an empty conversation ID.
  CHECK (event_name != 'message.activity' OR (destination_id IS NULL AND conversation_id IS ''))
);
INSERT INTO event_subscriptions_new (
  id, user_id, provider_user_id, grant_id, client_id, resource, principal_key, connection_id,
  event_name, arguments_json, conversation_id, callback_url, state, encrypted_secret, secret_hash,
  encrypted_previous_secret, previous_secret_until, verified_until, expires_at, activated_at, version, destination_id
)
SELECT
  id, user_id, provider_user_id, grant_id, client_id, resource, principal_key, connection_id,
  event_name, arguments_json, conversation_id, callback_url, state, encrypted_secret, secret_hash,
  encrypted_previous_secret, previous_secret_until, verified_until, expires_at, activated_at, version, destination_id
FROM event_subscriptions;

-- Detach external triggers during the table swap. Delivery and stop rows retain their subscription IDs.
DROP TRIGGER event_user_disable_content;
DROP TRIGGER webhook_destination_disabled;
DROP TABLE event_subscriptions;
ALTER TABLE event_subscriptions_new RENAME TO event_subscriptions;

CREATE INDEX event_subscriptions_connection ON event_subscriptions(connection_id, state, expires_at);
CREATE INDEX event_subscriptions_grant ON event_subscriptions(user_id, grant_id);
CREATE INDEX event_subscriptions_callback ON event_subscriptions(principal_key, callback_url, verified_until);
CREATE INDEX event_subscriptions_dashboard ON event_subscriptions(user_id, connection_id, expires_at DESC, id DESC)
  WHERE activated_at IS NOT NULL;
CREATE INDEX event_subscriptions_destination ON event_subscriptions(destination_id);

CREATE TRIGGER event_subscription_delete_content AFTER DELETE ON event_subscriptions
BEGIN
  UPDATE event_deliveries SET state = 'cancelled', body = NULL, lease_token = NULL,
    lease_until = NULL, result_code = 'authorization'
    WHERE subscription_id = OLD.id AND state IN ('pending','delivering');
END;
CREATE TRIGGER event_user_disable_content AFTER UPDATE OF status ON users WHEN NEW.status != 'active'
BEGIN
  UPDATE event_deliveries SET state = 'cancelled', body = NULL, lease_token = NULL,
    lease_until = NULL, result_code = 'authorization'
    WHERE subscription_id IN (SELECT id FROM event_subscriptions WHERE user_id = NEW.id)
      AND state IN ('pending','delivering');
END;

CREATE TRIGGER webhook_destination_disabled AFTER UPDATE OF delivery_enabled ON webhook_destinations
WHEN OLD.delivery_enabled = 1 AND NEW.delivery_enabled = 0
BEGIN
  UPDATE webhook_destinations SET encrypted_key = NULL, bearer_enabled = 0, retry_safe = 0, signing_key_hash = NULL,
    encrypted_signing_key = NULL, previous_signing_key_hash = NULL, encrypted_previous_signing_key = NULL,
    previous_signing_key_until = NULL WHERE id = NEW.id;
  UPDATE event_deliveries SET state = 'cancelled', body = NULL, lease_token = NULL,
    lease_until = NULL, result_code = 'authorization'
    WHERE state IN ('pending','delivering') AND subscription_id IN (
      SELECT id FROM event_subscriptions WHERE destination_id = NEW.id);
  UPDATE event_subscriptions SET state = 'revoked', version = version + 1,
    expires_at = MIN(expires_at, unixepoch('subsec') * 1000)
    WHERE destination_id = NEW.id AND state = 'active';
END;

CREATE TRIGGER webhook_destination_subscription_ended AFTER UPDATE OF state ON event_subscriptions
WHEN NEW.destination_id IS NOT NULL AND OLD.state != NEW.state AND NEW.state IN ('cancelled', 'revoked')
BEGIN
  UPDATE webhook_destinations SET delivery_enabled = 0, version = version + 1
    WHERE id = NEW.destination_id AND delivery_enabled = 1;
END;
