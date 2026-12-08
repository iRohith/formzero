-- Migration number: 0008

ALTER TABLE settings ADD COLUMN email_provider TEXT NOT NULL DEFAULT 'smtp';
ALTER TABLE settings ADD COLUMN resend_api_key TEXT;
ALTER TABLE settings ADD COLUMN resend_from TEXT;
