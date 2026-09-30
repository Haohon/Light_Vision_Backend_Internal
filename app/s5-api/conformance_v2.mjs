// Rule Engine V2 conformance harness.
// Cases are transcribed from the normative documents:
//   T01-T17  = SL_Engine_Rules_V2_Format_Revised (Acceptance Test Cases sheet)
//   TC-0xx   = Draft5-Lantern_Faulty_Classification_V2_SELMOS_Aligned section 12
//   B-xx     = boundary tests mandated by the Full-Stack Guide section 16
import { classifyStreetlightV2, RULE_CATALOG, DEFAULT_V2_CONFIG } from './src/services/streetlightRuleEngineV2.js';

const NOW = new Date('2026-08-27T06:00:00Z');        // 14:00 MYT -> inside the >9AM <6PM R04 window
const TS  = new Date('2026-08-27T05:59:30Z').toISOString();

const obs = (o = {}) => ({
  parse_ok: true, parse_errors: [], schema_version: 'SL_CANONICAL_V2_1',
  data_source: 'SELMOS_DB', node_id: 'TEST', source_timestamp: TS,
  vrms: null, irms: null, power_w: null, zcd: 1, gps_timefix: 1,
  on_ctrl: null, off_ctrl: null, ...o,
});
const cmd = (lamp_ctrl) => ({ command_evidence: { compact_lamp_ctrl_confirmed: true, lamp_ctrl } });

// A full R04-shaped reading observed 30s before `iso`, so only the position of
// the evaluation instant inside the >9AM/<6PM window is under test.
const atWindowTime = (iso) => {
  const now = new Date(iso);
  return [
    obs({
      vrms: 230, power_w: 50, irms: 0.25, zcd: 1, gps_timefix: 0,
      source_timestamp: new Date(now.getTime() - 30_000).toISOString(),
    }),
    { ...cmd(0), now },
  ];
};

