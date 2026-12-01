const EPS = 1e-9;
const PLAYOFF_SPOTS = 6;
const BYE_SPOTS = 2;
const MAX_EXACT_GAMES = 18;

function teamScore(team) {
  return (Number(team.wins) || 0) + 0.5 * (Number(team.ties) || 0);
}

function groupPairs(matchups) {
  const byId = new Map();
  (Array.isArray(matchups) ? matchups : []).forEach((entry) => {
    if (entry?.matchup_id == null) return;
    if (!byId.has(entry.matchup_id)) byId.set(entry.matchup_id, []);
    byId.get(entry.matchup_id).push(entry);
  });
  return Array.from(byId.values()).filter((pair) => pair.length === 2);
}

function buildHeadToHead(weeks, matchupsByWeek) {
  const h2h = new Map();
  const add = (a, b, value) => {
    const key = `${a}:${b}`;
    h2h.set(key, (h2h.get(key) || 0) + value);
  };
  weeks.forEach((week) => {
    groupPairs(matchupsByWeek?.[week]).forEach(([left, right]) => {
      const a = Number(left.roster_id);
      const b = Number(right.roster_id);
      const lp = Number(left.points) || 0;
      const rp = Number(right.points) || 0;
      if (lp === 0 && rp === 0) return;
      if (lp > rp) add(a, b, 1);
      else if (rp > lp) add(b, a, 1);
      else {
        add(a, b, 0.5);
        add(b, a, 0.5);
      }
    });
  });
  return h2h;
}

// Order: record, head-to-head among tied teams, points for, points against (higher).
function rankTeams(teams, h2h) {
  const sorted = [...teams].sort((a, b) => teamScore(b) - teamScore(a));
  const result = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i + 1;
    while (j < sorted.length && Math.abs(teamScore(sorted[j]) - teamScore(sorted[i])) < EPS) j += 1;
    const group = sorted.slice(i, j);
    if (group.length > 1) {
      const h2hValue = (team) =>
        group.reduce((sum, other) => (other === team ? sum : sum + (h2h.get(`${team.rosterId}:${other.rosterId}`) || 0)), 0);
      group.sort((a, b) => {
        const diff = h2hValue(b) - h2hValue(a);
        if (Math.abs(diff) > EPS) return diff;
        if (b.pointsFor !== a.pointsFor) return b.pointsFor - a.pointsFor;
        return b.pointsAgainst - a.pointsAgainst;
      });
    }
    result.push(...group);
    i = j;
  }
  return result;
}

function buildSeeds(teams, h2h) {
  const ranked = rankTeams(teams, h2h);
  const winners = [];
  const seenDivisions = new Set();
  ranked.forEach((team) => {
    if (!seenDivisions.has(team.division)) {
      seenDivisions.add(team.division);
      winners.push(team);
    }
  });
  const winnerIds = new Set(winners.map((team) => team.rosterId));
  const wildcards = ranked.filter((team) => !winnerIds.has(team.rosterId));
  const seedOrder = [...winners, ...wildcards.slice(0, Math.max(0, PLAYOFF_SPOTS - winners.length))];
  return { ranked, winnerIds, seedOrder };
}

// Tie-aware flags for team `t` given a vector of final scores (ties break against t for "guaranteed", for t for "possible").
function evaluateTeam(t, scores, divisionMembers, teamDivision, wildcardSlots) {
  const own = teamDivision[t];
  const wT = scores[t];
  let possibleDiv = true;
  let guaranteedDiv = true;
  let strictExtra = 0;
  let geExtra = 0;
  let divsAboveStrict = 0;
  let divsAboveGe = 0;

  for (let d = 0; d < divisionMembers.length; d += 1) {
    const members = divisionMembers[d];
    let strict = 0;
    let ge = 0;
    let max = -Infinity;
    for (let k = 0; k < members.length; k += 1) {
      const i = members[k];
      if (i === t) continue;
      const s = scores[i];
      if (s > max) max = s;
      if (s > wT + EPS) strict += 1;
      if (s >= wT - EPS) ge += 1;
    }
    if (d === own) {
      if (strict > 0) possibleDiv = false;
      if (ge > 0) guaranteedDiv = false;
    } else {
      if (max > wT + EPS) divsAboveStrict += 1;
      if (max >= wT - EPS) divsAboveGe += 1;
    }
    if (strict > 1) strictExtra += strict - 1;
    if (ge > 1) geExtra += ge - 1;
  }

  const possibleIn = possibleDiv || strictExtra <= wildcardSlots - 1;
  const guaranteedIn = guaranteedDiv || geExtra <= wildcardSlots - 1;
  const guaranteedBye = guaranteedDiv && divsAboveGe <= BYE_SPOTS - 1;
  return { possibleIn, guaranteedIn, guaranteedDiv, guaranteedBye };
}

