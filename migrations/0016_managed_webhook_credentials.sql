ALTER TABLE webhook_destinations ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'legacy'
  CHECK (delivery_mode IN ('legacy', 'managed'));
ALTER TABLE webhook_destinations ADD COLUMN delivery_enabled INTEGER NOT NULL DEFAULT 1 CHECK (delivery_enabled IN (0, 1));
ALTER TABLE webhook_destinations ADD COLUMN retry_safe INTEGER NOT NULL DEFAULT 0 CHECK (retry_safe IN (0, 1));
ALTER TABLE webhook_destinations ADD COLUMN bearer_enabled INTEGER NOT NULL DEFAULT 0 CHECK (bearer_enabled IN (0, 1));
ALTER TABLE webhook_destinations ADD COLUMN signing_key_hash TEXT;
ALTER TABLE webhook_destinations ADD COLUMN encrypted_signing_key TEXT;
ALTER TABLE webhook_destinations ADD COLUMN previous_signing_key_hash TEXT;
ALTER TABLE webhook_destinations ADD COLUMN encrypted_previous_signing_key TEXT;
ALTER TABLE webhook_destinations ADD COLUMN previous_signing_key_until INTEGER;

CREATE TABLE webhook_signing_keys (
  fingerprint TEXT PRIMARY KEY,
  destination_id TEXT NOT NULL REFERENCES webhook_destinations(id) ON DELETE CASCADE
);
CREATE INDEX webhook_signing_keys_destination ON webhook_signing_keys(destination_id);

CREATE TRIGGER webhook_signing_keys_insert AFTER INSERT ON webhook_destinations
BEGIN
  INSERT INTO webhook_signing_keys SELECT NEW.signing_key_hash, NEW.id WHERE NEW.signing_key_hash IS NOT NULL;
END;
CREATE TRIGGER webhook_signing_keys_update AFTER UPDATE OF signing_key_hash, previous_signing_key_hash ON webhook_destinations
WHEN OLD.signing_key_hash IS NOT NEW.signing_key_hash OR OLD.previous_signing_key_hash IS NOT NEW.previous_signing_key_hash
BEGIN
  DELETE FROM webhook_signing_keys WHERE destination_id = NEW.id;
  INSERT INTO webhook_signing_keys SELECT NEW.signing_key_hash, NEW.id WHERE NEW.signing_key_hash IS NOT NULL;
  INSERT INTO webhook_signing_keys SELECT NEW.previous_signing_key_hash, NEW.id WHERE NEW.previous_signing_key_hash IS NOT NULL;
END;

DROP TRIGGER webhook_destination_disabled;
DROP TRIGGER webhook_destination_grant_revoked;
DROP TRIGGER webhook_destination_grant_revoked_again;
DROP TRIGGER webhook_destination_owner_disabled;

CREATE TRIGGER webhook_destination_disabled AFTER UPDATE OF delivery_enabled ON webhook_destinations
WHEN OLD.delivery_enabled = 1 AND NEW.delivery_enabled = 0
BEGIN
  UPDATE webhook_destinations SET encrypted_key = NULL, bearer_enabled = 0, retry_safe = 0, signing_key_hash = NULL,
    encrypted_signing_key = NULL, previous_signing_key_hash = NULL, encrypted_previous_signing_key = NULL,
    previous_signing_key_until = NULL WHERE id = NEW.id;
  UPDATE event_deliveries SET state = 'cancelled', body = NULL, lease_token = NULL, lease_until = NULL, result_code = 'authorization'
    WHERE state IN ('pending','delivering') AND subscription_id IN (
      SELECT id FROM event_subscriptions WHERE destination_id = NEW.id);
  UPDATE event_subscriptions SET state = 'revoked', version = version + 1,
    expires_at = MIN(expires_at, unixepoch('subsec') * 1000)
    WHERE destination_id = NEW.id AND state = 'active';
END;

CREATE TRIGGER webhook_legacy_destination_disabled AFTER UPDATE OF encrypted_key ON webhook_destinations
WHEN OLD.delivery_mode = 'legacy' AND NEW.delivery_mode = 'legacy' AND OLD.encrypted_key IS NOT NULL AND NEW.encrypted_key IS NULL
BEGIN
  UPDATE webhook_destinations SET delivery_enabled = 0 WHERE id = NEW.id;
END;

CREATE TRIGGER webhook_destination_subscription_ended AFTER UPDATE OF state ON event_subscriptions
WHEN NEW.destination_id IS NOT NULL AND OLD.state != NEW.state AND NEW.state IN ('cancelled', 'revoked')
BEGIN
  UPDATE webhook_destinations SET delivery_enabled = 0, version = version + 1
    WHERE id = NEW.destination_id AND delivery_enabled = 1;
END;

CREATE TRIGGER webhook_destination_grant_revoked AFTER INSERT ON event_grant_revocations
BEGIN
  UPDATE webhook_destinations SET delivery_enabled = 0, version = version + 1
    WHERE user_id = NEW.user_id AND grant_id = NEW.grant_id AND delivery_enabled = 1;
END;

CREATE TRIGGER webhook_destination_grant_revoked_again AFTER UPDATE OF expires_at ON event_grant_revocations
BEGIN
  UPDATE webhook_destinations SET delivery_enabled = 0, version = version + 1
    WHERE user_id = NEW.user_id AND grant_id = NEW.grant_id AND delivery_enabled = 1;
END;

CREATE TRIGGER webhook_destination_owner_disabled AFTER UPDATE OF status ON users WHEN NEW.status != 'active'
BEGIN
  UPDATE webhook_destinations SET delivery_enabled = 0, version = version + 1
    WHERE user_id = NEW.id AND delivery_enabled = 1;
END;
