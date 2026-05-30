const router = require('express').Router();
const pool   = require('../db/pool');
const auth   = require('../middleware/auth');
 
// GET /api/requests/pending  — requests waiting for my response
router.get('/pending', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         tp.id AS participant_id,
         t.id  AS transaction_id,
         t.type, t.title, t.total_amount,
         t.paid_by, t.created_at,
         tp.amount_owed, tp.status
       FROM transaction_participants tp
       JOIN transactions t ON t.id = tp.transaction_id
       WHERE tp.username = $1
         AND tp.status = 'pending'
       ORDER BY t.created_at DESC`,
      [req.user.username]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});
 
// POST /api/requests/:participantId/accept
router.post('/:participantId/accept', auth, async (req, res) => {
  const participantId = parseInt(req.params.participantId);
  if (isNaN(participantId)) return res.status(400).json({ error: 'Invalid ID' });
 
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
 
    // make sure this row belongs to the logged-in user
    const row = await client.query(
      `SELECT tp.*, t.paid_by, t.type
       FROM transaction_participants tp
       JOIN transactions t ON t.id = tp.transaction_id
       WHERE tp.id = $1 AND tp.username = $2`,
      [participantId, req.user.username]
    );
    if (row.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Request not found' });
    }
    if (row.rows[0].status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Request already responded to' });
    }
 
    // mark accepted — this fires the auto-cancel trigger in Postgres
    await client.query(
      `UPDATE transaction_participants
       SET status = 'accepted', responded_at = NOW()
       WHERE id = $1`,
      [participantId]
    );
 
    await client.query('COMMIT');
    res.json({ message: 'Request accepted' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
});
 
// POST /api/requests/:participantId/deny
router.post('/:participantId/deny', auth, async (req, res) => {
  const participantId = parseInt(req.params.participantId);
  if (isNaN(participantId)) return res.status(400).json({ error: 'Invalid ID' });
  try {
    const result = await pool.query(
      `UPDATE transaction_participants
       SET status = 'denied', responded_at = NOW()
       WHERE id = $1 AND username = $2 AND status = 'pending'
       RETURNING id`,
      [participantId, req.user.username]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Request not found or already responded' });
    }
    res.json({ message: 'Request denied' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});
 
// POST /api/requests/:participantId/paid
//   Called when someone marks "I returned the money"
//   This deducts from their allowance.
router.post('/:participantId/paid', auth, async (req, res) => {
  const participantId = parseInt(req.params.participantId);
  if (isNaN(participantId)) return res.status(400).json({ error: 'Invalid ID' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
 
    const row = await client.query(
      `SELECT tp.amount_owed, tp.status, t.title, t.paid_by, t.type
       FROM transaction_participants tp
       JOIN transactions t ON t.id = tp.transaction_id
       WHERE tp.id = $1 AND tp.username = $2`,
      [participantId, req.user.username]
    );
    if (row.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Not found' });
    }
    const { amount_owed, status, title, paid_by, type } = row.rows[0];
    if (status !== 'accepted') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Can only mark accepted requests as paid' });
    }
 
    // mark paid
    await client.query(
      `UPDATE transaction_participants
       SET status = 'paid', paid_at = NOW()
       WHERE id = $1`,
      [participantId]
    );
 
    // deduct from payer's allowance
    await client.query(
      `UPDATE allowance SET balance = balance - $1, updated_at = NOW()
       WHERE username = $2`,
      [amount_owed, req.user.username]
    );
 
    // log it
    const note = type === 'split'
      ? `Returned to @${paid_by} (split: ${title})`
      : `Paid owe to @${paid_by} (${title})`;
 
    await client.query(
      `INSERT INTO allowance_log(username, amount, change_type, note)
       VALUES($1, $2, $3, $4)`,
      [req.user.username, -amount_owed, type === 'split' ? 'split_paid' : 'owe_paid', note]
    );
 
    await client.query('COMMIT');
    res.json({ message: 'Marked as paid, allowance updated' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
});
 
module.exports = router;