// [id, observation, context, expected rule id, note]
const CASES = [
  ['T01', obs({ vrms: 119.9, power_w: 0,  irms: 0,     zcd: 0 }), cmd(0), 'R12', 'Below 120V + no ZCD => power loss, POWER_LOSS only'],
  ['T02', obs({ vrms: 80,    power_w: 0,  irms: 0.005, zcd: 1 }), cmd(0), 'R05', 'R05 asserted; POWER_LOSS suppressed'],
  ['T03', obs({ vrms: 120,   power_w: 0,  irms: 0,     zcd: 1 }), cmd(0), 'R10', 'Exact 120V boundary -> low voltage'],
  ['T04', obs({ vrms: 205.9, power_w: 5,  irms: 0.005, zcd: 1 }), cmd(0), 'R10', 'Just below 206V'],
  ['T05', obs({ vrms: 206,   power_w: 5,  irms: 0.005, zcd: 1 }), cmd(0), 'R01', 'Exact 206V boundary -> normal region'],
  ['T06', obs({ vrms: 260,   power_w: 5,  irms: 0.005, zcd: 1 }), cmd(0), 'R01', 'Exact 260V boundary -> normal region'],
  ['T07', obs({ vrms: 260.1, power_w: 5,  irms: 0.005, zcd: 1 }), cmd(0), 'R11', 'Just above 260V'],
  ['T08', obs({ vrms: 230,   power_w: 3,  irms: 0.005, zcd: 1 }), cmd(0), 'R01', 'Former Rule 7 lantern fault is retired'],
  ['T09', obs({ vrms: 230,   power_w: 50, irms: 0.25,  zcd: 1, off_ctrl: 0, gps_timefix: 0 }), cmd(0), 'R04', 'OFF command but meaningful active load (rules table: GPS Fix = 0)'],
  ['T10', obs({ vrms: 230,   power_w: 2,  irms: 0.02,  zcd: 1 }), cmd(1), 'R08', 'ON command but load too low'],
  ['T11', obs({ vrms: 230,   power_w: 100,irms: 0.5,   zcd: 1 }), cmd(1), 'R02', 'Healthy ON example'],
  ['T12', obs({ vrms: 230,   power_w: 60, irms: 0.3,   zcd: 1 }),
   { ...cmd(2), dim_envelope: { approved: true, power_min_w: 40, power_max_w: 80, current_min_a: 0.2, current_max_a: 0.5 } },
   'R03', 'Healthy DIM example (Other Input: DIM characterization says expected)'],
  ['T13', obs({ vrms: 230,   power_w: 50, irms: 0.25,  zcd: 0 }), cmd(0), 'R07', 'Healthy Vrms but missing ZCD, before lamp interpretation'],
  ['T14', obs({ vrms: 230,   power_w: 60, irms: 0.3,   zcd: 1, gps_timefix: 0 }), cmd(2), 'R06', 'GPS invalid while DIM'],

  ['TC-004', obs({ vrms: 230, power_w: 10.00, irms: 0.005, zcd: 1 }), cmd(0), 'R01', 'power<=10W and current<=0.010A'],
  ['TC-005', obs({ vrms: 230, power_w: 10.01, irms: 0.25,  zcd: 1, off_ctrl: 0, gps_timefix: 0 }), cmd(0), 'R04', 'power just above the 10W OFF boundary'],
  ['TC-010', obs({ vrms: 119.9, power_w: 0, irms: 0, zcd: 0 }), cmd(0), 'R12', 'Vrms=119.9, ZCD=0'],
  ['TC-011', obs({ vrms: 120.0, power_w: 0, irms: 0, zcd: 1 }), cmd(0), 'R10', '120V belongs to low-voltage region'],
  ['TC-012', obs({ vrms: 205.99, power_w: 0, irms: 0, zcd: 1 }), cmd(0), 'R10', 'Vrms=205.99'],
  ['TC-013', obs({ vrms: 206.0, power_w: 100, irms: 0.5, zcd: 1 }), cmd(1), 'R02', 'Normal-voltage boundary, continue lamp evaluation'],
  ['TC-014', obs({ vrms: 260.0, power_w: 100, irms: 0.5, zcd: 1 }), cmd(1), 'R02', 'Normal-voltage boundary, do not classify high voltage'],
  ['TC-015', obs({ vrms: 260.01, power_w: 0, irms: 0, zcd: 1 }), cmd(0), 'R11', 'Vrms=260.01'],
  ['TC-006', obs({ vrms: 80, power_w: 0, irms: 0.005, zcd: 1 }), cmd(0), 'R05', 'Vrms=80, ZCD=1, Irms<0.010, lamp_ctrl=OFF'],
  ['TC-007', obs({ vrms: 230, power_w: 60, irms: 0.3, zcd: 0 }), cmd(1), 'R07', 'ZCD=0 wins over lamp state, any load/command'],

  // Boundary tests the guide requires at exactly 206.0 / 260.0 with ZCD absent.
  ['B-01', obs({ vrms: 206.0, power_w: 50, irms: 0.25, zcd: 0 }), cmd(0), 'R07', 'ZCD=0 at the exact 206V lower boundary'],
  ['B-02', obs({ vrms: 260.0, power_w: 50, irms: 0.25, zcd: 0 }), cmd(0), 'R07', 'ZCD=0 at the exact 260V upper boundary'],
  // R04 row terms, from the workbook rules table: lamp_ctrl = 0 (OFF),
  // ZCD = 1, GPS Fix = 0. Off_Ctrl is not a column of that table.
  ['B-03', obs({ vrms: 230, power_w: 50, irms: 0.25, zcd: 1, gps_timefix: 0 }), cmd(0), 'R04', 'Off_Ctrl is not an R04 column; an unreported off_ctrl must not block R04'],
  ['B-06', obs({ vrms: 230, power_w: 50, irms: 0.25, zcd: 1, gps_timefix: 0, off_ctrl: 1 }), cmd(0), 'R04', 'Off_Ctrl = 1 must likewise not block R04'],
  ['B-07', obs({ vrms: 206, power_w: 10.01, irms: 0.101, zcd: 1, gps_timefix: 0 }), cmd(0), 'R04', 'R04 at every lower boundary of its row at once'],
  ['B-10', obs({ vrms: 230, power_w: 50, irms: 0.100, zcd: 1, gps_timefix: 0 }), cmd(0), null, 'Irms must exceed 0.100 A, not merely reach it'],
  ['B-15', obs({ vrms: 230, power_w: 50, irms: 0.25, zcd: 0, gps_timefix: 0 }), cmd(0), 'R07', 'ZCD = 0 fails the R04 row and R07 claims it'],
  // GPS Fix = 'Any' on the R01/R02/R03 rows: GPS must not change a normal state.
  ['B-16', obs({ vrms: 230, power_w: 3, irms: 0.005, zcd: 1, gps_timefix: 0 }), cmd(0), 'R01', 'R01 GPS Fix = Any (0)'],
  ['B-17', obs({ vrms: 230, power_w: 3, irms: 0.005, zcd: 1, gps_timefix: 3 }), cmd(0), 'R01', 'R01 GPS Fix = Any (3)'],
  ['B-18', obs({ vrms: 230, power_w: 100, irms: 0.5, zcd: 1, gps_timefix: 3 }), cmd(1), 'R02', 'R02 GPS Fix = Any (3)'],
  ['B-11', atWindowTime('2026-08-27T01:00:00Z'), null, '09:00 MYT exactly is not yet inside the >9AM window'],
  ['B-12', atWindowTime('2026-08-27T01:01:00Z'), 'R04', '09:01 MYT is inside the window'],
  ['B-13', atWindowTime('2026-08-27T09:59:00Z'), 'R04', '17:59 MYT is still inside the window'],
  ['B-14', atWindowTime('2026-08-27T10:00:00Z'), null, '18:00 MYT exactly is outside the <6PM window'],
  // DIM with healthy load but no characterized envelope configured.
  ['B-04', obs({ vrms: 230, power_w: 60, irms: 0.3, zcd: 1 }), cmd(2), null, 'Guide 14: missing profile must return UNKNOWN, not a guessed DIM envelope'],
  // R06 must coexist rather than mask a normal electrical state.
  ['B-05', obs({ vrms: 230, power_w: 100, irms: 0.5, zcd: 1, gps_timefix: 0 }), cmd(1), 'R02', 'GPS invalid must not mask NORMAL_ON (R06 secondary)'],

  // ---- ACCEPTED DEVIATION FROM THE WORKBOOK, agreed with the spec owner on
  // 2026-08-27: the R04 row's GPS Fix = 0 column is NOT required.
  //
  // GPS Fix = 0 is one cause of a day burner (a controller with no time fix
  // cannot know it is daytime). Requiring it made R04 miss every other cause,
  // above all a relay that failed to open. When measured, 6 of the 7 lanterns
  // matching all other R04 terms held a valid GPS lock -- 666F at 172 W and
  // 94D6 at 173 W among them -- and were displayed as plain ON. R04 now matches
  // the symptom. These cases pin that behaviour so it cannot silently regress
  // back to the literal table.
  ['D-01', obs({ vrms: 260, power_w: 50, irms: 0.25, zcd: 1, gps_timefix: 3 }), cmd(0), 'R04', 'DEVIATION: GPS Fix = 3 (valid lock) still raises R04'],
  ['D-02', obs({ vrms: 230, power_w: 50, irms: 0.25, zcd: 1, gps_timefix: 1 }), cmd(0), 'R04', 'DEVIATION: GPS Fix = 1 (valid lock) still raises R04'],
  ['D-03', obs({ vrms: 230, power_w: 172, irms: 0.78, zcd: 1, gps_timefix: 1, off_ctrl: 1 }), cmd(0), 'R04', 'DEVIATION: the real 666F relay-stuck-closed case is now classified'],
  ['D-04', obs({ vrms: 230, power_w: 3, irms: 0.005, zcd: 1, gps_timefix: 1 }), cmd(0), 'R01', 'the deviation must not turn a genuinely OFF lantern into R04'],
];

