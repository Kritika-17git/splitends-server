const router = require('express').Router();
const pool   = require('../db/pool');
const auth   = require('../middleware/auth');

// GET /api/people  — people you've transacted with, ranked by activity
// Returns net balance per person + transaction count
router.get('/', auth, async (req, res) => {
  const me = req.user.username;
  try {
    const result = await pool.query(
      `SELECT
         other_user,
         COUNT(*)::int                  AS transaction_count,
         SUM(CASE WHEN i_owe  THEN  amount_owed ELSE 0 END) AS i_owe_them,
         SUM(CASE WHEN they_owe THEN amount_owed ELSE 0 END) AS they_owe_me
       FROM (
         -- rows where I am participant (I might owe)
         SELECT
           t.paid_by    AS other_user,
           tp.amount_owed,
           tp.status    = 'accepted' AS i_owe,
           FALSE                     AS they_owe
         FROM transaction_participants tp
         JOIN transactions t ON t.id = tp.transaction_id
         WHERE tp.username = $1
           AND tp.status IN ('accepted','paid')

         UNION ALL

         -- rows where I paid (others might owe me)
         SELECT
           tp.username  AS other_user,
           tp.amount_owed,
           FALSE        AS i_owe,
           tp.status    = 'accepted' AS they_owe
         FROM transaction_participants tp
         JOIN transactions t ON t.id = tp.transaction_id
         WHERE t.paid_by = $1
           AND tp.status IN ('accepted','paid')
       ) sub
       WHERE other_user != $1
       GROUP BY other_user
       ORDER BY transaction_count DESC
       LIMIT 20`,
      [me]
    );

    // attach display_name to each
    const usernames = result.rows.map(r => r.other_user);
    if (usernames.length === 0) return res.json([]);

    const users = await pool.query(
      'SELECT username, display_name FROM users WHERE username = ANY($1)',
      [usernames]
    );
    const nameMap = Object.fromEntries(users.rows.map(u => [u.username, u.display_name]));

    res.json(result.rows.map(r => ({
      username: r.other_user,
      display_name: nameMap[r.other_user] || r.other_user,
      transaction_count: r.transaction_count,
      i_owe_them: parseFloat(r.i_owe_them) || 0,
      they_owe_me: parseFloat(r.they_owe_me) || 0,
      net: (parseFloat(r.they_owe_me) || 0) - (parseFloat(r.i_owe_them) || 0)
        // positive = they owe me, negative = I owe them
    })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/people/check/:username  — check if a username exists (for adding to splits)
router.get('/check/:username', auth, async (req, res) => {
  const clean = req.params.username.replace(/^@/, '').toLowerCase();
  try {
    const result = await pool.query(
      'SELECT username, display_name FROM users WHERE username = $1', [clean]
    );
    if (result.rowCount === 0) return res.status(404).json({ exists: false });
    res.json({ exists: true, ...result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
