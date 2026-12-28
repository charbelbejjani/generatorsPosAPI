CREATE TABLE IF NOT EXISTS sms_batches (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  user_id INT NOT NULL,
  schedule_id INT NOT NULL,
  sms_type VARCHAR(16) NOT NULL,
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  is_mock BOOLEAN NOT NULL,
  expected_count INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL
);

CREATE TABLE IF NOT EXISTS sms_batch_items (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  batch_id VARCHAR(64) NOT NULL,
  payment_id INT NULL,
  destination_masked VARCHAR(32) NOT NULL,
  fingerprint CHAR(64) NULL,
  status VARCHAR(16) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX sms_batch_items_batch_id (batch_id),
  INDEX sms_batch_items_fingerprint (fingerprint, created_at),
  CONSTRAINT sms_batch_items_batch_fk FOREIGN KEY (batch_id) REFERENCES sms_batches(id)
);

-- Only if sms_batch_items was created before the fingerprint index was added:
-- CREATE INDEX sms_batch_items_fingerprint ON sms_batch_items (fingerprint, created_at);
