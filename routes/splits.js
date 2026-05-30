const router = require('express').Router();
const pool   = require('../db/pool');
const auth   = require('../middleware/auth');
 
// POST /api/splits  — create a split or owe transaction
// Body: { type, title, total_amount, paid_by, participants: [{username, amount_owed}] }
router.post('/', auth, async (req, res) => {
  const { type, title, total_amount, paid_by, participants } = req.body;
 
  if (!['split','owe'].includes(type)) {
    return res.status(400).json({ error: 'type must be split or owe' });
  }
  if (!title || !total_amount || !paid_by || !Array.isArray(participants) || participants.length === 0) {
    return res.status(400).json({ error: 'Missing required fields' });
  }
 
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
 
    // verify all participant usernames exist
    for (const p of participants) {
      const exists = await client.query('SELECT 1 FROM users WHERE username = $1', [p.username]);
      if (exists.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: `User @${p.username} not found` });
      }
    }
 
    // create transaction
    const txResult = await client.query(
      `INSERT INTO transactions(type, title, total_amount, paid_by, created_by)
       VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [type, title, total_amount, paid_by, req.user.username]
    );
    const txId = txResult.rows[0].id;
 
    // insert participants (skip paid_by — they don't owe themselves)
    for (const p of participants) {
      if (p.username === paid_by) continue;
      await client.query(
        `INSERT INTO transaction_participants(transaction_id, username, amount_owed)
         VALUES($1,$2,$3)`,
        [txId, p.username, p.amount_owed]
      );
    }
 
    await client.query('COMMIT');
    res.status(201).json({ id: txId, message: 'Transaction created, requests sent' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
});
 
// GET /api/splits  — get all transactions involving the logged-in user
router.get('/', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         t.id, t.type, t.title, t.total_amount, t.paid_by,
         t.status, t.created_at,
         json_agg(json_build_object(
           'id',         tp.id,
           'username',   tp.username,
           'amount_owed',tp.amount_owed,
           'status',     tp.status,
           'paid_at',    tp.paid_at
         )) AS participants
       FROM transactions t
       JOIN transaction_participants tp ON tp.transaction_id = t.id
       WHERE t.paid_by = $1
          OR tp.username = $1
       GROUP BY t.id
       ORDER BY t.created_at DESC`,
      [req.user.username]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});
 
module.exports = router;
 