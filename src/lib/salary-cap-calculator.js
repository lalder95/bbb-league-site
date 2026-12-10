import { getRookieSalary } from '@/utils/rookieSalaryScale';

export const CAP_YEAR_KEYS = ['curYear', 'year2', 'year3', 'year4'];
export const SALARY_CAP = 300;

const YEAR_FIELD_MAP = {
  curYear: { salary: 'Relative Year 1 Salary', dead: 'Relative Year 1 Dead', offset: 0 },
  year2: { salary: 'Relative Year 2 Salary', dead: 'Relative Year 2 Dead', offset: 1 },
  year3: { salary: 'Relative Year 3 Salary', dead: 'Relative Year 3 Dead', offset: 2 },
  year4: { salary: 'Relative Year 4 Salary', dead: 'Relative Year 4 Dead', offset: 3 },
};

// Rounds up to the next tenth (2.11 -> 2.2); the toFixed pass absorbs float noise so 2.1 stays 2.1, and + 0 turns -0 into 0.
export function roundCapValue(value) {
  return Math.ceil(Number((Number(value) * 10).toFixed(6))) / 10 + 0;
}

function toNumber(value) {
  const parsed = Number.parseFloat(String(value ?? '').replace(/[$,]/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function createCapYear() {
  return {
    total: SALARY_CAP,
    active: 0,
    dead: 0,
    fines: 0,
    rookie: 0,
    deadCapAccelerationDebit: 0,
    deadCapAccelerationCredit: 0,
    deadCapAccelerationPenalty: 0,
    deadCapAccelerationPrincipal: 0,
    remaining: SALARY_CAP,
  };
}

export function createEmptyCap() {
  return CAP_YEAR_KEYS.reduce((cap, yearKey) => {
    cap[yearKey] = createCapYear();
    return cap;
  }, {});
}

export function parseTeamFinesCsv(csvText) {
  return String(csvText || '')
    .split(/\r?\n/)
    .slice(1)
    .filter((row) => row.trim())
    .reduce((finesByTeam, row) => {
      const [team, curYear, year2, year3, year4] = row.split(',');
      if (!team?.trim()) return finesByTeam;
      finesByTeam[team.trim()] = {
        curYear: toNumber(curYear),
        year2: toNumber(year2),
        year3: toNumber(year3),
        year4: toNumber(year4),
      };
      return finesByTeam;
    }, {});
}

export function getDraftPickYearAmount(pick, capYear) {
  const salary = toNumber(pick?.salary ?? pick?.pickSalary);
  const pickSeason = Number(pick?.season);
  const resolvedCapYear = Number(capYear);

  if (!salary || !Number.isFinite(pickSeason) || !Number.isFinite(resolvedCapYear)) return 0;
  if (resolvedCapYear < pickSeason || resolvedCapYear > pickSeason + 2) return 0;

  const offset = resolvedCapYear - pickSeason;
  const multiplier = offset === 0 ? 1 : offset === 1 ? 1.1 : 1.21;
  return Math.round(salary * multiplier * 10) / 10;
}

export function getCapYearForKey(yearKey, baseSeason) {
  const baseYear = Number(baseSeason) || new Date().getFullYear();
  return baseYear + (YEAR_FIELD_MAP[yearKey]?.offset || 0);
}

export function calculateTeamCapSnapshot({
  teamName,
  contracts = [],
  finesByTeam = {},
  rookiePicks = [],
  baseSeason,
  includeRookieObligations = false,
  deadCapModifiers = null,
}) {
  const cap = createEmptyCap();
  const normalizedTeam = String(teamName || '').trim();

  contracts
    .filter((contract) => String(contract?.TeamDisplayName ?? contract?.team ?? '').trim() === normalizedTeam)
    .forEach((contract) => {
      const isActive = ['Active', 'Future'].includes(String(contract?.Status ?? contract?.status ?? '').trim());
      CAP_YEAR_KEYS.forEach((yearKey) => {
        const fields = YEAR_FIELD_MAP[yearKey];
        const value = toNumber(isActive
          ? contract?.[fields.salary] ?? contract?.[yearKey]
          : contract?.[fields.dead] ?? contract?.[`dead${yearKey.charAt(0).toUpperCase()}${yearKey.slice(1)}`]);
        cap[yearKey][isActive ? 'active' : 'dead'] += value;
      });
    });

  const teamFines = finesByTeam[normalizedTeam] || {};
  CAP_YEAR_KEYS.forEach((yearKey) => {
    cap[yearKey].fines = toNumber(teamFines[yearKey]);
    if (includeRookieObligations) {
      const capYear = getCapYearForKey(yearKey, baseSeason);
      cap[yearKey].rookie = rookiePicks.reduce((sum, pick) => sum + getDraftPickYearAmount(pick, capYear), 0);
    }
    cap[yearKey].remaining = roundCapValue(cap[yearKey].total
      - cap[yearKey].active
      - cap[yearKey].dead
      - cap[yearKey].fines
      - cap[yearKey].rookie);
  });

  return deadCapModifiers ? applyDeadCapAccelerationModifiers(cap, deadCapModifiers) : cap;
}

export function createRookiePickObligation({ season, round, pickPosition }) {
  return {
    season: Number(season),
    salary: getRookieSalary(Number(round), Number(pickPosition)),
  };
}

export function roundAccelerationValue(value) {
  return Math.round((Number(value) || 0) * 10) / 10 + 0;
}

// 10% early-payoff fee per target-year election, never less than $0.1.
export function getAccelerationFee(incrementAmount) {
  const increment = roundAccelerationValue(incrementAmount);
  if (increment <= 0) return 0;
  return Math.max(0.1, roundAccelerationValue(increment * 0.1));
}

export function getDeadCapAccelerationLimit(targetOffset, deadCapAmount) {
  const offset = Number(targetOffset);
  const deadCap = roundAccelerationValue(deadCapAmount);
  const percentByOffset = { 1: 0.5, 2: 0.75, 3: 1 };
  const percent = percentByOffset[offset];
  if (!percent) return 0;
  return roundAccelerationValue(deadCap * percent);
}

export function mapDeadCapAccelerationsToModifiers({
  records = [],
  teamName,
  baseSeason,
}) {
  const normalizedTeam = String(teamName || '').trim().toLowerCase();
  const baseYear = Number(baseSeason);
  const modifiers = createEmptyCap();

  if (!normalizedTeam || !Number.isFinite(baseYear)) return modifiers;

  (Array.isArray(records) ? records : [])
    .filter((record) => String(record?.team || '').trim().toLowerCase() === normalizedTeam)
    .filter((record) => String(record?.status || 'active').toLowerCase() === 'active')
    .forEach((record) => {
      const debitSeason = Number(record.debitSeason);
      const creditSeason = Number(record.creditSeason);
      const principal = roundAccelerationValue(record.acceleratedAmount);
      const penalty = roundAccelerationValue(record.penaltyAmount);

      const debitOffset = debitSeason - baseYear;
      const creditOffset = creditSeason - baseYear;
      const debitKey = CAP_YEAR_KEYS[debitOffset];
      const creditKey = CAP_YEAR_KEYS[creditOffset];

      if (debitKey) {
        modifiers[debitKey].deadCapAccelerationDebit = roundAccelerationValue(modifiers[debitKey].deadCapAccelerationDebit + principal + penalty);
        modifiers[debitKey].deadCapAccelerationPenalty = roundAccelerationValue(modifiers[debitKey].deadCapAccelerationPenalty + penalty);
        modifiers[debitKey].deadCapAccelerationPrincipal = roundAccelerationValue(modifiers[debitKey].deadCapAccelerationPrincipal + principal);
      }
      if (creditKey) {
        modifiers[creditKey].deadCapAccelerationCredit = roundAccelerationValue(modifiers[creditKey].deadCapAccelerationCredit + principal);
      }
    });

  return modifiers;
}

export function applyDeadCapAccelerationModifiers(cap, modifiers) {
  const adjusted = { ...cap };
  CAP_YEAR_KEYS.forEach((yearKey) => {
    const source = modifiers?.[yearKey] || {};
    const debit = roundAccelerationValue(source.deadCapAccelerationDebit);
    const credit = roundAccelerationValue(source.deadCapAccelerationCredit);
    const baseYear = cap?.[yearKey] || {};
    adjusted[yearKey] = {
      ...baseYear,
      deadCapAccelerationDebit: debit,
      deadCapAccelerationCredit: credit,
      deadCapAccelerationPenalty: roundAccelerationValue(source.deadCapAccelerationPenalty),
      deadCapAccelerationPrincipal: roundAccelerationValue(source.deadCapAccelerationPrincipal),
      remaining: roundCapValue(roundAccelerationValue((baseYear.remaining ?? (baseYear.total - baseYear.active - baseYear.dead - baseYear.fines - (baseYear.rookie || 0))) - debit + credit)),
    };
  });
  return adjusted;
}