export function nightStatusBucket(record = {}) {
  const ruleId = String(record.night_outcome_rule_id || '')
    .trim()
    .toUpperCase();
  if (ruleId === 'R01') return 'normal_off';
  if (ruleId === 'R02') return 'normal_on';

  if (String(record.status || '').toLowerCase() === 'normal') {
    if (record.actualDim === true) return 'other';
    return record.actualOn === true ? 'normal_on' : 'normal_off';
  }

  return 'other';
}

export function emptyNightStatusCounts() {
  return {
    normal_on: 0,
    normal_off: 0,
    other: 0,
  };
}

export function countNightStatusBuckets(records = []) {
  return records.reduce((counts, record) => {
    counts[nightStatusBucket(record)] += 1;
    return counts;
  }, emptyNightStatusCounts());
}
