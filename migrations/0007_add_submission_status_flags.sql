-- Migration number: 0007

ALTER TABLE submissions ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0;
ALTER TABLE submissions ADD COLUMN is_done INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_submissions_form_read ON submissions(form_id, is_read);
CREATE INDEX idx_submissions_form_done ON submissions(form_id, is_done);