function analyzeClinching({ teams, games, remainingByTeam, baseScores, maxExactGames = MAX_EXACT_GAMES }) {
  const indexById = new Map(teams.map((team, index) => [team.rosterId, index]));
  const divisionKeys = Array.from(new Set(teams.map((team) => team.division)));
  const divisionMembers = divisionKeys.map((key) =>
    teams.map((team, index) => (team.division === key ? index : -1)).filter((index) => index >= 0)
  );
  const teamDivision = teams.map((team) => divisionKeys.indexOf(team.division));
  const wildcardSlots = Math.max(0, PLAYOFF_SPOTS - divisionKeys.length);
  const base = baseScores || teams.map(teamScore);
  const count = teams.length;

  const everIn = new Array(count).fill(false);
  const alwaysIn = new Array(count).fill(true);
  const alwaysDiv = new Array(count).fill(true);
  const alwaysBye = new Array(count).fill(true);

  const record = (t, flags) => {
    if (flags.possibleIn) everIn[t] = true;
    if (!flags.guaranteedIn) alwaysIn[t] = false;
    if (!flags.guaranteedDiv) alwaysDiv[t] = false;
    if (!flags.guaranteedBye) alwaysBye[t] = false;
  };

  const gameIdx = games
    .map(([a, b]) => [indexById.get(a), indexById.get(b)])
    .filter(([a, b]) => a != null && b != null);

  if (gameIdx.length > 0 && gameIdx.length <= maxExactGames) {
    const total = 2 ** gameIdx.length;
    const scores = new Array(count);
    for (let mask = 0; mask < total; mask += 1) {
      for (let i = 0; i < count; i += 1) scores[i] = base[i];
      for (let k = 0; k < gameIdx.length; k += 1) {
        scores[(mask >> k) & 1 ? gameIdx[k][0] : gameIdx[k][1]] += 1;
      }
      for (let t = 0; t < count; t += 1) {
        record(t, evaluateTeam(t, scores, divisionMembers, teamDivision, wildcardSlots));
      }
    }
    return { everIn, alwaysIn, alwaysDiv, alwaysBye, exact: true };
  }

  // Bounds: each team's remaining games all won or all lost, independent of opponents.
  const best = base.map((s, i) => s + remainingByTeam[i]);
  for (let t = 0; t < count; t += 1) {
    const optimistic = base.map((s, i) => (i === t ? best[i] : s));
    const pessimistic = best.map((s, i) => (i === t ? base[i] : s));
    const hi = evaluateTeam(t, optimistic, divisionMembers, teamDivision, wildcardSlots);
    const lo = evaluateTeam(t, pessimistic, divisionMembers, teamDivision, wildcardSlots);
    record(t, {
      possibleIn: hi.possibleIn,
      guaranteedIn: lo.guaranteedIn,
      guaranteedDiv: lo.guaranteedDiv,
      guaranteedBye: lo.guaranteedBye,
    });
  }
  return { everIn, alwaysIn, alwaysDiv, alwaysBye, exact: false };
}