let pass = 0; const fails = [];
for (const rawCase of CASES) {
  // Window cases supply [observation, context] as a single pair.
  const [id, o, ctx, expected, note] = Array.isArray(rawCase[1])
    ? [rawCase[0], rawCase[1][0], rawCase[1][1], rawCase[2], rawCase[3]]
    : rawCase;
  let got = null, health = null, sec = [], err = null;
  try {
    const d = classifyStreetlightV2(o, { now: NOW, ...ctx });
    got = d.primary_rule_id; health = d.health_status; sec = (d.secondary_faults || []).map(s => s.rule_id || s);
  } catch (e) { err = e.message; }
  const ok = got === expected;
  if (ok) pass++;
  else fails.push({ id, expected, got: got ?? (err ? 'THREW: ' + err : 'null'), health, sec, note });
}
console.log(`\nRULE ENGINE V2 CONFORMANCE: ${pass}/${CASES.length} passed\n`);
if (fails.length) {
  console.log('FAILURES:');
  for (const f of fails) {
    console.log(`  ${f.id}: expected ${f.expected}, got ${f.got}  [health=${f.health} secondary=${JSON.stringify(f.sec)}]`);
    console.log(`        doc: ${f.note}`);
  }
}
// Catalog conformance vs the workbook's Rule Matrix.
const DOC = {
  R01:{h:'NORMAL',p:100,d:null,c:'NORMAL',s:'info'},   R02:{h:'NORMAL',p:100,d:null,c:'NORMAL',s:'info'},
  R03:{h:'NORMAL',p:100,d:null,c:'NORMAL',s:'info'},
  R04:{h:'NODE_FAULT',p:30,d:'node_controller',c:'LANTERN_FAULT',s:'major'},
  R05:{h:'SENSOR_FAULT',p:10,d:'sensor',c:'NODE_FAULT',s:'critical'},
  R06:{h:'NODE_FAULT',p:40,d:'timing',c:'NODE_FAULT',s:'minor'},
  R07:{h:'SENSOR_FAULT',p:10,d:'sensor',c:'NODE_FAULT',s:'critical'},
  R08:{h:'FAULTY',p:20,d:'lantern_or_controller',c:'LANTERN_FAULT',s:'major'},
  R09:{h:'FAULTY',p:20,d:'lantern_or_driver',c:'LANTERN_FAULT',s:'major'},
  R10:{h:'SUPPLY_FAULT',p:20,d:'supply',c:'POWER_FAULT',s:'major'},
  R11:{h:'SUPPLY_FAULT',p:10,d:'supply',c:'POWER_FAULT',s:'critical'},
  R12:{h:'SUPPLY_FAULT',p:5,d:'supply',c:'POWER_FAULT',s:'critical'},
  R13:{h:'CRITICAL',p:1,d:'supply',c:'AREA_FAULT',s:'critical'},
  R14:{h:'ASSET_FAULT',p:20,d:'asset',c:'ASSET_FAULT',s:'major'},
  R15:{h:'SUPPLY_FAULT',p:20,d:'power_quality',c:'POWER_FAULT',s:'major'},
};
console.log('\nCATALOG vs WORKBOOK RULE MATRIX:');
let cbad = 0;
for (const [id, want] of Object.entries(DOC)) {
  const got = RULE_CATALOG[id]; const diffs = [];
  if (got.health !== want.h) diffs.push(`health ${got.health}!=${want.h}`);
  if (got.priority !== want.p) diffs.push(`priority ${got.priority}!=${want.p}`);
  if (got.domain !== want.d) diffs.push(`domain ${got.domain}!=${want.d}`);
  if (got.category !== want.c) diffs.push(`category ${got.category}!=${want.c}`);
  if (got.severity !== want.s) diffs.push(`severity ${got.severity}!=${want.s}`);
  if (diffs.length) { cbad++; console.log(`  ${id}: ${diffs.join(' | ')}`); }
}
if (!cbad) console.log('  all rules match');
console.log('\nCONFIG vs PARAMETER REGISTRY:');
const P = { voltageLossMaxExclusive:120, voltageLowMaxExclusive:206, voltageHighMaxInclusive:260,
            powerOffMaxInclusive:10, currentOffMaxInclusive:0.010, currentOnMinInclusive:0.100,
            r13MinAffected:3, r13MinRatio:0.70, r13CorrelationSeconds:30 };
