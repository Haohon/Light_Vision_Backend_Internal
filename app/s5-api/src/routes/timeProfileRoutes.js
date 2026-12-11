// s5-api/src/routes/timeProfileRoutes.js
console.log('timeProfileRoutes.js loaded');

import { Router } from 'express';

import {
  // Profiles / config
  getProfiles,
  updateProfile,

  // Direct/manual commands
  sendTimeProfile,
  setActiveProfileHandler,

  // Dropdown helpers
  getAllNodeIds,
  getAllOtbrIds,

  // Profile CRUD (the `profiles` table)
  listProfiles,
  upsertProfile,
  distributeProfile,

  // Time profile schedules
  listSchedules,
  createSchedule,
  cancelSchedule,

  // Active profile schedules
  listActiveProfileSchedules,
  createActiveProfileSchedule,
  cancelActiveProfileSchedule,

  // Per-lantern profiles
  getLanternProfile,
  saveLanternProfile,
  setLanternActiveProfile,

  // Per-lantern commands
  sendTimeProfileByLantern,
  setActiveProfileByLantern,

  // Smart commands
  sendTimeProfileSmart,
  setActiveProfileSmart,

  // Group-owned profile bundle
  getGroupProfile,
  saveGroupProfile,
  setGroupActiveProfile,

  // Optional V2 helpers, available in your new controller
  createTimeProfileJobHandler,
  listTimeProfileJobsHandler,
  getTimeProfileJobHandler,
  listTimeProfileJobAttemptsHandler,
  cancelTimeProfileJobHandler,
  createActiveProfileJobHandler,
  listActiveProfileJobsHandler,
  getActiveProfileJobHandler,
  listActiveProfileJobAttemptsHandler,
  cancelActiveProfileJobHandler,
  expectedProfileStateHandler,
  popupProfileSummaryHandler,
  resolveActiveProfileHandler,
} from '../controllers/timeProfileController.js';

import { getGroupEui64s } from '../controllers/groupLanternController.js';

const r = Router();

// --------------------------
// Time Profile Config Operations
// --------------------------
r.get('/get_profiles', getProfiles);
r.post('/update_profile', updateProfile);

// --------------------------
// Profile CRUD (the `profiles` table)
// --------------------------
r.get('/list', listProfiles);
r.post('/upsert', upsertProfile);
r.post('/:id/distribute', distributeProfile);

// --------------------------
// Direct Time Profile Commands
// --------------------------
r.post('/send_time_profile', sendTimeProfile);
r.post('/set_active', setActiveProfileHandler);

// --------------------------
// Dropdown Options
// --------------------------
r.get('/available_node_ids', getAllNodeIds);
r.get('/available_otbr_ids', getAllOtbrIds);

// --------------------------
// Time Profile Schedules
// --------------------------
r.get('/schedules', listSchedules);
r.post('/schedules', createSchedule);
r.delete('/schedules/:id', cancelSchedule);

// --------------------------
// Active Profile Schedules
// --------------------------
r.get('/active_schedules', listActiveProfileSchedules);
r.post('/active_schedules', createActiveProfileSchedule);
r.delete('/active_schedules/:id', cancelActiveProfileSchedule);

// --------------------------
// Per-Lantern Time Profile Ownership
// --------------------------
r.get('/lantern/:lanternId', getLanternProfile);
r.post('/lantern/:lanternId', saveLanternProfile);
r.post('/lantern/:lanternId/active', setLanternActiveProfile);

// --------------------------
// Per-Lantern MQTT Commands
// --------------------------
r.post('/lantern/:lanternId/send_time_profile', sendTimeProfileByLantern);
r.post('/lantern/:lanternId/set_active', setActiveProfileByLantern);

// --------------------------
// Group Time Profile Ownership
// Frontend V2 depends on these.
// --------------------------
r.get('/group/:groupId/profile', getGroupProfile);
r.post('/group/:groupId/profile', saveGroupProfile);
r.post('/group/:groupId/profile/active', setGroupActiveProfile);

// --------------------------
// Group Members
// --------------------------
r.get('/group/:groupId/eui64s', getGroupEui64s);

// --------------------------
// Smart Commands
// --------------------------
r.post('/send_time_profile_smart', sendTimeProfileSmart);
r.post('/set_active_smart', setActiveProfileSmart);

// --------------------------
// Durable V2 Jobs
// --------------------------
r.post('/jobs', createTimeProfileJobHandler);
r.get('/jobs', listTimeProfileJobsHandler);
r.get('/jobs/:id/attempts', listTimeProfileJobAttemptsHandler);
r.get('/jobs/:id', getTimeProfileJobHandler);
r.delete('/jobs/:id', cancelTimeProfileJobHandler);

r.post('/active-jobs', createActiveProfileJobHandler);
r.get('/active-jobs', listActiveProfileJobsHandler);
r.get('/active-jobs/:id/attempts', listActiveProfileJobAttemptsHandler);
r.get('/active-jobs/:id', getActiveProfileJobHandler);
r.delete('/active-jobs/:id', cancelActiveProfileJobHandler);

// --------------------------
// Analytics / Popup Helpers
// --------------------------
r.get('/expected-state', expectedProfileStateHandler);
r.get('/popup-summary', popupProfileSummaryHandler);
r.get('/resolve-active-profile', resolveActiveProfileHandler);

export default r;
