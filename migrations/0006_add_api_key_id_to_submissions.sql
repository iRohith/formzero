-- Migration number: 0006

ALTER TABLE submissions ADD COLUMN api_key_id TEXT;

CREATE INDEX idx_submissions_api_key_id ON submissions(api_key_id);