for (const [k,v] of Object.entries(P)) {
  const got = DEFAULT_V2_CONFIG[k];
  console.log(`  ${k}: ${got} ${got===v?'OK':'!= doc '+v}`);
}
for (const k of ['voltageLowClear','voltageHighClear']) {
  console.log(`  ${k}: ${DEFAULT_V2_CONFIG[k] === undefined ? 'MISSING (doc: V_LOW_CLEAR=211 / V_HIGH_CLEAR=255)' : DEFAULT_V2_CONFIG[k]}`);
}
console.log(`  confirmCount: ${DEFAULT_V2_CONFIG.confirmCount} (doc: 3 x HB Seq for R05/R07/R08/R09/R10/R11; 1 x HB for R06/R12/R14)`);

// Output-contract checks (Draft5 section 5 / section 7).
import { classifyStreetlightV2 as CZ } from './src/services/streetlightRuleEngineV2.js';
const NOW2=new Date('2026-08-27T06:00:00Z'), TS2=new Date('2026-08-27T05:59:30Z').toISOString();
const B={parse_ok:true,parse_errors:[],data_source:'SELMOS_DB',node_id:'T',source_timestamp:TS2,zcd:1,gps_timefix:1};
console.log('\nOUTPUT CONTRACT:');
const n1=CZ({...B,vrms:230,power_w:3,irms:0.005},{command_evidence:{compact_lamp_ctrl_confirmed:true,lamp_ctrl:0},now:NOW2});
console.log(`  R01 fault_code=${JSON.stringify(n1.fault_code)} (doc: null)  severity=${n1.severity} (doc: info)  lantern_faulty=${n1.lantern_faulty} (doc: false)`);
const n2=CZ({...B,vrms:230,power_w:60,irms:0.3,gps_timefix:0},{command_evidence:{compact_lamp_ctrl_confirmed:true,lamp_ctrl:2},now:NOW2});
console.log(`  R06 coexistence: primary=${n2.primary_rule_id} secondary=${JSON.stringify((n2.secondary_faults||[]).map(f=>f.rule_id))} (doc: R06 must appear as a coexisting secondary fault)`);
const n3=CZ({...B,vrms:230,power_w:50,irms:0.25,gps_timefix:0},{command_evidence:{compact_lamp_ctrl_confirmed:true,lamp_ctrl:0},now:NOW2});
console.log(`  R04 rule_category=${n3.rule_category} (doc: LANTERN_FAULT) health=${n3.health_status} (doc: NODE_FAULT) lantern_faulty=${n3.lantern_faulty} (doc: false)`);
const n4=CZ({...B,vrms:230,power_w:2,irms:0.02},{command_evidence:{compact_lamp_ctrl_confirmed:true,lamp_ctrl:1},now:NOW2});
console.log(`  R08 health=${n4.health_status} (doc: FAULTY) domain=${n4.fault_domain} eligible=${n4.lantern_faulty_eligible} lantern_faulty=${n4.lantern_faulty} (doc: false until confirmed)`);
