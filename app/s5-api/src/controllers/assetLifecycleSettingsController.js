import {
  LIFECYCLE_PERIODS,
  loadAssetLifecycleSettings,
  savePeriodDays,
  validatePeriodDays,
} from '../services/assetLifecycleSettingsService.js';
import { forceLanternStateRevision } from '../services/lanternStateService.js';

const actorName = (user) => user?.display_name || user?.username || null;

export async function getAssetLifecycleSettings(req, res, next) {
  try {
    res.json(await loadAssetLifecycleSettings());
  } catch (error) {
    next(error);
  }
}

// Any of the periods, as { <kind>: { days } }: newly_installed, project,
// construction, accident. All are checked before any is saved.
export async function updateAssetLifecycleSettings(req, res, next) {
  try {
    const body = req.body || {};
    const changes = [];
    for (const kind of Object.keys(LIFECYCLE_PERIODS)) {
      if (body[kind] === undefined) continue;
      const { days, error } = validatePeriodDays(kind, body[kind]?.days);
      if (error) return res.status(400).json({ error, kind });
      changes.push([kind, days]);
    }
    if (!changes.length) return res.status(400).json({ error: 'Nothing to change' });
    const user = { userId: req.accountUser?.id || null, userName: actorName(req.accountUser) };
    let settings = null;
    for (const [kind, days] of changes) settings = await savePeriodDays(kind, days, user);
    // The Newly Installed period decides every lantern's marker: the map's
    // overlay is cached on the state revision, so move it now.
    if (changes.some(([kind]) => kind === 'newly_installed')) forceLanternStateRevision();
    return res.json(settings);
  } catch (error) {
    return next(error);
  }
}
