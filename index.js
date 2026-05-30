require('dotenv').config();
const express = require('express');
const cors    = require('cors');
const app     = express();

app.use(cors({ origin: process.env.CLIENT_URL || '*' }));
app.use(express.json());

app.use('/api/auth',      require('./routes/auth'));
app.use('/api/allowance', require('./routes/allowance'));
app.use('/api/splits',    require('./routes/splits'));
app.use('/api/requests',  require('./routes/requests'));
app.use('/api/people',    require('./routes/people'));

app.get('/', (req, res) => res.json({ status: 'SplitEnds API running' }));

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
