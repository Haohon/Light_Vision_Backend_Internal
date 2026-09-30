import { lanternOverviewTemplate } from './template.js';
import { mountLanternOverview } from './render.js';

export function viewLanternOverview() {
  return lanternOverviewTemplate();
}

viewLanternOverview.afterRender = async function () {
  await mountLanternOverview();
};
