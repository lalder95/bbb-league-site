import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { getNormalizedContractsData } from '@/lib/normalized-contracts';
import { getContractManagementSettings, getDeadCapAccelerations, upsertDeadCapAcceleration, deleteDeadCapAcceleration, getAllTeamFines } from '@/lib/db-helpers';
import { getAccelerationFee, getDeadCapAccelerationLimit, roundAccelerationValue, roundCapValue } from '@/lib/salary-cap-calculator';
import { estimateDraftPositions, getTeamName as getDraftTeamName } from '@/utils/draftUtils';
import { teamFinesListToMap } from '@/lib/team-fines';
import { calculateDraftOrderForLeague, resolveTargetDraftSeason } from '@/utils/draftOrderCalculator';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ACTIVE_LIKE = new Set(['Active', 'Future']);

function normalizeTeam(value) {
  return String(value || '').trim();
}

function normalizedMatch(left, right) {
  return normalizeTeam(left).toLocaleLowerCase() === normalizeTeam(right).toLocaleLowerCase();
}

function serializeRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    _id: row?._id?.toString?.() || row?._id || null,
    createdAt: row?.createdAt instanceof Date ? row.createdAt.toISOString() : row?.createdAt || null,
    updatedAt: row?.updatedAt instanceof Date ? row.updatedAt.toISOString() : row?.updatedAt || null,
  }));
}

// Same base year as src/app/salary-cap/page.js: contract-year override, else the Sleeper league season.
async function resolveSeasons(leagueId, contractYearOverride) {
  const leagueInfo = leagueId ? await fetchJsonSafe(`https://api.sleeper.app/v1/league/${leagueId}`) : null;
  const leagueSeason = Number.parseInt(leagueInfo?.season, 10) || new Date().getFullYear();
  const baseYear = Number.parseInt(contractYearOverride, 10) || leagueSeason;
  return { leagueSeason, baseYear };
}

// Elections are open April 1 through August 31, judged in Eastern time so server and manager agree.
function getLockStatus() {
  const month = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'numeric' }).format(new Date()));
  const open = month >= 4 && month <= 8;
  return open ? { locked: false, reason: '' } : { locked: true, reason: 'Elections are only open April through August.' };
}

function getDeadCapByTeam(rows) {
  const teams = new Map();
  const fields = [
    ['Relative Year 1 Dead', 'curYear'],
    ['Relative Year 2 Dead', 'year2'],
    ['Relative Year 3 Dead', 'year3'],
    ['Relative Year 4 Dead', 'year4'],
  ];

  for (const row of Array.isArray(rows) ? rows : []) {
    const team = normalizeTeam(row?.TeamDisplayName);
    const status = normalizeTeam(row?.Status);
    if (!team || ACTIVE_LIKE.has(status)) continue;

    if (!teams.has(team)) teams.set(team, { curYear: 0, year2: 0, year3: 0, year4: 0 });
    const totals = teams.get(team);
    fields.forEach(([field, key]) => {
      const value = Number.parseFloat(String(row?.[field] ?? 0).replace(/[$,]/g, ''));
      totals[key] += Number.isFinite(value) ? value : 0;
    });
  }

  for (const totals of teams.values()) {
    totals.curYear = roundAccelerationValue(totals.curYear);
    totals.year2 = roundAccelerationValue(totals.year2);
    totals.year3 = roundAccelerationValue(totals.year3);
    totals.year4 = roundAccelerationValue(totals.year4);
  }
  return teams;
}

