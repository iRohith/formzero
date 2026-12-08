-- Migration number: 0009

-- FormZero has a single admin account. Refuse a second one at the database
-- level so two simultaneous sign-ups can't both succeed.
CREATE TRIGGER IF NOT EXISTS user_single_account
BEFORE INSERT ON "user"
WHEN (SELECT COUNT(*) FROM "user") > 0
BEGIN
    SELECT RAISE(ABORT, 'Only one account is allowed');
END;
