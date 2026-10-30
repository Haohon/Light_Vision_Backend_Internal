/*
 * The Control Profile section of the live map's right panel (user spec
 * 2026-10-20): what each lantern SHOULD be doing now -- ON, DIM or OFF -- and
 * whether its timetable or a manual command decides that. The Operating state
 * says what it is doing; Device faults, Site issues and Asset conditions say
 * why the two may differ. No compliance check is made here.
 *
 * Which timetable a lantern follows is inherited: its own lantern profile,
 * else its group's, else the area default P0. Every lantern is on P0 for now
 * (user, 20 Oct): the stored lantern and group profiles (lantern_profiles) are
 * read only once CONTROL_PROFILE_STORED_OVERRIDES=true.
 *
 * The browser works the target out from the clock itself
 * (src/features/map/controlProfile.js), so its counts and filters change at
 * 19:00, 19:05 and 07:00 without a refetch. This side sends the profiles once
 * per response, the manual command on the few lanterns that have one, and the
 * counts for the city view, which holds only fault points.
 */
import fs from 'node:fs';
import path from 'node:path';
import LanternProfile from '../models/LanternProfile.js';
import { isAheadOfClock } from '../utils/deviceClock.js';

const CONFIG_PATH = path.join(process.cwd(), 'src/config/config.json');
export const DEFAULT_CONTROL_PROFILE = 0;
const STAGE_KEYS = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];
// t_on and t_off always apply; the stages between them only when enabled.
const OPTIONAL_STAGE_KEYS = new Set(['t1', 't2', 't3', 't4', 't5']);
const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;
const MANUAL_CONTROL_MODE = 1;
// The map's retention: a node last heard in manual mode longer ago than this
// says nothing about what anyone intends now.
const MANUAL_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const LAMP_COMMANDS = Object.freeze({ 0: 'OFF', 1: 'ON', 2: 'DIM' });
const GROUP_OWNER_PREFIX = '__GROUP__:';
const CACHE_TTL_MS = 10 * 60 * 1000;

const storedOverridesEnabled = () =>
  ['1', 'true', 'yes', 'on'].includes(
    String(process.env.CONTROL_PROFILE_STORED_OVERRIDES || '')
      .trim()
      .toLowerCase(),
  );
const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();
const stageMinute = (stage) => Number(stage?.h || 0) * 60 + Number(stage?.m || 0);
const isStageEnabled = (key, stage) => !OPTIONAL_STAGE_KEYS.has(key) || stage?.en === true;
const mytMinuteOfDay = (atMs) =>
  Math.floor(((((atMs + MYT_OFFSET_MS) % 86400000) + 86400000) % 86400000) / 60000);

// Brightness to target: 0 is OFF, 100 or more ON, anything between DIM.
export const targetForLevel = (level) => {
  const value = Number(level) || 0;
  if (value <= 0) return 'OFF';
  return value >= 100 ? 'ON' : 'DIM';
};

/*
 * The target a profile sets at `atMs`: the same stage walk as the API's
 * expectedBrightnessFromProfile (timeProfileJobService), kept here so the map
 * does not load the profile job service and its MQTT client.
 */
export function controlTargetAt(profile = {}, atMs = Date.now()) {
  const minute = mytMinuteOfDay(atMs);
  const onMinute = stageMinute(profile.t_on);
  const offMinute = stageMinute(profile.t_off);
  const wraps = onMinute > offMinute;
  const inWindow = wraps
    ? minute >= onMinute || minute < offMinute
    : minute >= onMinute && minute < offMinute;
  if (!inWindow) return { target: 'OFF', level: 0, stage: 't_off' };
  const activeMinute = wraps && minute < offMinute ? minute + 1440 : minute;
  const stages = STAGE_KEYS.filter(
    (key) => key !== 't_off' && profile[key] && isStageEnabled(key, profile[key]),
  )
    .map((key) => {
      let at = stageMinute(profile[key]);
      if (wraps && at < onMinute) at += 1440;
      return { key, at, level: Number(profile[key]?.d || 0) };
    })
    .sort((a, b) => a.at - b.at);
  let active = stages[0] || { key: 't_on', level: 0 };
  for (const stage of stages) if (stage.at <= activeMinute) active = stage;
  return { target: targetForLevel(active.level), level: active.level, stage: active.key };
}

function readConfigProfiles() {
  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const list = config.p || config.profiles || [];
  const profiles = {};
  (Array.isArray(list) ? list : []).forEach((profile, index) => {
    const id = Number.isInteger(Number(profile?.p_id)) ? Number(profile.p_id) : index;
    profiles[String(id)] = profile;
  });
  return profiles;
}

