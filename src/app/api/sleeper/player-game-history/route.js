import { NextResponse } from 'next/server';
import { normalizeSleeperProjectionEntries } from '@/utils/seasonSimulatorUtils';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_GAMES = 10;
const HISTORY_SEASONS = 3;

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toEntries(payload) {
  if (Array.isArray(payload)) return payload.filter(Boolean);
  if (payload && typeof payload === 'object') return Object.values(payload).filter(Boolean);
  return [];
}

function createGroups(position, stats) {
  const normalizedPosition = String(position || '').toUpperCase();
  const passing = {
    statType: 'Passing',
    headers: ['CMP', 'ATT', 'YDS', 'TD', 'INT'],
    stats: [number(stats.pass_cmp), number(stats.pass_att), number(stats.pass_yd), number(stats.pass_td), number(stats.pass_int)],
  };
  const rushing = {
    statType: 'Rushing',
    headers: ['CAR', 'YDS', 'TD'],
    stats: [number(stats.rush_att), number(stats.rush_yd), number(stats.rush_td)],
  };
  const receiving = {
    statType: 'Receiving',
    headers: ['REC', 'TGT', 'YDS', 'TD'],
    stats: [number(stats.rec), number(stats.rec_tgt), number(stats.rec_yd), number(stats.rec_td)],
  };

  if (normalizedPosition === 'QB') return [passing, rushing];
  if (normalizedPosition === 'RB') return [rushing, receiving];
  return [receiving];
}

function createGame(record, position) {
  const stats = record?.stats || {};
  const normalizedPosition = String(position || '').toUpperCase();
  const rushingYards = number(stats.rush_yd);
  const receivingYards = number(stats.rec_yd);
  const rushingTouchdowns = number(stats.rush_td);
  const receivingTouchdowns = number(stats.rec_td);

  if (normalizedPosition === 'QB') {
    return {
      usage: number(stats.pass_att),
      label: 'Attempts',
      secondary: `${number(stats.pass_cmp)} cmp`,
      yards: number(stats.pass_yd),
      touchdowns: number(stats.pass_td),
      receptions: 0,
    };
  }

  if (normalizedPosition === 'RB') {
    return {
      usage: number(stats.rush_att),
      label: 'Carries',
      secondary: number(stats.rec) ? `${number(stats.rec)} rec` : '',
      yards: rushingYards + receivingYards,
      touchdowns: rushingTouchdowns + receivingTouchdowns,
      receptions: number(stats.rec),
    };
  }

  return {
    usage: number(stats.rec_tgt) || number(stats.rec),
    label: number(stats.rec_tgt) ? 'Targets' : 'Receptions',
    secondary: number(stats.rec_tgt) ? `${number(stats.rec)} rec` : '',
    yards: receivingYards,
    touchdowns: receivingTouchdowns,
    receptions: number(stats.rec),
  };
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`Sleeper request failed (${response.status})`);
  return response.json();
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const playerId = searchParams.get('playerId');
    const position = searchParams.get('position');
    const team = String(searchParams.get('team') || '').toUpperCase();

    if (!playerId) {
      return NextResponse.json({ ok: false, error: 'Missing required query param: playerId' }, { status: 400 });
    }

    const state = await fetchJson('https://api.sleeper.app/v1/state/nfl', { next: { revalidate: 300 } });
    const currentSeason = Number(state?.season) || new Date().getFullYear();
    const seasons = Array.from({ length: HISTORY_SEASONS }, (_, index) => currentSeason - index);
    const statResults = await Promise.all(
      seasons.map(async (season) => {
        try {
          const payload = await fetchJson(
            `https://api.sleeper.com/stats/nfl/player/${encodeURIComponent(playerId)}?season=${season}&season_type=regular&grouping=week`,
            { next: { revalidate: 900 } }
          );
          return toEntries(payload);
        } catch {
          return [];
        }
      })
    );

    const games = statResults
      .flat()
      .filter((record) => record?.stats && record?.season_type === 'regular')
      .map((record) => {
        const game = createGame(record, position);
        return {
          date: record.date || null,
          opponent: record.opponent || 'TBD',
          homeAway: record.is_away_team ? 'away' : 'home',
          outcome: null,
          label: game.label,
          value: game.usage,
          yards: game.yards,
          tds: game.touchdowns,
          rec: game.receptions,
          secondary: game.secondary,
          week: number(record.week),
          year: number(record.season),
          groups: createGroups(position, record.stats),
          gameId: record.game_id || '',
        };
      })
      .sort((left, right) => new Date(right.date || 0) - new Date(left.date || 0));

    const latestGame = games[0] || null;
    let nextGame = null;
    let futureGames = [];
    if (team) {
      try {
        const schedule = await fetchJson(
          `https://api.sleeper.app/schedule/nfl/regular/${currentSeason}`,
          { next: { revalidate: 900 } }
        );
        const upcoming = (Array.isArray(schedule) ? schedule : [])
          .filter((game) => game?.status !== 'complete' && (game?.home === team || game?.away === team))
          .sort((left, right) => new Date(left.date || 0) - new Date(right.date || 0));
        if (upcoming.length > 0) {
          nextGame = {
            opponent: upcoming[0]?.home === team ? upcoming[0]?.away : upcoming[0]?.home,
            opponentAbbr: upcoming[0]?.home === team ? upcoming[0]?.away : upcoming[0]?.home,
            date: upcoming[0]?.date || null,
            homeAway: upcoming[0]?.away === team ? 'away' : 'home',
          };
        }

        futureGames = await Promise.all(upcoming.map(async (game) => {
          let projectedPoints = null;
          try {
            const projectionPayload = await fetchJson(
              `https://api.sleeper.com/projections/nfl/${currentSeason}/${number(game.week)}?season_type=regular`,
              { next: { revalidate: 900 } }
            );
            const projection = normalizeSleeperProjectionEntries(projectionPayload).get(String(playerId));
            projectedPoints = projection ? Number(projection.projectedPoints) || 0 : null;
          } catch {
            projectedPoints = null;
          }

          return {
            week: number(game.week),
            date: game.date || null,
            opponent: game.home === team ? game.away : game.home,
            homeAway: game.away === team ? 'away' : 'home',
            projectedPoints,
          };
        }));
      } catch {
        nextGame = null;
        futureGames = [];
      }
    }

    return NextResponse.json({
      ok: true,
      games: games.slice(0, MAX_GAMES),
      latestGame: latestGame ? {
        ...latestGame,
        opponentAbbr: latestGame.opponent,
        shortName: `${latestGame.homeAway === 'away' ? '@' : 'vs'} ${latestGame.opponent}`,
      } : null,
      nextGame,
      futureGames,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error?.message || 'Unable to load Sleeper player game history' },
      { status: 502 }
    );
  }
}