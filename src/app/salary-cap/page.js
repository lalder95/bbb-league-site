'use client';
import React, { useState, useEffect, useMemo } from 'react';
import Papa from 'papaparse';
import { estimateDraftPositions, getTeamName } from '@/utils/draftUtils';
import { downloadCSV, formatNullableForCSV } from '../../utils/csvUtils';
import TeamTimelineModal from './components/TeamTimelineModal';
import { teamFinesListToMap } from '@/lib/team-fines';
import { mapDeadCapAccelerationsToModifiers, roundCapValue } from '@/lib/salary-cap-calculator';

const USER_ID = '456973480269705216'; // Your Sleeper user ID
const YEAR_KEYS = ['curYear', 'year2', 'year3', 'year4'];
const POSITION_ORDER = ['QB', 'RB', 'WR', 'TE', 'Other'];
const POSITION_COLOR_MAP = {
  QB: '#ef4444',
  RB: '#3b82f6',
  WR: '#22c55e',
  TE: '#a855f7',
  Other: '#f97316',
  'Draft Pick': '#fbbf24',
};

function toNumber(value) {
  const parsed = Number.parseFloat(String(value ?? '').replace(/[$,]/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizePosition(position) {
  const normalized = String(position || '').trim().toUpperCase();
  if (normalized === 'QBS') return 'QB';
  if (normalized === 'RBS') return 'RB';
  if (normalized === 'WRS') return 'WR';
  if (normalized === 'TES') return 'TE';
  return normalized;
}

function getPositionGroup(position) {
  const normalized = normalizePosition(position);
  return POSITION_ORDER.includes(normalized) ? normalized : 'Other';
}

function getYearAmount(contract, yearKey) {
  if (!contract) return 0;
  const isDeadCap = !['Active', 'Future'].includes(contract.status);
  const salaryFieldMap = {
    curYear: isDeadCap ? 'deadCurYear' : 'curYear',
    year2: isDeadCap ? 'deadYear2' : 'year2',
    year3: isDeadCap ? 'deadYear3' : 'year3',
    year4: isDeadCap ? 'deadYear4' : 'year4',
  };

  return toNumber(contract[salaryFieldMap[yearKey]]);
}

function getDraftPickYearAmount(pick, capYear) {
  const salary = toNumber(pick?.salary);
  const pickSeason = Number(pick?.season);
  const resolvedCapYear = Number(capYear);

  if (!Number.isFinite(salary) || !Number.isFinite(pickSeason) || !Number.isFinite(resolvedCapYear)) return 0;
  if (resolvedCapYear < pickSeason || resolvedCapYear > pickSeason + 2) return 0;

  const yearOffset = resolvedCapYear - pickSeason;
  const multiplier = yearOffset === 0 ? 1 : yearOffset === 1 ? 1.1 : 1.21;

  return Math.round(salary * multiplier * 10) / 10;
}

function formatPickLabel(pick) {
  const season = Number(pick?.season);
  const pickNumber = pick?.pickNumber || '--';

  if (!Number.isFinite(season)) return String(pickNumber);
  return `${season} ${pickNumber}`;
}

function getCapYearForYearKey(yearKey, contractYearOverride, leagueSeason) {
  const baseYear = contractYearOverride || leagueSeason || new Date().getFullYear();
  const yearOffsetMap = {
    curYear: 0,
    year2: 1,
    year3: 2,
    year4: 3,
  };

  return baseYear + (yearOffsetMap[yearKey] || 0);
}

function getDraftPickYearAmountForYearKey(pick, yearKey, contractYearOverride, leagueSeason) {
  return getDraftPickYearAmount(pick, getCapYearForYearKey(yearKey, contractYearOverride, leagueSeason));
}

function buildTeamTimelineData({ teamName, contracts, rookiePicks, yearLabels, contractYearOverride, leagueSeason, accelerationModifiers }) {
  const byGroup = POSITION_ORDER.reduce((acc, position) => {
    acc[position] = [];
    return acc;
  }, {});

  const teamContracts = (contracts || [])
    .filter((contract) => contract.team === teamName)
    .filter((contract) => ['Active', 'Future'].includes(contract.status))
    .map((contract) => {
      const positionGroup = getPositionGroup(contract.position);
      const yearAmounts = YEAR_KEYS.reduce((acc, yearKey) => {
        acc[yearKey] = getYearAmount(contract, yearKey);
        return acc;
      }, {});
      const totalCommitment = YEAR_KEYS.reduce((sum, yearKey) => sum + yearAmounts[yearKey], 0);

      return {
        playerName: contract.playerName,
        position: normalizePosition(contract.position) || 'Other',
        positionGroup,
        status: contract.status,
        yearAmounts,
        totalCommitment,
      };
    })
    .filter((entry) => entry.totalCommitment > 0)
    .reduce((acc, entry) => {
      const dedupeKey = entry.playerName;
      const existing = acc.byPlayer.get(dedupeKey);

      if (existing) {
        YEAR_KEYS.forEach((yearKey) => {
          existing.yearAmounts[yearKey] += entry.yearAmounts[yearKey];
        });
        existing.totalCommitment += entry.totalCommitment;
        if (!existing.positionGroup || existing.positionGroup === 'Other') {
          existing.positionGroup = entry.positionGroup;
        }
      } else {
        acc.byPlayer.set(dedupeKey, {
          playerName: entry.playerName,
          position: entry.position,
          positionGroup: entry.positionGroup,
          status: entry.status,
          yearAmounts: { ...entry.yearAmounts },
          totalCommitment: entry.totalCommitment,
        });
      }

      return acc;
    }, { byPlayer: new Map() });

  const dedupedContracts = Array.from(teamContracts.byPlayer.values())
    .sort((left, right) => right.totalCommitment - left.totalCommitment || left.playerName.localeCompare(right.playerName));

  dedupedContracts.forEach((entry) => {
    byGroup[entry.positionGroup].push(entry);
  });

  const positionGroups = POSITION_ORDER.map((position) => ({
    key: position,
    label: position,
    color: POSITION_COLOR_MAP[position],
    rows: byGroup[position],
  }));

  const draftPickRows = (rookiePicks || [])
    .map((pick) => {
      const yearAmounts = YEAR_KEYS.reduce((acc, yearKey) => {
        acc[yearKey] = getDraftPickYearAmountForYearKey(pick, yearKey, contractYearOverride, leagueSeason);
        return acc;
      }, {});
      const totalCommitment = YEAR_KEYS.reduce((sum, yearKey) => sum + yearAmounts[yearKey], 0);

      return {
        season: pick.season,
        pickNumber: pick.pickNumber,
        displayLabel: formatPickLabel(pick),
        originalOwner: pick.originalOwner,
        round: pick.round,
        isOwnPick: pick.originalOwner === teamName,
        yearAmounts,
        totalCommitment,
      };
    })
    .filter((pick) => pick.totalCommitment > 0)
    .sort((left, right) => (
      Number(left.season) - Number(right.season)
    ) || (
      Number(left.round) - Number(right.round)
    ) || String(left.pickNumber || '').localeCompare(String(right.pickNumber || '')));

  // Acceleration is its own pool against the cap, never folded into contract or dead cap rows.
  const sumAcceleration = (field) => YEAR_KEYS.reduce((acc, yearKey) => {
    acc[yearKey] = Number(accelerationModifiers?.[yearKey]?.[field]) || 0;
    return acc;
  }, {});
  const accelerationRows = [
    { playerName: 'Early payoff debit (principal + 10% fee)', position: 'DCA', status: 'debit', yearAmounts: sumAcceleration('deadCapAccelerationDebit') },
    { playerName: 'Dead cap credit (principal paid early)', position: 'DCA', status: 'credit', yearAmounts: sumAcceleration('deadCapAccelerationCredit') },
  ].filter((row) => YEAR_KEYS.some((yearKey) => row.yearAmounts[yearKey] > 0));

  return {
    teamName,
    yearLabels,
    positionGroups,
    draftPickRows,
    accelerationRows,
  };
}

export default function SalaryCap() {
  const [teams, setTeams] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sortConfig, setSortConfig] = useState({ key: 'team', direction: 'asc' });
  const [isMobile, setIsMobile] = useState(false);
  const [leagueId, setLeagueId] = useState(null);
  const [leagueSeason, setLeagueSeason] = useState(null);
  const [contractYearOverride, setContractYearOverride] = useState(null);
  const [teamAvatars, setTeamAvatars] = useState({});
  const [users, setUsers] = useState([]);
  const [rosters, setRosters] = useState([]);
  const [tradedPicks, setTradedPicks] = useState([]);
  const [draftOrder, setDraftOrder] = useState([]);
  const [draftInfo, setDraftInfo] = useState(null);
  const [draftYearToShow, setDraftYearToShow] = useState(null);
  const [contracts, setContracts] = useState([]);
  const [modalInfo, setModalInfo] = useState(null);
  const [timelineModalInfo, setTimelineModalInfo] = useState(null);
  const [includeRookieObligations, setIncludeRookieObligations] = useState(false);
  const [showContractCounts, setShowContractCounts] = useState(false);
  const [accelerationRecords, setAccelerationRecords] = useState([]);
  const [accelerationBaseSeason, setAccelerationBaseSeason] = useState(null);

  useEffect(() => {
    function handleResize() {
      setIsMobile(window.innerWidth < 768);
    }
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    let isMounted = true;

    async function fetchContractSettings() {
      try {
        const response = await fetch('/api/contract-management/settings', { cache: 'no-store' });
        if (!response.ok) throw new Error('Failed to fetch contract settings');

        const data = await response.json();
        const overrideYear = Number.parseInt(data?.settings?.contractYearOverride, 10);

        if (isMounted) {
          setContractYearOverride(Number.isFinite(overrideYear) ? overrideYear : null);
        }
      } catch {
        if (isMounted) {
          setContractYearOverride(null);
        }
      }
    }

    fetchContractSettings();

    return () => {
      isMounted = false;
    };
  }, []);

  // Auto-detect league ID (copied from home page)
  useEffect(() => {
    async function findBBBLeague() {
      try {
        const seasonResponse = await fetch('https://api.sleeper.app/v1/state/nfl');
        if (!seasonResponse.ok) throw new Error('Failed to fetch NFL state');
        const seasonState = await seasonResponse.json();
        const currentSeason = seasonState.season;

        const userLeaguesResponse = await fetch(`https://api.sleeper.app/v1/user/${USER_ID}/leagues/nfl/${currentSeason}`);
        if (!userLeaguesResponse.ok) throw new Error('Failed to fetch user leagues');
        const userLeagues = await userLeaguesResponse.json();

        let bbbLeagues = userLeagues.filter(league =>
          league.name && (
            league.name.includes('Budget Blitz Bowl') ||
            league.name.includes('budget blitz bowl') ||
            league.name.includes('BBB') ||
            (league.name.toLowerCase().includes('budget') && league.name.toLowerCase().includes('blitz'))
          )
        );

        if (bbbLeagues.length === 0) {
          const prevSeason = (parseInt(currentSeason, 10) - 1).toString();
          const prevSeasonResponse = await fetch(`https://api.sleeper.app/v1/user/${USER_ID}/leagues/nfl/${prevSeason}`);

          if (prevSeasonResponse.ok) {
            const prevSeasonLeagues = await prevSeasonResponse.json();
            const prevBBBLeagues = prevSeasonLeagues.filter(league =>
              league.name && (
                league.name.includes('Budget Blitz Bowl') ||
                league.name.includes('budget blitz bowl') ||
                league.name.includes('BBB') ||
                (league.name.toLowerCase().includes('budget') && league.name.toLowerCase().includes('blitz'))
              )
            );

            if (prevBBBLeagues.length > 0) {
              bbbLeagues = prevBBBLeagues;
            } else if (userLeagues.length > 0) {
              bbbLeagues = [userLeagues[0]];
            } else if (prevSeasonLeagues.length > 0) {
              bbbLeagues = [prevSeasonLeagues[0]];
            } else {
              throw new Error('No leagues found for your user ID');
            }
          } else if (userLeagues.length > 0) {
            bbbLeagues = [userLeagues[0]];
          } else {
            throw new Error('No leagues found for your user ID');
          }
        }

        const mostRecentLeague = bbbLeagues.sort((a, b) => b.season - a.season)[0];
        setLeagueId(mostRecentLeague.league_id);
        setLeagueSeason(parseInt(mostRecentLeague.season, 10) || parseInt(currentSeason, 10));
      } catch (err) {
        setLeagueId(null);
        setLeagueSeason(new Date().getFullYear());
      }
    }
    findBBBLeague();
  }, []);

  // Fetch draft data and team avatars using detected leagueId
  useEffect(() => {
    if (!leagueId) return;

    let cancelled = false;

    async function fetchLeagueData() {
      try {
        const [usersResponse, rostersResponse, tradedPicksResponse, draftsResponse] = await Promise.all([
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/users`),
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/rosters`),
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/traded_picks`),
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/drafts`),
        ]);

        if (!usersResponse.ok) throw new Error('Failed to fetch users');
        if (!rostersResponse.ok) throw new Error('Failed to fetch rosters');
        if (!tradedPicksResponse.ok) throw new Error('Failed to fetch traded picks');
        if (!draftsResponse.ok) throw new Error('Failed to fetch drafts');

        const usersData = await usersResponse.json();
        const rostersData = await rostersResponse.json();
        const tradedPicksData = await tradedPicksResponse.json();
        const draftsData = await draftsResponse.json();

        if (cancelled) return;

        setUsers(Array.isArray(usersData) ? usersData : []);
        setRosters(Array.isArray(rostersData) ? rostersData : []);
        setTradedPicks(Array.isArray(tradedPicksData) ? tradedPicksData : []);

        const avatarMap = {};
        (Array.isArray(usersData) ? usersData : []).forEach((user) => {
          avatarMap[user.display_name] = user.avatar;
        });
        setTeamAvatars(avatarMap);

        const getLeagueYear = async () => {
          const yrFromState = Number(leagueSeason);
          if (Number.isFinite(yrFromState) && yrFromState > 2000) return yrFromState;
          try {
            const seasonResponse = await fetch('https://api.sleeper.app/v1/state/nfl');
            if (seasonResponse.ok) {
              const seasonState = await seasonResponse.json();
              const yr = Number(seasonState?.season);
              if (Number.isFinite(yr) && yr > 2000) {
                setLeagueSeason(String(yr));
                return yr;
              }
            }
          } catch {
            // ignore
          }
          return new Date().getFullYear();
        };

        const pickActiveDraft = (drafts) => {
          if (!Array.isArray(drafts) || drafts.length === 0) return null;

          const nonComplete = drafts.filter((draft) => draft?.status && draft.status !== 'complete');
          if (nonComplete.length === 0) return null;

          const statusPriority = {
            drafting: 0,
            in_progress: 1,
            paused: 2,
            pre_draft: 3,
            upcoming: 4,
          };

          return nonComplete
            .slice()
            .sort((left, right) => {
              const leftPriority = statusPriority[String(left.status)] ?? 99;
              const rightPriority = statusPriority[String(right.status)] ?? 99;
              if (leftPriority !== rightPriority) return leftPriority - rightPriority;
              return Number(right.start_time || 0) - Number(left.start_time || 0);
            })[0];
        };

        const activeDraft = pickActiveDraft(draftsData);
        const leagueYear = await getLeagueYear();
        const hasNonCompleteDraft = Array.isArray(draftsData) && draftsData.some((draft) => draft?.status && draft.status !== 'complete');
        const draftYear = hasNonCompleteDraft ? leagueYear : leagueYear + 1;

        setDraftYearToShow(draftYear);
        setDraftInfo(activeDraft || { draft_year: draftYear });

        try {
          const orderRes = await fetch(`/api/debug/draft-order?leagueId=${leagueId}`, { cache: 'no-store' });
          if (orderRes.ok) {
            const orderJson = await orderRes.json();
            const orderEntries = Array.isArray(orderJson?.draft_order) ? orderJson.draft_order : [];
            const normalizedOrder = orderEntries
              .map((entry) => ({
                slot: Number(entry.slot),
                rosterId: Number(entry.roster_id ?? entry.current_roster_id ?? entry.original_roster_id),
                originalRosterId: Number(entry.original_roster_id ?? entry.roster_id ?? entry.current_roster_id),
              }))
              .filter((entry) => Number.isFinite(entry.slot) && Number.isFinite(entry.rosterId))
              .sort((left, right) => left.slot - right.slot);
            setDraftOrder(normalizedOrder);
          } else if (activeDraft?.draft_order) {
            const draftOrderArray = Object.entries(activeDraft.draft_order).map(([userId, slot]) => {
              const roster = rostersData.find((entry) => Number(entry.roster_id) === Number(userId));
              return {
                slot: Number(slot),
                rosterId: Number(roster?.roster_id ?? userId),
                originalRosterId: Number(roster?.roster_id ?? userId),
              };
            });
            setDraftOrder(draftOrderArray.sort((left, right) => left.slot - right.slot));
          } else {
            setDraftOrder([]);
          }
        } catch {
          if (activeDraft?.draft_order) {
            const draftOrderArray = Object.entries(activeDraft.draft_order).map(([userId, slot]) => {
              const roster = rostersData.find((entry) => Number(entry.roster_id) === Number(userId));
              return {
                slot: Number(slot),
                rosterId: Number(roster?.roster_id ?? userId),
                originalRosterId: Number(roster?.roster_id ?? userId),
              };
            });
            setDraftOrder(draftOrderArray.sort((left, right) => left.slot - right.slot));
          }
        }
      } catch (e) {
        if (!cancelled) {
          setUsers([]);
          setRosters([]);
          setTradedPicks([]);
          setDraftOrder([]);
          setDraftInfo(null);
          setDraftYearToShow(null);
          setTeamAvatars({});
        }
      }
    }
    fetchLeagueData();

    return () => {
      cancelled = true;
    };
  }, [leagueId, leagueSeason]);

  useEffect(() => {
    async function fetchData() {
      try {
        // Fetch contracts data
        const contractsResponse = await fetch('/api/contracts/normalized');
        const contractsText = await contractsResponse.text();

        // Fetch fines data from the app database-backed API
        const finesResponse = await fetch('/api/team-fines', { cache: 'no-store' });
        if (!finesResponse.ok) throw new Error('Failed to fetch team fines');
        const finesJson = await finesResponse.json();

        const accelerationResponse = await fetch('/api/dead-cap-acceleration', { cache: 'no-store' });
        const accelerationJson = accelerationResponse.ok ? await accelerationResponse.json() : { accelerations: [] };
        setAccelerationRecords(Array.isArray(accelerationJson?.accelerations) ? accelerationJson.accelerations : []);
        setAccelerationBaseSeason(Number(accelerationJson?.electionSeason) || null);

        const parsedCsv = Papa.parse(contractsText, {
          header: true,
          skipEmptyLines: true,
          transformHeader: (header) => String(header || '').trim(),
        });

        const parsedContracts = (Array.isArray(parsedCsv.data) ? parsedCsv.data : [])
          .map((row) => {
            const status = String(row?.Status || '').trim();
            return {
              playerName: String(row?.['Player Name'] || '').trim(),
              contractType: String(row?.['Contract Type'] || '').trim(),
              position: String(row?.Position || '').trim(),
              team: String(row?.TeamDisplayName || '').trim(),
              status,
              isActive: status === 'Active',
              curYear: toNumber(row?.['Relative Year 1 Salary']),
              year2: toNumber(row?.['Relative Year 2 Salary']),
              year3: toNumber(row?.['Relative Year 3 Salary']),
              year4: toNumber(row?.['Relative Year 4 Salary']),
              deadCurYear: toNumber(row?.['Relative Year 1 Dead']),
              deadYear2: toNumber(row?.['Relative Year 2 Dead']),
              deadYear3: toNumber(row?.['Relative Year 3 Dead']),
              deadYear4: toNumber(row?.['Relative Year 4 Dead']),
            };
          })
          .filter((contract) => contract.playerName && contract.team);
        setContracts(parsedContracts);

        // Log dead cap contracts
        parsedContracts.forEach(contract => {
          if (
            contract.deadCurYear > 0 ||
            contract.deadYear2 > 0 ||
            contract.deadYear3 > 0 ||
            contract.deadYear4 > 0
          ) {
            console.log('Dead cap contract:', contract);
          }
        });

        // Parse fines from the API payload
        const fines = teamFinesListToMap(
          finesJson?.teamFines,
          contractYearOverride || leagueSeason || new Date().getFullYear(),
        );

        // Calculate cap space for each team
        const teamCaps = {};
        
        // Initialize team data
        parsedContracts.forEach(contract => {
          if (!teamCaps[contract.team]) {
            teamCaps[contract.team] = {
              team: contract.team,
              curYear: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 },
              year2: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 },
              year3: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 },
              year4: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 }
            };
          }

          // Always sum both salary and dead cap for all contracts, regardless of status
          const capData = teamCaps[contract.team];
          capData.curYear.active += contract.curYear;
          capData.curYear.dead += contract.deadCurYear;
          capData.year2.active += contract.year2;
          capData.year2.dead += contract.deadYear2;
          capData.year3.active += contract.year3;
          capData.year3.dead += contract.deadYear3;
          capData.year4.active += contract.year4;
          capData.year4.dead += contract.deadYear4;
        });

        // Add fines and calculate remaining
        Object.entries(teamCaps).forEach(([teamName, capData]) => {
          const teamFines = fines[teamName] || { curYear: 0, year2: 0, year3: 0, year4: 0 };
          
          capData.curYear.fines = teamFines.curYear;
          capData.year2.fines = teamFines.year2;
          capData.year3.fines = teamFines.year3;
          capData.year4.fines = teamFines.year4;
          
          // Calculate remaining for each year, including dead cap acceleration modifiers
          const baseSeason = accelerationJson?.electionSeason || contractYearOverride || leagueSeason || new Date().getFullYear();
          const accelerationModifiers = mapDeadCapAccelerationsToModifiers({
            records: accelerationJson?.accelerations || [],
            teamName,
            baseSeason,
          });
          ['curYear', 'year2', 'year3', 'year4'].forEach(year => {
            const modifier = accelerationModifiers[year] || {};
            const debit = Number(modifier.deadCapAccelerationDebit) || 0;
            const credit = Number(modifier.deadCapAccelerationCredit) || 0;
            capData[year].deadCapAccelerationDebit = debit;
            capData[year].deadCapAccelerationCredit = credit;
            capData[year].deadCapAccelerationPenalty = Number(modifier.deadCapAccelerationPenalty) || 0;
            capData[year].remaining = roundCapValue(capData[year].total -
              capData[year].active -
              capData[year].dead -
              capData[year].fines -
              debit +
              credit);
          });
        });

        setTeams(Object.values(teamCaps));
      } catch (error) {
        console.error('Error fetching data:', error);
      } finally {
        setLoading(false);
      }
    }

    fetchData();
  }, [contractYearOverride, leagueSeason]);

  const standingsRows = useMemo(() => {
    return (rosters || [])
      .map((roster) => {
        const user = (users || []).find((entry) => entry.user_id === roster.owner_id);
        return {
          rosterId: roster.roster_id,
          teamName: user?.display_name || user?.team_name || `Team ${roster.roster_id}`,
          avatar: user?.avatar || null,
          wins: Number(roster.settings?.wins) || 0,
          losses: Number(roster.settings?.losses) || 0,
          ties: Number(roster.settings?.ties) || 0,
          pointsFor: Number(roster.settings?.fpts) || 0,
          pointsAgainst: Number(roster.settings?.fpts_against) || 0,
        };
      })
      .sort((left, right) => {
        if (left.wins !== right.wins) return right.wins - left.wins;
        if (left.pointsFor !== right.pointsFor) return right.pointsFor - left.pointsFor;
        return Number(left.rosterId) - Number(right.rosterId);
      });
  }, [rosters, users]);

  const getTeamNameForRoster = useMemo(() => {
    return (rosterId) => getTeamName(rosterId, rosters, users);
  }, [rosters, users]);

  const rookiePickSeasons = useMemo(() => {
    const seasons = new Set();
    if (Number.isFinite(Number(draftYearToShow))) seasons.add(Number(draftYearToShow));
    (tradedPicks || []).forEach((pick) => {
      const season = Number(pick?.season);
      if (Number.isFinite(season)) seasons.add(season);
    });
    return Array.from(seasons).sort((left, right) => left - right);
  }, [tradedPicks, draftYearToShow]);

  const rookieTeamPicksBySeason = useMemo(() => {
    if (!rosters.length || !draftInfo) return new Map();

    const estimatedDraftOrder = Array.isArray(draftOrder) ? draftOrder : [];
    const bySeason = new Map();

    rookiePickSeasons.forEach((season) => {
      const teamPicks = estimateDraftPositions(
        rosters,
        tradedPicks,
        draftInfo,
        estimatedDraftOrder,
        getTeamNameForRoster,
        season,
        standingsRows,
      );

      bySeason.set(
        season,
        new Map(Object.entries(teamPicks || {}).map(([teamName, picks]) => [teamName, (picks?.currentPicks || []).map((pick) => ({ ...pick, season }))]))
      );
    });

    return bySeason;
  }, [rosters, tradedPicks, draftInfo, draftOrder, getTeamNameForRoster, rookiePickSeasons, standingsRows]);

  const getTeamDraftPicks = useMemo(() => {
    return (teamName) => rookiePickSeasons.flatMap((season) => rookieTeamPicksBySeason.get(season)?.get(teamName) || []);
  }, [rookiePickSeasons, rookieTeamPicksBySeason]);

  const getTeamRookieObligation = (teamName, yearKey) => {
    if (!includeRookieObligations) return 0;

    const teamPicks = getTeamDraftPicks(teamName);
    if (!Array.isArray(teamPicks) || teamPicks.length === 0) return 0;

    const capYear = getCapYearForYearKey(yearKey, contractYearOverride, leagueSeason);

    return teamPicks.reduce((sum, pick) => {
      return sum + getDraftPickYearAmount(pick, capYear);
    }, 0);
  };

  const getTeamContractCount = (teamName, yearKey) => {
    const salaryFieldMap = {
      curYear: 'curYear',
      year2: 'year2',
      year3: 'year3',
      year4: 'year4',
    };
    const salaryField = salaryFieldMap[yearKey];
    const normalizedTeam = String(teamName || '').trim().toLowerCase();
    const playerNames = new Set();

    (contracts || []).forEach((contract) => {
      const contractTeam = String(contract?.team || '').trim().toLowerCase();
      if (contractTeam !== normalizedTeam) return;
      if (!['Active', 'Future'].includes(contract?.status)) return;

      const salary = toNumber(contract?.[salaryField]);
      if (salary <= 0) return;

      const playerName = String(contract?.playerName || '').trim();
      if (playerName) playerNames.add(playerName.toLowerCase());
    });

    return playerNames.size;
  };

  const getTeamDraftPickCount = (teamName, yearKey) => {
    if (!includeRookieObligations) return 0;

    const teamPicks = getTeamDraftPicks(teamName);
    if (!Array.isArray(teamPicks) || teamPicks.length === 0) return 0;

    const capYear = getCapYearForYearKey(yearKey, contractYearOverride, leagueSeason);
    return teamPicks.reduce((count, pick) => (
      getDraftPickYearAmount(pick, capYear) > 0 ? count + 1 : count
    ), 0);
  };

  const getTeamContractAndPickCount = (teamName, yearKey) => (
    getTeamContractCount(teamName, yearKey) + getTeamDraftPickCount(teamName, yearKey)
  );

  const handleSort = (key) => {
    setSortConfig({
      key,
      direction: sortConfig.key === key && sortConfig.direction === 'asc' ? 'desc' : 'asc'
    });
  };

  const getTeamAccelerationModifiers = (teamName) => mapDeadCapAccelerationsToModifiers({
    records: accelerationRecords,
    teamName,
    baseSeason: accelerationBaseSeason || contractYearOverride || leagueSeason || new Date().getFullYear(),
  });

  const openTeamTimelineModal = (teamName) => {
    const yearLabels = YEAR_KEYS.map((yearKey) => getCapYearLabel(yearKey));
    const rookiePicks = getTeamDraftPicks(teamName);
    setTimelineModalInfo(buildTeamTimelineData({
      teamName,
      contracts,
      rookiePicks,
      yearLabels,
      contractYearOverride,
      leagueSeason,
      accelerationModifiers: getTeamAccelerationModifiers(teamName),
    }));
  };

  const closeTeamTimelineModal = () => setTimelineModalInfo(null);

  const displayTeams = useMemo(() => {
    return teams.map((team) => {
      const playerAndPickCounts = YEAR_KEYS.reduce((counts, yearKey) => {
        counts[yearKey] = getTeamContractAndPickCount(team.team, yearKey);
        return counts;
      }, {});

      if (!includeRookieObligations) {
        return {
          ...team,
          curYear: { ...team.curYear, contractCount: playerAndPickCounts.curYear },
          year2: { ...team.year2, contractCount: playerAndPickCounts.year2 },
          year3: { ...team.year3, contractCount: playerAndPickCounts.year3 },
          year4: { ...team.year4, contractCount: playerAndPickCounts.year4 },
        };
      }

      const curYearRookie = getTeamRookieObligation(team.team, 'curYear');
      const year2Rookie = getTeamRookieObligation(team.team, 'year2');
      const year3Rookie = getTeamRookieObligation(team.team, 'year3');
      const year4Rookie = getTeamRookieObligation(team.team, 'year4');

      return {
        ...team,
        curYear: { ...team.curYear, rookie: curYearRookie, contractCount: playerAndPickCounts.curYear, remaining: roundCapValue(team.curYear.remaining - curYearRookie) },
        year2: { ...team.year2, rookie: year2Rookie, contractCount: playerAndPickCounts.year2, remaining: roundCapValue(team.year2.remaining - year2Rookie) },
        year3: { ...team.year3, rookie: year3Rookie, contractCount: playerAndPickCounts.year3, remaining: roundCapValue(team.year3.remaining - year3Rookie) },
        year4: { ...team.year4, rookie: year4Rookie, contractCount: playerAndPickCounts.year4, remaining: roundCapValue(team.year4.remaining - year4Rookie) },
      };
    });
  }, [teams, includeRookieObligations, getTeamDraftPicks, contractYearOverride, leagueSeason, contracts]);

  const sortedTeams = [...displayTeams].sort((a, b) => {
    const aVal = sortConfig.key === 'team' ? a[sortConfig.key] : a[sortConfig.key].remaining;
    const bVal = sortConfig.key === 'team' ? b[sortConfig.key] : b[sortConfig.key].remaining;
    
    if (typeof aVal === 'number' && typeof bVal === 'number') {
      return sortConfig.direction === 'asc' ? aVal - bVal : bVal - aVal;
    }
    
    if (sortConfig.direction === 'asc') {
      return aVal > bVal ? 1 : -1;
    }
    return aVal < bVal ? 1 : -1;
  });

  const formatCapSpace = (value) => {
    return `$${roundCapValue(value).toFixed(1)}`;
  };

  const getCapSpaceColor = (value) => {
    if (value >= 100) return 'text-green-400';
    if (value >= 75) return 'text-yellow-400';
    if (value >= 50) return 'text-[#FF4B1F]';
    return 'text-red-500';
  };

  const getCapYearLabel = (yearKey) => {
    const baseYear = contractYearOverride || leagueSeason || new Date().getFullYear();
    const yearOffsetMap = {
      curYear: 0,
      year2: 1,
      year3: 2,
      year4: 3,
    };

    return baseYear + (yearOffsetMap[yearKey] || 0);
  };

  const handleExportCSV = () => {
    const today = new Date().toISOString().split('T')[0];
    const curYearLabel = getCapYearLabel('curYear');
    const year2Label = getCapYearLabel('year2');
    const year3Label = getCapYearLabel('year3');
    const year4Label = getCapYearLabel('year4');

    const csvRows = sortedTeams.map((teamData) => ({
      Team: formatNullableForCSV(teamData.team),
      [`${curYearLabel} Total Cap`]: formatNullableForCSV(teamData.curYear.total),
      [`${curYearLabel} Active Cap`]: formatNullableForCSV(teamData.curYear.active),
      [`${curYearLabel} Dead Cap`]: formatNullableForCSV(teamData.curYear.dead),
      [`${curYearLabel} Fines`]: formatNullableForCSV(teamData.curYear.fines),
      [`${curYearLabel} Acceleration Debit`]: formatNullableForCSV(teamData.curYear.deadCapAccelerationDebit ?? 0),
      [`${curYearLabel} Acceleration Credit`]: formatNullableForCSV(teamData.curYear.deadCapAccelerationCredit ?? 0),
      [`${curYearLabel} Remaining`]: formatNullableForCSV(teamData.curYear.remaining),
      ...(showContractCounts ? { [`${curYearLabel} Contract Count`]: formatNullableForCSV(teamData.curYear.contractCount) } : {}),
      [`${year2Label} Total Cap`]: formatNullableForCSV(teamData.year2.total),
      [`${year2Label} Active Cap`]: formatNullableForCSV(teamData.year2.active),
      [`${year2Label} Dead Cap`]: formatNullableForCSV(teamData.year2.dead),
      [`${year2Label} Fines`]: formatNullableForCSV(teamData.year2.fines),
      [`${year2Label} Acceleration Debit`]: formatNullableForCSV(teamData.year2.deadCapAccelerationDebit ?? 0),
      [`${year2Label} Acceleration Credit`]: formatNullableForCSV(teamData.year2.deadCapAccelerationCredit ?? 0),
      [`${year2Label} Remaining`]: formatNullableForCSV(teamData.year2.remaining),
      ...(showContractCounts ? { [`${year2Label} Contract Count`]: formatNullableForCSV(teamData.year2.contractCount) } : {}),
      [`${year3Label} Total Cap`]: formatNullableForCSV(teamData.year3.total),
      [`${year3Label} Active Cap`]: formatNullableForCSV(teamData.year3.active),
      [`${year3Label} Dead Cap`]: formatNullableForCSV(teamData.year3.dead),
      [`${year3Label} Fines`]: formatNullableForCSV(teamData.year3.fines),
      [`${year3Label} Acceleration Debit`]: formatNullableForCSV(teamData.year3.deadCapAccelerationDebit ?? 0),
      [`${year3Label} Acceleration Credit`]: formatNullableForCSV(teamData.year3.deadCapAccelerationCredit ?? 0),
      [`${year3Label} Remaining`]: formatNullableForCSV(teamData.year3.remaining),
      ...(showContractCounts ? { [`${year3Label} Contract Count`]: formatNullableForCSV(teamData.year3.contractCount) } : {}),
      [`${year4Label} Total Cap`]: formatNullableForCSV(teamData.year4.total),
      [`${year4Label} Active Cap`]: formatNullableForCSV(teamData.year4.active),
      [`${year4Label} Dead Cap`]: formatNullableForCSV(teamData.year4.dead),
      [`${year4Label} Fines`]: formatNullableForCSV(teamData.year4.fines),
      [`${year4Label} Acceleration Debit`]: formatNullableForCSV(teamData.year4.deadCapAccelerationDebit ?? 0),
      [`${year4Label} Acceleration Credit`]: formatNullableForCSV(teamData.year4.deadCapAccelerationCredit ?? 0),
      [`${year4Label} Remaining`]: formatNullableForCSV(teamData.year4.remaining),
      ...(showContractCounts ? { [`${year4Label} Contract Count`]: formatNullableForCSV(teamData.year4.contractCount) } : {}),
    }));

    downloadCSV(csvRows, `bbb-salary-cap-${today}.csv`);
  };

  // Helper to open modal with player data
  const openPlayerModal = (team, yearKey) => {
    // Map yearKey to correct property names
    const yearMap = {
      curYear: { salary: 'curYear', dead: 'deadCurYear' },
      year2: { salary: 'year2', dead: 'deadYear2' },
      year3: { salary: 'year3', dead: 'deadYear3' },
      year4: { salary: 'year4', dead: 'deadYear4' },
    };
    const { salary, dead } = yearMap[yearKey];
    const selectedCapYear = getCapYearForYearKey(yearKey, contractYearOverride, leagueSeason);

    // Collect all contracts for this team for this year, using correct salary logic
    const players = contracts
      .filter(c => c.team === team)
      .map(c => {
        let contractSalary = 0;
        if (c.status === "Expired") {
          contractSalary = c[dead];
        } else {
          contractSalary = c[salary];
        }
        return {
          playerName: c.playerName,
          contractType: c.contractType,
          salary: contractSalary,
          status: c.status,
        };
      })
      .filter(c => c.salary > 0)
      .sort((a, b) => b.salary - a.salary);

    // Group by status
    const grouped = players.reduce((acc, p) => {
      if (!acc[p.status]) acc[p.status] = [];
      acc[p.status].push(p);
      return acc;
    }, {});

    // Sort groups: Active, Future, Expired, Cut, etc.
    const statusOrder = ["Active", "Future", "Expired", "Cut"];
    const orderedGroups = Object.keys(grouped)
      .sort((a, b) => {
        const ai = statusOrder.indexOf(a);
        const bi = statusOrder.indexOf(b);
        if (ai === -1 && bi === -1) return a.localeCompare(b);
        if (ai === -1) return 1;
        if (bi === -1) return -1;
        return ai - bi;
      })
      .map(status => ({ status, players: grouped[status] }));

    const rookiePicks = getTeamDraftPicks(team)
      .filter((pick) => {
        const season = Number(pick?.season);
        return Number.isFinite(season) && season <= selectedCapYear && season >= selectedCapYear - 2;
      })
      .sort((left, right) => (
        Number(left.season) - Number(right.season)
      ) || (
        Number(left.round) - Number(right.round)
      ) || String(left.pickNumber || '').localeCompare(String(right.pickNumber || '')));

    const normalizedTeam = String(team || '').trim().toLowerCase();
    const accelerationEntries = (accelerationRecords || [])
      .filter((record) => String(record?.team || '').trim().toLowerCase() === normalizedTeam)
      .filter((record) => String(record?.status || 'active').toLowerCase() === 'active')
      .flatMap((record) => {
        const principal = Number(record.acceleratedAmount) || 0;
        const penalty = Number(record.penaltyAmount) || 0;
        const entries = [];
        if (Number(record.debitSeason) === selectedCapYear) {
          entries.push({ key: `debit-${record.targetSeason}`, type: 'debit', label: `Early payoff of ${record.targetSeason} dead cap`, detail: `${formatCapSpace(principal)} principal + ${formatCapSpace(penalty)} fee`, amount: principal + penalty });
        }
        if (Number(record.creditSeason) === selectedCapYear) {
          entries.push({ key: `credit-${record.targetSeason}`, type: 'credit', label: `Credit from ${record.debitSeason} election`, detail: 'Principal paid early', amount: principal });
        }
        return entries;
      });

    setModalInfo({ team, yearKey, groups: orderedGroups, rookiePicks, accelerationEntries });
  };

  // Helper to close modal
  const closeModal = () => setModalInfo(null);

  // Update CapSpaceCell to accept onClick
  const CapSpaceCell = ({ data, isFirstRow = false, onClick }) => {
    const [showTooltip, setShowTooltip] = useState(false);
    const accelDebit = Number(data.deadCapAccelerationDebit) || 0;
    const accelCredit = Number(data.deadCapAccelerationCredit) || 0;
    const hasAcceleration = accelDebit > 0 || accelCredit > 0;

    return (
      <td 
        className={`p-3 relative ${getCapSpaceColor(data.remaining)} cursor-pointer`}
        onMouseEnter={() => setShowTooltip(true)}
        onMouseLeave={() => setShowTooltip(false)}
        onClick={onClick}
      >
        {formatCapSpace(data.remaining)}
        {showContractCounts && (
          <span className="ml-1.5 text-white/60">· {Number(data.contractCount) || 0}</span>
        )}
        {showTooltip && (
          <div className={`absolute z-50 bg-gray-900 text-white p-3 rounded shadow-lg ${
            isFirstRow ? 'mt-2' : hasAcceleration ? '-mt-44' : '-mt-32'
          } ml-8`}>
            <div className="text-sm">
              <div>Total Cap: {formatCapSpace(data.total)}</div>
              <div className="text-green-400">Active Cap: {formatCapSpace(data.active)}</div>
              <div className="text-red-400">Dead Cap: {formatCapSpace(data.dead)}</div>
              <div className="text-yellow-400">Fines: {formatCapSpace(data.fines)}</div>
              {includeRookieObligations && (data.rookie || 0) > 0 && (
                <div className="text-blue-300">Rookie Cap: {formatCapSpace(data.rookie)}</div>
              )}
              {accelDebit > 0 && (
                <div className="text-rose-300">Acceleration Debit: -{formatCapSpace(accelDebit)}</div>
              )}
              {accelCredit > 0 && (
                <div className="text-cyan-300">Acceleration Credit: +{formatCapSpace(accelCredit)}</div>
              )}
              <div className="border-t border-gray-700 mt-1 pt-1">
                Remaining: {formatCapSpace(data.remaining)}
              </div>
            </div>
          </div>
        )}
      </td>
    );
  };

  if (loading) return (
    <div className="min-h-screen bg-[#001A2B] flex items-center justify-center">
      <div className="animate-spin rounded-full h-12 w-12 border-4 border-[#FF4B1F] border-t-transparent"></div>
    </div>
  );

  return (
    <main className="min-h-screen bg-[#001A2B] text-white">
      <div className={`${isMobile ? 'p-4' : 'p-6'} bg-black/30 border-b border-white/10`}>
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between">
          <div className="flex items-center gap-4 mb-4 md:mb-0">
            <img 
              src="/logo.png" 
              alt="BBB League" 
              className={isMobile ? "h-12 w-12 transition-transform hover:scale-105" : "h-16 w-16 transition-transform hover:scale-105"}
            />
            <h1 className={isMobile ? "text-2xl font-bold text-[#FF4B1F]" : "text-3xl font-bold text-[#FF4B1F]"}>Salary Cap Space</h1>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto p-6">
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIncludeRookieObligations((current) => !current)}
              className={`rounded-full border px-2.5 py-1 text-xs font-semibold tracking-wide transition-colors ${includeRookieObligations ? 'bg-[#FF4B1F] text-white border-[#FF4B1F] hover:bg-[#e03e0f]' : 'bg-white/5 text-white/80 border-white/10 hover:border-[#FF4B1F]/40 hover:bg-white/10'}`}
            >
              {includeRookieObligations ? 'Rookie On' : 'Rookie Off'}
            </button>
            <button
              type="button"
              onClick={() => setShowContractCounts((current) => !current)}
              className={`rounded-full border px-2.5 py-1 text-xs font-semibold tracking-wide transition-colors ${showContractCounts ? 'bg-[#FF4B1F] text-white border-[#FF4B1F] hover:bg-[#e03e0f]' : 'bg-white/5 text-white/80 border-white/10 hover:border-[#FF4B1F]/40 hover:bg-white/10'}`}
            >
              {showContractCounts ? 'Counts On' : 'Counts Off'}
            </button>
          </div>
          <div className="flex items-center gap-2 sm:justify-end">
            <span className="text-xs text-white/60">Exports all teams in current sort order</span>
            <button
              type="button"
              onClick={handleExportCSV}
              disabled={sortedTeams.length === 0}
              className="rounded-full bg-[#FF4B1F] px-3 py-1 text-xs font-semibold text-white hover:bg-[#e03e0f] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Export CSV
            </button>
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border border-white/10 shadow-xl bg-black/20">
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-black/40 border-b border-white/10">
                {[
                  {
                    key: 'team',
                    label: 'Team'
                  },
                  {
                    key: 'curYear',
                    label: getCapYearLabel('curYear')
                  },
                  {
                    key: 'year2',
                    label: getCapYearLabel('year2')
                  },
                  {
                    key: 'year3',
                    label: getCapYearLabel('year3')
                  },
                  {
                    key: 'year4',
                    label: getCapYearLabel('year4')
                  },
                ].map(({ key, label }) => (
                  <th 
                    key={key}
                    onClick={() => handleSort(key)}
                    className="p-3 text-left cursor-pointer hover:bg-white/5 transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      {label}
                      {sortConfig.key === key && (
                        <span className="text-[#FF4B1F]">
                          {sortConfig.direction === 'asc' ? '↑' : '↓'}
                        </span>
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedTeams.map((team, index) => (
                <tr 
                  key={index}
                  className="hover:bg-white/5 transition-colors border-b border-white/5 last:border-0"
                >
                  <td className="p-3 font-medium flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openTeamTimelineModal(team.team)}
                      className="flex items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-white/5 hover:text-[#FFB087] focus:outline-none focus:ring-2 focus:ring-[#FF4B1F]/60"
                    >
                      {teamAvatars[team.team] ? (
                        <img
                          src={`https://sleepercdn.com/avatars/${teamAvatars[team.team]}`}
                          alt={team.team}
                          className="w-5 h-5 rounded-full"
                        />
                      ) : (
                        <span className="w-5 h-5 rounded-full bg-white/10 inline-block"></span>
                      )}
                      <span className="font-medium">{team.team}</span>
                    </button>
                  </td>
                  <CapSpaceCell 
                    data={team.curYear} 
                    isFirstRow={index === 0}
                    onClick={() => openPlayerModal(team.team, 'curYear')}
                  />
                  <CapSpaceCell 
                    data={team.year2} 
                    isFirstRow={index === 0}
                    onClick={() => openPlayerModal(team.team, 'year2')}
                  />
                  <CapSpaceCell 
                    data={team.year3} 
                    isFirstRow={index === 0}
                    onClick={() => openPlayerModal(team.team, 'year3')}
                  />
                  <CapSpaceCell 
                    data={team.year4} 
                    isFirstRow={index === 0}
                    onClick={() => openPlayerModal(team.team, 'year4')}
                  />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {timelineModalInfo && (
        <TeamTimelineModal
          isOpen={Boolean(timelineModalInfo)}
          teamName={timelineModalInfo.teamName}
          yearLabels={timelineModalInfo.yearLabels}
          positionGroups={timelineModalInfo.positionGroups}
          draftPickRows={timelineModalInfo.draftPickRows}
          accelerationRows={timelineModalInfo.accelerationRows}
          colorMap={POSITION_COLOR_MAP}
          onClose={closeTeamTimelineModal}
        />
      )}

      {/* Modal for player contracts */}
      {modalInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div
            className="bg-[#1a2233] rounded-lg shadow-2xl p-6 w-full max-w-md relative max-h-[90vh] overflow-y-auto"
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
          >
            <button
              className="absolute top-2 right-2 text-white hover:text-[#FF4B1F] text-2xl font-bold focus:outline-none"
              onClick={closeModal}
              aria-label="Close"
              tabIndex={0}
            >×</button>
            <h2 className="text-xl font-bold mb-2 text-[#FF4B1F]">
              {modalInfo.team} – {getCapYearLabel(modalInfo.yearKey)} Contracts
            </h2>
            {(!modalInfo.groups || modalInfo.groups.length === 0) ? (
              <div className="text-gray-300">No players under contract for this season.</div>
            ) : (
              modalInfo.groups.map(group => (
                <div key={group.status} className="mb-4">
                  <div className="font-semibold text-lg text-white mb-1">{group.status}</div>
                  <table className="w-full text-sm mb-2">
                    <thead>
                      <tr>
                        <th className="text-left pb-1">Player</th>
                        <th className="text-left pb-1">Type</th>
                        <th className="text-right pb-1">Salary</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.players.map((p, i) => (
                        <tr key={i}>
                          <td className={(p.status === "Active" || p.status === "Future") ? "text-green-300" : "text-red-300"}>
                            {p.playerName}
                          </td>
                          <td>{p.contractType}</td>
                          <td className="text-right">{formatCapSpace(p.salary)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))
            )}

            {modalInfo.accelerationEntries && modalInfo.accelerationEntries.length > 0 && (
              <div className="mt-4 border-t border-white/10 pt-4">
                <div className="font-semibold text-lg text-white mb-1">Dead Cap Acceleration</div>
                <table className="w-full text-sm">
                  <tbody>
                    {modalInfo.accelerationEntries.map((entry) => (
                      <tr key={entry.key} className="border-b border-white/5 last:border-0">
                        <td className="py-1.5 pr-2">
                          <div className={entry.type === 'debit' ? 'text-rose-300' : 'text-cyan-300'}>{entry.label}</div>
                          <div className="text-xs text-white/50">{entry.detail}</div>
                        </td>
                        <td className={`py-1.5 text-right font-semibold ${entry.type === 'debit' ? 'text-rose-300' : 'text-cyan-300'}`}>
                          {entry.type === 'debit' ? '-' : '+'}{formatCapSpace(entry.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {modalInfo.rookiePicks && modalInfo.rookiePicks.length > 0 && (
              <div className="mt-4 border-t border-white/10 pt-4">
                <div className="font-semibold text-lg text-white mb-2">Draft Picks</div>
                <div className="overflow-x-auto rounded-lg border border-white/10 bg-black/20">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-white/10 text-white/60">
                        <th className="px-3 py-2 text-left">Pick</th>
                        <th className="px-3 py-2 text-left">Origin</th>
                        <th className="px-3 py-2 text-left">Year</th>
                        <th className="px-3 py-2 text-right">Salary</th>
                      </tr>
                    </thead>
                    <tbody>
                      {modalInfo.rookiePicks.map((pick, index) => (
                        <tr key={`${pick.pickNumber || index}-${index}`} className="border-b border-white/5 last:border-0">
                          <td className="px-3 py-2">{pick.pickNumber || '--'}</td>
                          <td className="px-3 py-2 text-white/70">{pick.originalOwner === modalInfo.team ? 'Own pick' : `Via ${pick.originalOwner}`}</td>
                          <td className="px-3 py-2">{pick.season || '--'}</td>
                          <td className="px-3 py-2 text-right font-semibold text-emerald-300">{formatCapSpace(pick.salary || 0)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex justify-end mt-4">
              <button
                className="px-4 py-2 bg-[#FF4B1F] text-white rounded hover:bg-[#ff6a3c] font-semibold"
                onClick={closeModal}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}