export function buildPlayoffPicture({ teams, matchupsByWeek, playoffWeekStart }) {
  const startWeek = Number(playoffWeekStart);
  if (!Array.isArray(teams) || teams.length < PLAYOFF_SPOTS || !Number.isFinite(startWeek) || startWeek <= 1) {
    return null;
  }

  const lastRegularWeek = startWeek - 1;
  const gamesPlayed = Math.max(...teams.map((t) => (t.wins || 0) + (t.losses || 0) + (t.ties || 0)));
  const playedWeeks = Array.from({ length: Math.min(gamesPlayed, lastRegularWeek) }, (_, i) => i + 1);
  const remainingWeeks = [];
  for (let w = gamesPlayed + 1; w <= lastRegularWeek; w += 1) remainingWeeks.push(w);

  const h2h = buildHeadToHead(playedWeeks, matchupsByWeek);
  const { ranked, winnerIds, seedOrder } = buildSeeds(teams, h2h);

  const games = [];
  const remainingByTeam = teams.map(() => remainingWeeks.length);
  const idToIndex = new Map(teams.map((team, index) => [team.rosterId, index]));
  let scheduleKnown = true;
  remainingWeeks.forEach((week) => {
    const pairs = groupPairs(matchupsByWeek?.[week]);
    if (pairs.length === 0) {
      scheduleKnown = false;
      return;
    }
    const playing = new Set();
    pairs.forEach(([left, right]) => {
      const a = Number(left.roster_id);
      const b = Number(right.roster_id);
      games.push([a, b]);
      playing.add(a);
      playing.add(b);
    });
    teams.forEach((team, index) => {
      if (!playing.has(team.rosterId)) remainingByTeam[index] -= 1;
    });
  });

  const seasonOver = remainingWeeks.length === 0;
  const analysis = seasonOver
    ? null
    : analyzeClinching({ teams, games: scheduleKnown ? games : [], remainingByTeam });

  const seedByRosterId = new Map(seedOrder.map((team, index) => [team.rosterId, index + 1]));
  const decorate = (team) => {
    const index = idToIndex.get(team.rosterId);
    const seed = seedByRosterId.get(team.rosterId) || null;
    const isDivisionWinner = winnerIds.has(team.rosterId);
    if (seasonOver) {
      return {
        ...team,
        seed,
        isDivisionWinner,
        clinchedPlayoff: Boolean(seed),
        clinchedDivision: isDivisionWinner,
        clinchedBye: Boolean(seed && seed <= BYE_SPOTS),
        eliminated: !seed,
        maxWins: teamScore(team),
      };
    }
    const clinchedPlayoff = analysis.alwaysIn[index];
    return {
      ...team,
      seed,
      isDivisionWinner,
      clinchedPlayoff,
      clinchedDivision: analysis.alwaysDiv[index],
      clinchedBye: analysis.alwaysBye[index],
      eliminated: !analysis.everIn[index] && !clinchedPlayoff,
      maxWins: teamScore(team) + remainingByTeam[index],
    };
  };

  const seeds = seedOrder.map(decorate);
  const others = ranked.filter((team) => !seedByRosterId.has(team.rosterId)).map(decorate);
  const hunt = others.filter((team) => !team.eliminated);
  const eliminatedOthers = others.filter((team) => team.eliminated);

  return {
    seeds,
    hunt,
    eliminated: eliminatedOthers,
    gamesPlayed,
    weeksRemaining: remainingWeeks.length,
    exact: analysis ? analysis.exact : true,
    seasonOver,
  };
}

const BADGE_TYPES = [
  { type: 'bye', label: 'Clinch Bye', phrase: 'clinches a first-round bye', flag: 'alwaysBye' },
  { type: 'division', label: 'Clinch Division', phrase: 'clinches the division', flag: 'alwaysDiv' },
  { type: 'clinch', label: 'Clinch', phrase: 'clinches a playoff berth', flag: 'alwaysIn' },
  { type: 'avoid', label: 'Avoid Elimination', phrase: 'avoids elimination', flag: 'everIn' },
];
const MAX_EXACT_FUTURE_GAMES = 12;

