/*
 * From when the stored fault history is the three device fault layers' (user,
 * 29 Oct; WORKBOOK_CONFIG.deviceFaultLayers): the engine judged them live from
 * 29 Oct 03:25Z, and the nights since 21 Oct 12:00 MYT were re-judged under
 * them (rejudgeHistoricalRuleEvents.js, the old events kept in
 * streetlight_rule_events_archive). An R08 or R17 stored from then on is what
 * the layers found, so the controller's result bits must not re-read it as the
 * other one (lampFaultNodeOutputs, historicalAreaStateService), and Historical
 * sets ON / OFF for a fault as the live map does. Hours stored before keep the
 * readings they were stored under.
 */
export const DEVICE_FAULT_LAYERS_FROM_MS = Date.parse('2026-10-21T04:00:00Z');
