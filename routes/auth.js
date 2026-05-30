const router  = require('express').Router();
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const pool    = require('../db/pool');

// POST /api/auth/signup
router.post('/signup', async (req, res) => {
  const { username, display_name, password, currency } = req.body;

  if (!username || !display_name || !password) {
    return res.status(400).json({ error: 'username, display_name and password are required' });
  }
  // enforce lowercase, no spaces, @-prefix optional
  const clean = username.replace(/^@/, '').toLowerCase().trim();
  if (!/^[a-z0-9_]{3,30}$/.test(clean)) {
    return res.status(400).json({
      error: 'Username must be 3–30 characters: letters, numbers, underscores only'
    });
  }

  try {
    const exists = await pool.query('SELECT 1 FROM users WHERE username = $1', [clean]);
    if (exists.rowCount > 0) {
      return res.status(409).json({ error: 'Username already taken' });
    }

    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      'INSERT INTO users(username, display_name, password_hash, currency) VALUES($1,$2,$3,$4)',
      [clean, display_name.trim(), hash, (currency || '₹').trim()]
    );

    const token = jwt.sign(
      { username: clean, display_name: display_name.trim(), currency: currency || '₹' },
      process.env.JWT_SECRET,
      { expiresIn: '30d' }
    );
    res.status(201).json({ token, username: clean, display_name, currency: currency || '₹' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const clean = (username || '').replace(/^@/, '').toLowerCase().trim();

  try {
    const result = await pool.query(
      'SELECT * FROM users WHERE username = $1', [clean]
    );
    if (result.rowCount === 0) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    const user = result.rows[0];
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    const token = jwt.sign(
      { username: user.username, display_name: user.display_name, currency: user.currency },
      process.env.JWT_SECRET,
      { expiresIn: '30d' }
    );
    res.json({ token, username: user.username, display_name: user.display_name, currency: user.currency });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
