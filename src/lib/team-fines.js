function toNumber(value) {
  const parsed = Number.parseFloat(String(value ?? '').replace(/[$,]/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

export function teamFinesListToMap(teamFines, baseYear = new Date().getFullYear()) {
  const resolvedBaseYear = Number(baseYear);

  return (Array.isArray(teamFines) ? teamFines : []).reduce((accumulator, entry) => {
    const team = String(entry?.team || '').trim();
    if (!team) return accumulator;

    if (!accumulator[team]) {
      accumulator[team] = { curYear: 0, year2: 0, year3: 0, year4: 0 };
    }

    const fineYear = Number(entry?.year);
    const yearOffset = fineYear - resolvedBaseYear;
    const yearKey = ['curYear', 'year2', 'year3', 'year4'][yearOffset];

    if (yearKey) {
      accumulator[team][yearKey] += toNumber(entry?.amount);
    } else if (!Number.isFinite(fineYear)) {
      accumulator[team].curYear += toNumber(entry?.curYear);
      accumulator[team].year2 += toNumber(entry?.year2);
      accumulator[team].year3 += toNumber(entry?.year3);
      accumulator[team].year4 += toNumber(entry?.year4);
    }

    return accumulator;
  }, {});
}
