'use strict';
const express = require('express');
const requireAuth = require('../middleware/requireAuth');
const availability = require('../services/availability.service');
const time = require('../lib/time');
const view = require('../lib/view');

const router = express.Router();

// JSON availability for the 30 s auto-refresh (NFR-08).
router.get('/availability', requireAuth, (req, res) => {
  const date = time.isValidDate(req.query.date) ? req.query.date : time.todayWIB();
  const g = availability.grid(date, req.user);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    date: g.date,
    generatedAt: new Date(time.now()).toISOString(),
    facilities: g.facilities,
    rows: g.rows.map((r) => ({
      hour: r.hour,
      label: r.label,
      cells: r.cells.map((c) => ({ facilityId: c.facilityId, hour: c.hour, state: c.state, ...view.cellView(c, date, req.user) })),
    })),
  });
});

module.exports = router;