// For the upcoming week: which teams need to win to clinch or to avoid elimination.
export function buildMatchupImplications({ teams, matchupsByWeek, playoffWeekStart }) {
  const startWeek = Number(playoffWeekStart);
  if (!Array.isArray(teams) || teams.length < PLAYOFF_SPOTS || !Number.isFinite(startWeek) || startWeek <= 1) {
    return null;
  }

  const lastRegularWeek = startWeek - 1;
  const gamesPlayed = Math.max(...teams.map((t) => (t.wins || 0) + (t.losses || 0) + (t.ties || 0)));
  const week = gamesPlayed + 1;
  if (week < 8 || week > lastRegularWeek) return null;

  const idToIndex = new Map(teams.map((team, index) => [team.rosterId, index]));
  const weekGames = groupPairs(matchupsByWeek?.[week])
    .map(([left, right]) => [idToIndex.get(Number(left.roster_id)), idToIndex.get(Number(right.roster_id))])
    .filter(([a, b]) => a != null && b != null);
  const gameCount = weekGames.length;
  if (gameCount === 0 || gameCount > 8) return null;

  const remainingByTeam = teams.map(() => lastRegularWeek - week);
  const futureGames = [];
  let futureKnown = true;
  for (let w = week + 1; w <= lastRegularWeek; w += 1) {
    const pairs = groupPairs(matchupsByWeek?.[w]);
    if (pairs.length === 0) {
      futureKnown = false;
      continue;
    }
    const playing = new Set();
    pairs.forEach(([left, right]) => {
      const a = Number(left.roster_id);
      const b = Number(right.roster_id);
      futureGames.push([a, b]);
      playing.add(a);
      playing.add(b);
    });
    teams.forEach((team, index) => {
      if (!playing.has(team.rosterId)) remainingByTeam[index] -= 1;
    });
  }

  const base = teams.map(teamScore);
  const total = 2 ** gameCount;
  const outcomes = new Array(total);
  for (let mask = 0; mask < total; mask += 1) {
    const baseScores = base.slice();
    weekGames.forEach(([a, b], g) => {
      baseScores[(mask >> g) & 1 ? a : b] += 1;
    });
    outcomes[mask] = analyzeClinching({
      teams,
      games: futureKnown ? futureGames : [],
      remainingByTeam,
      baseScores,
      maxExactGames: MAX_EXACT_FUTURE_GAMES,
    });
  }

  const name = (index) => teams[index].teamName;
  const byRosterId = new Map();

  weekGames.forEach(([ia, ib], g) => {
    [ia, ib].forEach((t, side) => {
      const winBit = side === 0 ? 1 : 0;
      const otherMasks = [];
      for (let m = 0; m < total; m += 1) if (!((m >> g) & 1)) otherMasks.push(m);

      for (const spec of BADGE_TYPES) {
        let matters = false;
        const winning = [];
        otherMasks.forEach((m) => {
          const winOk = outcomes[m | (winBit << g)][spec.flag][t];
          const lossOk = outcomes[m | ((1 - winBit) << g)][spec.flag][t];
          if (winOk && !lossOk) matters = true;
          if (winOk) winning.push(m);
        });
        if (!matters) continue;

        const conditional = winning.length < otherMasks.length;
        let tooltip = `A win ${spec.phrase}.`;
        if (conditional) {
          const requirements = [];
          weekGames.forEach(([a, b], j) => {
            if (j === g) return;
            if (winning.every((m) => (m >> j) & 1)) requirements.push(`${name(a)} beats ${name(b)}`);
            else if (winning.every((m) => !((m >> j) & 1))) requirements.push(`${name(b)} beats ${name(a)}`);
          });
          const isConjunction = winning.length === 2 ** (gameCount - 1 - requirements.length);
          tooltip =
            requirements.length > 0 && isConjunction
              ? `A win ${spec.phrase} only if ${requirements.join(' and ')}.`
              : `A win ${spec.phrase} based on the outcomes of multiple other matchups: ${weekGames
                .filter((game, j) => j !== g)
                .map(([a, b]) => `${name(a)} vs ${name(b)}`)
                .join(", ")}.`;
        }

        byRosterId.set(teams[t].rosterId, { type: spec.type, label: spec.label, conditional, tooltip });
        break;
      }
    });
  });

  return { week, byRosterId };
}



