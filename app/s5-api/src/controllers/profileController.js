// file: s5-api/src/routes/profileRoutes.js
import Profile from '../models/Profile.js';

export async function listProfiles(req, res, next) {
  try {
    res.json(await Profile.find().sort({ index: 1 }));
  } catch (e) {
    next(e);
  }
}

export async function upsertProfile(req, res, next) {
  try {
    const { index } = req.body;
    const doc = await Profile.findOneAndUpdate({ index }, req.body, { new: true, upsert: true });
    res.json(doc);
  } catch (e) {
    next(e);
  }
}

export async function distributeProfile(req, res, next) {
  try {
    const { targets, schedule } = req.body; // node IDs or group IDs
    // TODO: push MQTT messages to each OTBR handling those nodes
    res.json({ ok: true, count: targets?.length || 0, schedule: schedule || 'now' });
  } catch (e) {
    next(e);
  }
}
