-- ============================================================
--  SplitEnds Database Schema
-- ============================================================

-- 1. USERS
--    Primary key is username (unique, immutable).
--    password_hash stores bcrypt output — never plain text.
--    currency is whatever symbol they set at signup (₹, $, £ …)
-- ============================================================
CREATE TABLE users (
  username       TEXT        PRIMARY KEY,
  display_name   TEXT        NOT NULL,
  password_hash  TEXT        NOT NULL,
  currency       TEXT        NOT NULL DEFAULT '₹',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- 2. ALLOWANCE
--    One row per user — their current balance.
--    Updated whenever: user manually sets it, OR a payment is marked done.
-- ============================================================
CREATE TABLE allowance (
  username       TEXT        PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE,
  balance        NUMERIC(12,2) NOT NULL DEFAULT 0,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- 3. ALLOWANCE_LOG
--    Every change to balance is recorded here (audit trail + "recent updates").
--    change_type: 'manual' | 'split_paid' | 'owe_paid'
-- ============================================================
CREATE TABLE allowance_log (
  id             SERIAL      PRIMARY KEY,
  username       TEXT        NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  amount         NUMERIC(12,2) NOT NULL,   -- positive = added, negative = deducted
  change_type    TEXT        NOT NULL,
  note           TEXT,                     -- e.g. "Returned to @arjun99 (split)"
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- 4. TRANSACTIONS
--    One row per split or owe event.
--    type: 'split' | 'owe'
--    paid_by: the username who actually paid the bill (for splits)
--             or the username who is owed money (for owes)
--    status: 'pending' | 'active' | 'settled' | 'cancelled'
-- ============================================================
CREATE TABLE transactions (
  id             SERIAL      PRIMARY KEY,
  type           TEXT        NOT NULL CHECK (type IN ('split', 'owe')),
  title          TEXT        NOT NULL,
  total_amount   NUMERIC(12,2) NOT NULL,
  paid_by        TEXT        NOT NULL REFERENCES users(username),
  created_by     TEXT        NOT NULL REFERENCES users(username),
  status         TEXT        NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending','active','settled','cancelled')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- 5. TRANSACTION_PARTICIPANTS
--    One row per person involved in a transaction.
--    amount_owed: how much THIS person owes toward the transaction.
--    status: 'pending' (request not yet accepted) |
--            'accepted' (they owe it) |
--            'paid' (they've marked it returned) |
--            'denied'
-- ============================================================
CREATE TABLE transaction_participants (
  id             SERIAL      PRIMARY KEY,
  transaction_id INTEGER     NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  username       TEXT        NOT NULL REFERENCES users(username),
  amount_owed    NUMERIC(12,2) NOT NULL,
  status         TEXT        NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending','accepted','paid','denied')),
  responded_at   TIMESTAMPTZ,
  paid_at        TIMESTAMPTZ,
  UNIQUE(transaction_id, username)
);


-- 6. NET_BALANCES  (view — not a table)
--    For every pair (user_a, user_b), calculates the net amount.
--    Positive means user_a owes user_b.
--    Negative means user_b owes user_a.
--    The app uses this to auto-cancel mutual owes.
-- ============================================================
CREATE VIEW net_balances AS
SELECT
  p.username                   AS debtor,
  t.paid_by                    AS creditor,
  SUM(p.amount_owed)           AS gross_owed,
  -- net after subtracting what creditor owes debtor in the other direction
  SUM(p.amount_owed) - COALESCE((
    SELECT SUM(p2.amount_owed)
    FROM transaction_participants p2
    JOIN transactions t2 ON t2.id = p2.transaction_id
    WHERE p2.username = t.paid_by
      AND t2.paid_by  = p.username
      AND p2.status   = 'accepted'
  ), 0)                        AS net_owed
FROM transaction_participants p
JOIN transactions t ON t.id = p.transaction_id
WHERE p.status = 'accepted'
  AND p.username != t.paid_by
GROUP BY p.username, t.paid_by;


-- 7. INDEXES  (speeds up common queries)
-- ============================================================
CREATE INDEX idx_allowance_log_username    ON allowance_log(username);
CREATE INDEX idx_transactions_paid_by      ON transactions(paid_by);
CREATE INDEX idx_transactions_created_by   ON transactions(created_by);
CREATE INDEX idx_participants_username     ON transaction_participants(username);
CREATE INDEX idx_participants_transaction  ON transaction_participants(transaction_id);
CREATE INDEX idx_participants_status       ON transaction_participants(status);


-- ============================================================
--  TRIGGER: auto-create allowance row when a user signs up
-- ============================================================
CREATE OR REPLACE FUNCTION create_allowance_on_signup()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO allowance(username, balance) VALUES (NEW.username, 0);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER after_user_insert
  AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION create_allowance_on_signup();


-- ============================================================
--  TRIGGER: auto-cancel mutual owes when both sides owe each other
--  Fires after a participant row is marked 'accepted'.
--  If the other person already has an accepted owe in the opposite
--  direction, both get set to 'paid' and balances stay at 0.
-- ============================================================
CREATE OR REPLACE FUNCTION auto_cancel_mutual_owes()
RETURNS TRIGGER AS $$
DECLARE
  v_creditor TEXT;
  v_debtor   TEXT;
  v_amount   NUMERIC;
  v_reverse  RECORD;
BEGIN
  IF NEW.status != 'accepted' THEN
    RETURN NEW;
  END IF;

  SELECT paid_by INTO v_creditor
  FROM transactions WHERE id = NEW.transaction_id;

  v_debtor := NEW.username;
  v_amount := NEW.amount_owed;

  -- look for a reverse: v_creditor owes v_debtor an accepted amount
  SELECT p.id, p.amount_owed, p.transaction_id
  INTO v_reverse
  FROM transaction_participants p
  JOIN transactions t ON t.id = p.transaction_id
  WHERE p.username = v_creditor
    AND t.paid_by  = v_debtor
    AND p.status   = 'accepted'
  LIMIT 1;

  IF FOUND THEN
    IF v_reverse.amount_owed = v_amount THEN
      -- exact match — cancel both
      UPDATE transaction_participants SET status = 'paid', paid_at = NOW()
      WHERE id IN (NEW.id, v_reverse.id);
    ELSIF v_reverse.amount_owed < v_amount THEN
      -- reverse is smaller — cancel reverse, reduce current
      UPDATE transaction_participants SET status = 'paid', paid_at = NOW()
      WHERE id = v_reverse.id;
      UPDATE transaction_participants SET amount_owed = amount_owed - v_reverse.amount_owed
      WHERE id = NEW.id;
    ELSE
      -- current is smaller — cancel current, reduce reverse
      UPDATE transaction_participants SET status = 'paid', paid_at = NOW()
      WHERE id = NEW.id;
      UPDATE transaction_participants SET amount_owed = amount_owed - v_amount
      WHERE id = v_reverse.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER after_participant_accepted
  AFTER UPDATE OF status ON transaction_participants
  FOR EACH ROW EXECUTE FUNCTION auto_cancel_mutual_owes();
