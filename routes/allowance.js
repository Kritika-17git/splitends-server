const router = require('express').Router();
const pool   = require('../db/pool');
const auth   = require('../middleware/auth');

// GET /api/allowance  — get balance + last 20 log entries
router.get('/', auth, async (req, res) => {
  try {
    const [balResult, logResult] = await Promise.all([
      pool.query('SELECT balance FROM allowance WHERE username = $1', [req.user.username]),
      pool.query(
        `SELECT amount, change_type, note, created_at
         FROM allowance_log WHERE username = $1
         ORDER BY created_at DESC LIMIT 20`,
        [req.user.username]
      )
    ]);
    res.json({
      balance: balResult.rows[0]?.balance ?? 0,
      log: logResult.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/allowance  — manually update balance
router.put('/', auth, async (req, res) => {
  const { amount, note } = req.body;
  if (typeof amount !== 'number') {
    return res.status(400).json({ error: 'amount must be a number' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // upsert balance
    await client.query(
      `INSERT INTO allowance(username, balance, updated_at)
       VALUES($1, $2, NOW())
       ON CONFLICT(username) DO UPDATE
         SET balance = $2, updated_at = NOW()`,
      [req.user.username, amount]
    );

    // figure out the delta for the log
    const prev = await client.query(
      'SELECT balance FROM allowance WHERE username = $1', [req.user.username]
    );
    const delta = amount - (prev.rows[0]?.balance ?? 0);

    await client.query(
      `INSERT INTO allowance_log(username, amount, change_type, note)
       VALUES($1, $2, 'manual', $3)`,
      [req.user.username, delta, note || 'Manual update']
    );

    await client.query('COMMIT');
    res.json({ balance: amount });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
});

module.exports = router;
