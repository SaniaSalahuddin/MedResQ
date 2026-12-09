const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const mongoose = require('mongoose');
const { ApiError } = require('./services/incidentService');
const api = require('./routes/api');

function createApp() {
  const app = express();
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '1mb' })); // media is sent as URLs, not inline
  if (process.env.NODE_ENV !== 'test') app.use(morgan('dev'));

  // Every response carries a reminder that this is not a real service.
  app.use((req, res, next) => {
    res.set('X-Simulation', 'true');
    next();
  });

  app.get('/health', (req, res) =>
    res.json({ ok: true, service: 'resq-sim', simulated: true, db: mongoose.connection.readyState === 1 })
  );

  app.use('/api/v1', api);

  app.use((req, res) => res.status(404).json({ error: 'not_found', message: 'Route not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ApiError) return res.status(err.status).json({ error: err.code, message: err.message });
    if (err instanceof mongoose.Error.ValidationError || err instanceof mongoose.Error.CastError) {
      return res.status(400).json({ error: 'validation', message: err.message });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: 'Invalid JSON body' });
    console.error(err);
    res.status(500).json({ error: 'internal', message: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