async function fetchJsonSafe(url) {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function toCapNumber(value) {
  const parsed = Number.parseFloat(String(value ?? '').replace(/[$,]/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function sumActiveAccelerations(rows, team, predicate) {
  if (!team) return 0;
  return roundAccelerationValue((Array.isArray(rows) ? rows : [])
    .filter((row) => normalizedMatch(row?.team, team) && String(row?.status || 'active').toLowerCase() === 'active' && predicate(row))
    .reduce((sum, row) => sum + (Number(row.acceleratedAmount) || 0), 0));
}

// Mirrors src/app/salary-cap/page.js cap math for the current (base) year.
async function calculateCurrentRemainingCap({ team, leagueSeason, baseYear, rows, contractData, finesList, priorCredit = 0 }) {
  let activeSalary = 0;
  let deadCap = 0;

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!normalizedMatch(row?.TeamDisplayName, team)) continue;
    activeSalary += toCapNumber(row?.['Relative Year 1 Salary']);
    deadCap += toCapNumber(row?.['Relative Year 1 Dead']);
  }

  const leagueId = contractData?.leagueId;
  const finesMap = teamFinesListToMap(finesList, baseYear);
  const finesKey = Object.keys(finesMap).find((name) => normalizedMatch(name, team));
  const teamFines = Number(finesMap?.[finesKey]?.curYear) || 0;

  let rookieObligations = 0;
  try {
    const users = Array.isArray(contractData?.users) ? contractData.users : [];
    const rosters = Array.isArray(contractData?.rosters) ? contractData.rosters : [];

    if (leagueId && users.length && rosters.length) {
      const [tradedPicks, drafts] = await Promise.all([
        fetchJsonSafe(`https://api.sleeper.app/v1/league/${leagueId}/traded_picks`),
        fetchJsonSafe(`https://api.sleeper.app/v1/league/${leagueId}/drafts`),
      ]);

      const targetDraftSeason = await resolveTargetDraftSeason({ leagueId, leagueYear: leagueSeason, drafts }).catch(() => leagueSeason + 1);
      const activeDraft = (Array.isArray(drafts) ? drafts : []).find((draft) => String(draft?.status || '').toLowerCase() !== 'complete');
      const rounds = Math.max(Number(activeDraft?.settings?.rounds || 7), 7);

      const pickSeasons = new Set([targetDraftSeason]);
      for (const pick of Array.isArray(tradedPicks) ? tradedPicks : []) {
        const season = Number(pick?.season);
        if (Number.isFinite(season)) pickSeasons.add(season);
      }

      const draftOrderResult = await calculateDraftOrderForLeague({ leagueId, users, rosters }).catch(() => null);
      const draftOrder = (draftOrderResult?.draft_order || [])
        .map((entry) => ({
          slot: Number(entry.slot),
          rosterId: Number(entry.roster_id ?? entry.original_roster_id),
          originalRosterId: Number(entry.original_roster_id ?? entry.roster_id),
        }))
        .sort((left, right) => left.slot - right.slot);
      const getTeamName = (rosterId) => getDraftTeamName(rosterId, rosters, users);

      for (const pickSeason of pickSeasons) {
        const teamPicks = estimateDraftPositions(
          rosters,
          Array.isArray(tradedPicks) ? tradedPicks : [],
          { settings: { rounds }, season: pickSeason },
          draftOrder,
          getTeamName,
          pickSeason,
        );

        const teamName = Object.keys(teamPicks).find((name) => normalizedMatch(name, team));
        rookieObligations += (teamPicks?.[teamName]?.currentPicks || []).reduce((sum, pick) => {
          const salary = toCapNumber(pick?.salary);
          if (!salary) return sum;

          const offset = baseYear - pickSeason;
          if (offset < 0 || offset > 2) return sum;

          const multiplier = offset === 0 ? 1 : offset === 1 ? 1.1 : 1.21;
          return sum + (Math.round(salary * multiplier * 10) / 10);
        }, 0);
      }
    }
  } catch {}

  // Salary Cap page rounds the base remaining first, then subtracts rookie obligations and rounds again.
  // Credits from earlier-year elections land in this year; this year's own debit is applied live by the page.
  const remaining = roundCapValue(roundCapValue(300 - activeSalary - deadCap - teamFines + priorCredit) - rookieObligations);
  return { remaining, activeSalary: roundAccelerationValue(activeSalary), deadCap: roundAccelerationValue(deadCap), fines: roundAccelerationValue(teamFines), rookieObligations: roundAccelerationValue(rookieObligations) };
}

export async function GET(request) {
  const session = await getServerSession(authOptions);
  const isAdmin = session?.user?.role === 'admin';
  const teamParam = normalizeTeam(new URL(request.url).searchParams.get('team'));
  let team = teamParam || normalizeTeam(session?.user?.teamName || session?.user?.team || session?.user?.team_name || session?.user?.teamSlug || session?.user?.team_slug || session?.user?.name);

  try {
    const [contractData, settingsResult, finesList] = await Promise.all([
      getNormalizedContractsData(),
      getContractManagementSettings(),
      getAllTeamFines(),
    ]);
    const rows = contractData?.rows || [];
    const teams = getDeadCapByTeam(rows);
    if (!team || (!isAdmin && !Array.from(teams.keys()).some((name) => normalizedMatch(name, team)))) {
      for (const row of rows) {
        const name = normalizeTeam(row?.TeamDisplayName);
        if (name && normalizedMatch(name, team)) team = name;
      }
    }

    const allTeamNames = Array.from(new Set(rows.map((row) => normalizeTeam(row?.TeamDisplayName)).filter(Boolean))).sort((a, b) => a.localeCompare(b));

    const { leagueSeason, baseYear: electionSeason } = await resolveSeasons(contractData?.leagueId, settingsResult?.settings?.contractYearOverride);
    const electionLock = getLockStatus();
    // Cap pages show every team's pool, so records are not scoped to the requester.
    const recordsResult = await getDeadCapAccelerations({});
    if (!recordsResult.success) return NextResponse.json({ error: recordsResult.error }, { status: 500 });

    const priorCredit = sumActiveAccelerations(recordsResult.rows, team, (row) => Number(row.creditSeason) === electionSeason && Number(row.electionSeason) < electionSeason);
    const currentRemainingCap = team
      ? await calculateCurrentRemainingCap({ team, leagueSeason, baseYear: electionSeason, rows, contractData, finesList: Array.isArray(finesList) ? finesList : [], priorCredit })
      : { remaining: 300, activeSalary: 0, deadCap: 0, fines: 0, rookieObligations: 0 };

    const targetData = {};
    const teamDeadCap = team
      ? (Array.from(teams.entries()).find(([name]) => normalizedMatch(name, team))?.[1] || { curYear: 0, year2: 0, year3: 0, year4: 0 })
      : { curYear: 0, year2: 0, year3: 0, year4: 0 };
    const targetOffsets = [
      { offset: 1, key: 'year2', season: electionSeason + 1, percent: 0.5 },
      { offset: 2, key: 'year3', season: electionSeason + 2, percent: 0.75 },
      { offset: 3, key: 'year4', season: electionSeason + 3, percent: 1 },
    ];

    targetOffsets.forEach(({ offset, key, season, percent }) => {
      const deadCap = teamDeadCap[key] || 0;
      const limitAmount = getDeadCapAccelerationLimit(offset, deadCap);
      const priorAmount = sumActiveAccelerations(recordsResult.rows, team, (row) => Number(row.targetSeason) === season && Number(row.electionSeason) < electionSeason);
      const currentAmount = sumActiveAccelerations(recordsResult.rows, team, (row) => Number(row.targetSeason) === season && Number(row.electionSeason) === electionSeason);
      targetData[season] = {
        offset,
        season,
        deadCap,
        percent,
        limitAmount,
        priorAmount,
        currentAmount,
        // Cumulative ceiling: an earlier election above today's limit stays honored.
        eligibleAmount: Math.max(limitAmount, priorAmount),
      };
    });

    const currentCapData = currentRemainingCap;
    const currentCap = currentRemainingCap.remaining;

    return NextResponse.json({
      team,
      allTeamNames,
      electionSeason,
      electionLock,
      contractYearOverride: settingsResult?.settings?.contractYearOverride ?? null,
      teamDeadCap,
      priorCredit,
      targets: targetData,
      accelerations: serializeRows(recordsResult.rows),
      currentCap,
      currentCapData,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message || 'Failed to load dead cap acceleration data' }, { status: 500 });
  }
}

export async function PUT(request) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const isAdmin = session?.user?.role === 'admin';
  const body = await request.json();
  const team = normalizeTeam(body?.team);
  const targetSeason = Number(body?.targetSeason);
  const acceleratedAmount = roundAccelerationValue(body?.totalAmount);

  if (!team) return NextResponse.json({ error: 'team is required' }, { status: 400 });
  if (!isAdmin && !normalizedMatch(team, session?.user?.teamName || session?.user?.team || session?.user?.team_name || session?.user?.teamSlug || session?.user?.team_slug || session?.user?.name)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const lock = getLockStatus();
    const overrideWindow = isAdmin && body?.overrideWindow === true;
    if (lock.locked && !overrideWindow) return NextResponse.json({ error: lock.reason }, { status: 409 });

    const [contractData, settingsResult] = await Promise.all([getNormalizedContractsData(), getContractManagementSettings()]);
    const { baseYear: electionSeason } = await resolveSeasons(contractData?.leagueId, settingsResult?.settings?.contractYearOverride);
    const teams = getDeadCapByTeam(contractData?.rows || []);
    const teamDeadCapEntry = Array.from(teams.entries()).find(([name]) => normalizedMatch(name, team));
    if (!teamDeadCapEntry) return NextResponse.json({ error: 'Team dead cap was not found' }, { status: 404 });

    const targetOffset = targetSeason - electionSeason;
    if (![1, 2, 3].includes(targetOffset)) {
      return NextResponse.json({ error: 'Target season must be 1–3 years from the election season' }, { status: 400 });
    }

    const deadCapKey = { 1: 'year2', 2: 'year3', 3: 'year4' }[targetOffset];
    const deadCapAmount = teamDeadCapEntry[1][deadCapKey] || 0;
    const limitAmount = getDeadCapAccelerationLimit(targetOffset, deadCapAmount);

    const recordsResult = await getDeadCapAccelerations({ team });
    if (!recordsResult.success) return NextResponse.json({ error: recordsResult.error }, { status: 500 });
    const priorAmount = sumActiveAccelerations(recordsResult.rows, team, (row) => Number(row.targetSeason) === targetSeason && Number(row.electionSeason) < electionSeason);
    const maxTotal = Math.max(limitAmount, priorAmount);

    // totalAmount is cumulative for the target year, including elections from earlier years.
    if (!Number.isFinite(acceleratedAmount) || acceleratedAmount < 0) {
      return NextResponse.json({ error: 'totalAmount must be zero or greater' }, { status: 400 });
    }
    if (acceleratedAmount < priorAmount) {
      return NextResponse.json({ error: `Earlier elections of $${priorAmount.toFixed(1)} for ${targetSeason} cannot be reduced` }, { status: 400 });
    }
    if (acceleratedAmount > maxTotal) {
      return NextResponse.json({ error: `Total acceleration cannot exceed $${maxTotal.toFixed(1)} for this target year` }, { status: 400 });
    }

    const incrementAmount = roundAccelerationValue(acceleratedAmount - priorAmount);

    if (incrementAmount === 0) {
      const deleted = await deleteDeadCapAcceleration({
        team,
        electionSeason,
        targetSeason,
        updatedBy: session?.user?.username || session?.user?.name,
      });
      if (!deleted.success) return NextResponse.json({ error: deleted.error }, { status: 500 });
      return NextResponse.json({ success: true, deleted: true, electionSeason, targetSeason });
    }

    const penaltyAmount = getAccelerationFee(incrementAmount);
    const result = await upsertDeadCapAcceleration({
      team,
      electionSeason,
      targetSeason,
      targetOffset,
      eligibleAmount: maxTotal,
      acceleratedAmount: incrementAmount,
      penaltyAmount,
      debitSeason: electionSeason,
      creditSeason: targetSeason,
      status: 'active',
      updatedBy: session?.user?.username || session?.user?.name,
    });

    if (!result.success) return NextResponse.json({ error: result.error }, { status: 500 });
    return NextResponse.json({ success: true, acceleration: serializeRows([result.row])[0], electionSeason, targetSeason });
  } catch (error) {
    return NextResponse.json({ error: error.message || 'Failed to save dead cap acceleration' }, { status: 500 });
  }
}