async function readStoredOverrides() {
  const lanterns = {};
  const groups = {};
  const rows = await LanternProfile.findAll({ raw: true });
  for (const row of rows) {
    const set = Array.isArray(row.profiles) ? row.profiles : [];
    const index = Number.isInteger(Number(row.active_profile))
      ? Number(row.active_profile)
      : DEFAULT_CONTROL_PROFILE;
    const profile = set.find((entry) => Number(entry?.p_id) === index) || set[index];
    if (!profile) continue;
    const owner = String(row.lantern_id || '');
    const entry = { index, profile };
    if (owner.startsWith(GROUP_OWNER_PREFIX))
      groups[upper(owner.slice(GROUP_OWNER_PREFIX.length))] = entry;
    else if (owner) lanterns[upper(owner)] = entry;
  }
  return { lanterns, groups };
}

let cache = null;

/*
 * { default_profile, profiles: { "0": P0, ... }, lantern_overrides,
 *   group_overrides, stored_overrides }. The overrides are keyed by the
 * upper-cased lantern id and group id, each { index, profile }.
 */
export async function loadControlProfiles({ nowMs = Date.now() } = {}) {
  if (cache && nowMs - cache.at < CACHE_TTL_MS) return cache.value;
  const enabled = storedOverridesEnabled();
  const overrides = enabled ? await readStoredOverrides() : { lanterns: {}, groups: {} };
  const value = {
    default_profile: DEFAULT_CONTROL_PROFILE,
    profiles: readConfigProfiles(),
    lantern_overrides: overrides.lanterns,
    group_overrides: overrides.groups,
    stored_overrides: enabled,
  };
  cache = { at: nowMs, value };
  return value;
}

// The command a node in manual mode is holding, or null: its control mode
// register says manual, its lamp command is a known one, and it was heard
// within the map's retention.
export function manualCommandOf(point = {}, nowMs = Date.now()) {
  const mode = point.control_mode ?? point.ctrl_mode;
  if (mode === null || mode === undefined || Number(mode) !== MANUAL_CONTROL_MODE) return null;
  const command = LAMP_COMMANDS[Number(point.lamp_ctrl)];
  if (!command || point.lamp_ctrl === null || point.lamp_ctrl === undefined) return null;
  const seenMs = Date.parse(point.last_seen || '');
  if (
    !Number.isFinite(seenMs) ||
    isAheadOfClock(seenMs, nowMs) ||
    nowMs - seenMs > MANUAL_MAX_AGE_MS
  )
    return null;
  return command;
}

// The profile a lantern follows: its own, else its group's, else the default.
export function profileFor(point = {}, controlProfiles = {}) {
  const lantern = controlProfiles.lantern_overrides?.[upper(point.lantern_id)];
  if (lantern) return { ...lantern, from: 'LANTERN' };
  const group = controlProfiles.group_overrides?.[upper(point.group_id)];
  if (group) return { ...group, from: 'GROUP' };
  const index = controlProfiles.default_profile ?? DEFAULT_CONTROL_PROFILE;
  return { index, profile: controlProfiles.profiles?.[String(index)] || null, from: 'DEFAULT' };
}

/*
 * A lantern's effective target. A manual command is the source only when it
 * differs from the timetable: nodes report manual mode at the routine dusk
 * and dawn switching too (overviewOffReason), and a command that matches the
 * timetable is the timetable's.
 */
export function controlOf(point = {}, controlProfiles = {}, nowMs = Date.now()) {
  const { profile } = profileFor(point, controlProfiles);
  const timetable = profile ? controlTargetAt(profile, nowMs).target : null;
  const manual = point.manual_command ?? manualCommandOf(point, nowMs);
  if (manual && manual !== timetable) return { target: manual, source: 'MANUAL' };
  return timetable ? { target: timetable, source: 'TIMETABLE' } : null;
}

// Out of service under a field report: not expected to light, not counted.
const isOutOfService = (point = {}) =>
  Boolean(point.field_report_id) || point.field_report_hidden === true;

export function countControlTargets(points = [], controlProfiles = {}, nowMs = Date.now()) {
  const counts = { ON: 0, DIM: 0, OFF: 0, TIMETABLE: 0, MANUAL: 0 };
  for (const point of points) {
    if (!point || isOutOfService(point)) continue;
    const control = controlOf(point, controlProfiles, nowMs);
    if (!control) continue;
    counts[control.target] += 1;
    counts[control.source] += 1;
  }
  return counts;
}
