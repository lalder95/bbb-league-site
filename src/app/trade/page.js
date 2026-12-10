'use client';
import React, { useMemo, useState, useEffect } from 'react';
import Papa from 'papaparse';
import TradeSummary from './TradeSummary';
import PlayerProfileCard from '../my-team/components/PlayerProfileCard';
import { AnimatePresence, motion } from 'framer-motion';
import AssetPickerModal from './components/AssetPickerModal';
import SleeperImportModal from './components/SleeperImportModal';
import { useSession } from 'next-auth/react';
import { estimateDraftPositions, getTeamName } from '@/utils/draftUtils';
import { createDraftPickAsset, DEFAULT_FUTURE_PICK_BUCKET, getAssetBudgetValue, getAssetKey, getDisplayDraftSlot, isDraftPickAsset } from '@/utils/draftPickTradeUtils';
import { buildInitialParticipantsFromSharePayload, buildTradeSharePayload, createDefaultTradeParticipants, decodeTradeSharePayload, encodeTradeSharePayload, hydrateParticipantsFromSharePayload } from '@/utils/tradeShareUtils';
import { teamFinesListToMap } from '@/lib/team-fines';
import { mapDeadCapAccelerationsToModifiers, roundCapValue } from '@/lib/salary-cap-calculator';

const USER_ID = '456973480269705216'; // Your Sleeper user ID
const DEFAULT_POSITION_FILTER = 'ALL';
const DEFAULT_SORT_OPTION = 'name-asc';
const YEAR_ONE_BV_TOOLTIP = 'Year 1 BV = KTC minus this year\'s salary penalty, plus a position-based adjustment.';
const LONG_TERM_BV_TOOLTIP = 'Long-Term BV = KTC minus the full remaining contract salary penalty, plus a position-based adjustment.';
const INCOMING_BAR_ROTATE_MS = 5000;
const INCOMING_BAR_METRICS = [
  'ktc',
  'bv',
  'cap',
  'age',
];
const TEAM_BAR_COLORS = [
  'from-emerald-500 to-emerald-300',
  'from-blue-500 to-cyan-300',
  'from-orange-500 to-amber-300',
  'from-fuchsia-500 to-pink-300',
  'from-violet-500 to-indigo-300',
  'from-red-500 to-rose-300',
];

const getBudgetValue = (player, { ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition, mode = 'year1' }) => {
  const value = getAssetBudgetValue(player, { ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition, mode });
  return Number.isNaN(value) ? null : value;
};

const getEligibilityText = (value) => String(value).toLowerCase() === 'true' ? 'Yes' : 'No';

const getRestrictedStatusText = (value) => String(value).toLowerCase() === 'true' ? '(Restricted)' : '(Unrestricted)';

const isTruthyFlag = (value) => String(value).toLowerCase() === 'true';

const getSortableContractCost = (asset) => {
  if (isDraftPickAsset(asset)) return Number(asset?.pickSalary ?? asset?.year2 ?? asset?.curYear) || 0;
  return Number(asset?.curYear) || 0;
};

const getAssetAgeForAverage = (asset, currentSeason) => {
  if (!isDraftPickAsset(asset)) return parseFloat(asset?.age) || 0;

  const assetSeason = Number(asset?.season);
  const baseSeason = Number(currentSeason);

  if (Number.isFinite(assetSeason) && Number.isFinite(baseSeason)) {
    return 22 - (assetSeason - baseSeason);
  }

  return 22;
};

const formatContractYearValue = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return '-';
  return formatSalary(num);
};

const getLeagueYearLabel = (baseSeason, yearKey) => {
  const resolvedBaseSeason = Number(baseSeason) || new Date().getFullYear();
  const offsets = {
    curYear: 0,
    year2: 1,
    year3: 2,
    year4: 3,
  };

  return String(resolvedBaseSeason + (offsets[yearKey] || 0));
};

const getValueHeatStyle = (value, min, max) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return undefined;
  const clamped = Math.min(Math.max(numeric, min), max);
  const ratio = (clamped - min) / (max - min || 1);
  const hue = Math.round(ratio * 120);
  return { color: `hsl(${hue} 85% 62%)` };
};

const buildPlayerAssetsFromContracts = (parsedContracts) => {
  const groupedContracts = parsedContracts.reduce((acc, contract) => {
    if (!(contract.isActive || contract.status === 'Future')) return acc;

    const key = `${contract.id}-${contract.team}`;
    if (!acc[key]) acc[key] = [];
    acc[key].push(contract);
    return acc;
  }, {});

  return Object.values(groupedContracts)
    .map((contractGroup) => {
      const primaryContract = contractGroup.find((contract) => contract.isActive) || contractGroup[0];
      const uniqueContractTypes = [...new Set(contractGroup.map((contract) => contract.contractType).filter(Boolean))];
      const maxFinalYear = contractGroup.reduce((maxYear, contract) => {
        const contractYear = Number(contract.contractFinalYear);
        if (!Number.isFinite(contractYear)) return maxYear;
        return Math.max(maxYear, contractYear);
      }, Number.NEGATIVE_INFINITY);

      return {
        ...primaryContract,
        uniqueKey: `player-${primaryContract.id}-${primaryContract.team}`,
        contractRowKeys: contractGroup.map((contract) => contract.uniqueKey),
        contractType: uniqueContractTypes.length <= 1 ? (uniqueContractTypes[0] || primaryContract.contractType) : 'Multiple',
        curYear: contractGroup.reduce((sum, contract) => sum + (Number(contract.curYear) || 0), 0),
        year2: contractGroup.reduce((sum, contract) => sum + (Number(contract.year2) || 0), 0),
        year3: contractGroup.reduce((sum, contract) => sum + (Number(contract.year3) || 0), 0),
        year4: contractGroup.reduce((sum, contract) => sum + (Number(contract.year4) || 0), 0),
        contractFinalYear: Number.isFinite(maxFinalYear) ? String(maxFinalYear) : (primaryContract.contractFinalYear || '-'),
        rfaEligible: contractGroup.some((contract) => isTruthyFlag(contract.rfaEligible)),
        franchiseTagEligible: contractGroup.some((contract) => isTruthyFlag(contract.franchiseTagEligible)),
      };
    })
    .filter((player) => player.isActive)
    .sort((a, b) => a.playerName.localeCompare(b.playerName));
};

const formatCompactMetric = (value, type) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '-';

  switch (type) {
    case 'currency':
      return formatSalary(numeric);
    case 'age':
      return numeric > 0 ? `${numeric.toFixed(1)}` : '-';
    case 'integer':
    default:
      return Math.round(numeric).toLocaleString();
  }
};

const getIncomingMetricConfig = ({ metricKey, ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition, currentSeason, participants }) => {
  // Helper functions to get received and sent assets for a team, using participants passed as argument
  const buildReceivedFor = (teamName, participantsArg) => {
    if (!participantsArg) return [];
    const teams = participantsArg.map(pp => pp.team).filter(Boolean);
    const unique = [...new Set(teams)];
    const isTwoTeam = unique.length === 2;
    const received = [];
    participantsArg.forEach(p => {
      p.selectedPlayers.forEach(sp => {
        let dest = sp.toTeam;
        if (!dest && isTwoTeam && p.team) {
          dest = unique.find(t => t !== p.team);
        }
        if (dest === teamName) received.push(sp);
      });
    });
    return received;
  };
  const buildOutgoingFor = (teamName, participantsArg) => {
    if (!participantsArg) return [];
    const p = participantsArg.find(pp => pp.team === teamName);
    return p ? p.selectedPlayers : [];
  };
  const configs = {
    ktc: {
      key: 'ktc',
      label: 'Total Incoming (KTC)',
      type: 'integer',
      getValue: (team) => {
        const received = buildReceivedFor(team, participants);
        const incoming = received.reduce((sum, player) => sum + (parseFloat(player.ktcValue) || 0), 0);
        return incoming;
      },
    },
    bv: {
      key: 'bv',
      label: 'Total Incoming (Year 1 BV)',
      type: 'integer',
      getValue: (team) => {
        const received = buildReceivedFor(team, participants);
        const incoming = received.reduce((sum, player) => sum + (getBudgetValue(player, { ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition }) || 0), 0);
        return incoming;
      },
    },
    cap: {
      key: 'cap',
      label: 'Total Incoming (Cap)',
      type: 'currency',
      getValue: (team) => {
        const received = buildReceivedFor(team, participants);
        const incoming = received.reduce((sum, player) => sum + (parseFloat(player.curYear) || 0), 0);
        return incoming;
      },
    },
    age: {
      key: 'age',
      label: 'Average Age Incoming',
      type: 'age',
      getValue: (team) => {
        const received = buildReceivedFor(team, participants);
        if (!received.length) return 0;
        const totalAge = received.reduce((sum, player) => sum + getAssetAgeForAverage(player, currentSeason), 0);
        return totalAge / received.length;
      },
    },
  };

  return configs[metricKey] || configs.ktc;
};

const getPlayerNameStyle = (name) => {
  const length = String(name || '').trim().length;
  if (length <= 10) return { fontSize: '1.12rem', letterSpacing: '0em' };
  if (length <= 14) return { fontSize: '1.02rem', letterSpacing: '-0.01em' };
  if (length <= 18) return { fontSize: '0.94rem', letterSpacing: '-0.015em' };
  if (length <= 22) return { fontSize: '0.86rem', letterSpacing: '-0.02em' };
  if (length <= 26) return { fontSize: '0.78rem', letterSpacing: '-0.025em' };
  return { fontSize: '0.72rem', letterSpacing: '-0.03em' };
};

function PlayerMetric({ label, value, accent = 'text-white', valueClassName = 'text-sm', valueStyle, tooltip }) {
  return (
    <div className="min-w-0 rounded-lg border border-white/10 bg-black/30 px-2.5 py-2 text-center">
      <div className="flex min-h-[2.4rem] items-center justify-center gap-1 px-0.5 text-center text-[10px] font-bold uppercase leading-tight tracking-[0.06em] text-white/85 sm:text-xs">
        <span>{label}</span>
        {tooltip ? (
          <span
            className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-white/20 bg-white/5 text-[10px] normal-case text-white/80"
            title={tooltip}
            aria-label={tooltip}
          >
            ?
          </span>
        ) : null}
      </div>
      <div className={`mt-1 whitespace-nowrap font-semibold leading-tight ${valueClassName} ${accent}`} style={valueStyle}>{value}</div>
    </div>
  );
}

function SelectedAssetMetaItem({ label, value, icon }) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.025] px-2 py-2 sm:px-2.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-sky-400/15 bg-sky-400/[0.08] text-sky-300 [&>svg]:h-4 [&>svg]:w-4">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block break-words text-[9px] font-bold uppercase leading-tight tracking-[0.11em] text-white/[0.42] sm:text-[10px] sm:tracking-[0.14em]">{label}</span>
        <span className="mt-0.5 block break-words text-xs font-semibold leading-tight text-white/[0.88]">{value}</span>
      </span>
    </div>
  );
}

function SelectedAssetFeatureCard({ label, value, tooltip, icon, subtitle, tone = 'cyan' }) {
  const toneClasses = tone === 'amber'
    ? {
        border: 'border-amber-400/15',
        glow: 'bg-amber-400/10',
        icon: 'border-amber-400/20 bg-amber-400/10 text-amber-300',
        label: 'text-amber-300',
        accent: 'bg-amber-400',
      }
    : {
        border: 'border-cyan-400/15',
        glow: 'bg-cyan-400/10',
        icon: 'border-cyan-400/20 bg-cyan-400/10 text-cyan-300',
        label: 'text-cyan-300',
        accent: 'bg-cyan-400',
      };

  return (
    <div className={`relative min-w-0 overflow-hidden rounded-[18px] border ${toneClasses.border} bg-[#091522]/80 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.035)]`}>
      <div className={`pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full blur-3xl ${toneClasses.glow}`} />
      <div className={`absolute inset-y-3 left-0 w-1 rounded-r-full ${toneClasses.accent}`} />
      <div className="relative flex items-center gap-3">
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${toneClasses.icon} [&>svg]:h-5 [&>svg]:w-5`}>
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1">
            <div className={`min-w-0 text-[9px] font-extrabold uppercase leading-tight tracking-[0.12em] ${toneClasses.label}`}>{label}</div>
            {tooltip ? (
              <span
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/5 text-[9px] font-bold text-white/60"
                title={tooltip}
                aria-label={tooltip}
              >
                ?
              </span>
            ) : null}
          </div>
          <div className="mt-1 break-words text-[1.35rem] font-black leading-none tracking-[-0.03em] text-white sm:text-[1.55rem]">
            {value}
          </div>
          {subtitle ? <div className="mt-1 break-words text-[10px] leading-tight text-white/[0.42]">{subtitle}</div> : null}
        </div>
      </div>
    </div>
  );
}

function SelectedAssetOverviewCard({ contractValue, ktcValue, isPick }) {
  return (
    <div className="overflow-hidden rounded-[18px] border border-white/[0.08] bg-[#091522]/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.035)]">
      <div className="grid grid-cols-1 sm:grid-cols-2">
        <div className="relative flex min-w-0 items-center gap-3 p-3">
          <div className="pointer-events-none absolute -left-10 top-0 h-24 w-24 rounded-full bg-cyan-400/10 blur-3xl" />
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-400/20 bg-cyan-400/10 text-cyan-300">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5" aria-hidden="true">
              <path d="M7 3.75h7l5 5V19.5A1.75 1.75 0 0 1 17.25 21H7A1.75 1.75 0 0 1 5.25 19.5v-14A1.75 1.75 0 0 1 7 3.75Z" />
              <path d="M14 3.75V9h5" />
              <path d="M8.5 13h7" />
              <path d="M8.5 16.5h5" />
            </svg>
          </div>
          <div className="relative min-w-0">
            <div className="text-[9px] font-extrabold uppercase tracking-[0.13em] text-cyan-300">
              {isPick ? 'Rookie Cap' : 'Contract'}
            </div>
            <div className="mt-1 break-words text-sm font-black leading-tight tracking-[-0.02em] text-white sm:text-base">{contractValue}</div>
          </div>
        </div>

        <div className="relative flex min-w-0 items-center gap-3 border-t border-white/[0.07] p-3 sm:border-l sm:border-t-0">
          <div className="pointer-events-none absolute -right-10 top-0 h-24 w-24 rounded-full bg-blue-500/10 blur-3xl" />
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-blue-400/20 bg-blue-500/10 text-blue-300">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5" aria-hidden="true">
              <path d="m12 4.5 7.5 7.5-7.5 7.5L4.5 12 12 4.5Z" />
            </svg>
          </div>
          <div className="relative min-w-0">
            <div className="text-[9px] font-extrabold uppercase tracking-[0.13em] text-blue-300">KTC</div>
            <div className="mt-1 truncate text-base font-black leading-tight tracking-[-0.02em] text-white sm:text-lg">{ktcValue}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function PlayerMetrics({ player, ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition, compact = false, showContract = true, showSecondaryMetrics = true }) {
  const isPick = isDraftPickAsset(player);
  const year1BudgetValue = getBudgetValue(player, { ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition, mode: 'year1' });
  const longTermBudgetValue = getBudgetValue(player, { ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition, mode: 'long-term' });
  const ktcValue = parseFloat(player.ktcValue) || 0;
  const contractLabel = isPick
    ? `${formatSalary(player.pickSalary ?? player.year2 ?? 0)}`
    : `${player.contractType || '-'} · ${formatSalary(player.curYear)}`;
  const compactGridClass = 'grid-cols-2';
  const summaryGridClass = showSecondaryMetrics ? 'grid-cols-2 gap-3 lg:grid-cols-4' : 'grid-cols-2 gap-3';

  return (
    <div className={`grid ${compact ? 'gap-2' : 'gap-3'} ${compact ? compactGridClass : summaryGridClass}`}>
      {showContract && (
        <PlayerMetric label={isPick ? 'Rookie Cap' : 'Contract'} value={contractLabel} accent="text-[#FFB199]" />
      )}
      <PlayerMetric
        label="KTC"
        value={player.ktcValue || '-'}
        valueClassName={compact ? 'text-xl' : 'text-base'}
        valueStyle={getValueHeatStyle(ktcValue, 0, 10000)}
      />
      <PlayerMetric
        label="Year 1 BV"
        value={year1BudgetValue ?? '-'}
        valueClassName={compact ? 'text-xl' : 'text-base'}
        valueStyle={getValueHeatStyle(year1BudgetValue, -2000, 6000)}
        tooltip={YEAR_ONE_BV_TOOLTIP}
      />
      <PlayerMetric
        label="Long-Term BV"
        value={longTermBudgetValue ?? '-'}
        valueClassName={compact ? 'text-xl' : 'text-base'}
        valueStyle={getValueHeatStyle(longTermBudgetValue, -4000, 4000)}
        tooltip={LONG_TERM_BV_TOOLTIP}
      />
      {!compact && showSecondaryMetrics && (isPick ? (
        <>
          <PlayerMetric label="Bucket" value={player.pickBucketLabel || '-'} accent="text-sky-200" />
          <PlayerMetric label="Owner" value={player.originalTeam || '-'} accent="text-white" />
          <PlayerMetric label="Final Yr" value={player.contractFinalYear || '-'} accent="text-amber-200" />
        </>
      ) : (
        <>
          <PlayerMetric label="Age" value={player.age || '-'} accent={Number(player.age) >= 30 ? 'text-yellow-300' : 'text-white'} />
          <PlayerMetric label="RFA" value={getEligibilityText(player.rfaEligible)} accent={getEligibilityText(player.rfaEligible) === 'Yes' ? 'text-amber-300' : 'text-white'} />
          <PlayerMetric label="Tag" value={getEligibilityText(player.franchiseTagEligible)} accent={getEligibilityText(player.franchiseTagEligible) === 'Yes' ? 'text-violet-300' : 'text-white'} />
        </>
      ))}
    </div>
  );
}

function IncomingTradeBar({ entries, metricConfig, autoplay, onToggleAutoplay, onNextMetric }) {
  const [showDetails, setShowDetails] = useState(false);
  const totalValue = entries.reduce((sum, entry) => sum + (Number.isFinite(entry.value) ? Math.abs(entry.value) : 0), 0);
  const fallbackPercent = entries.length ? (100 / entries.length) : 0;

  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 border-t border-white/10 bg-[#001A2B]/95 shadow-[0_-12px_30px_rgba(0,0,0,0.35)] backdrop-blur-md">
      <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-[0.1em] text-white/65">Incoming Trade Share</div>
            <div className="text-sm font-bold text-white sm:text-base">{metricConfig.label}</div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setShowDetails((prev) => !prev)}
              className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/10"
              type="button"
            >
              {showDetails ? 'Hide Breakdown' : 'Show Breakdown'}
            </button>
            <button
              onClick={onNextMetric}
              className="rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/10"
              type="button"
            >
              Next Metric
            </button>
            <button
              onClick={onToggleAutoplay}
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${autoplay ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-100' : 'border-white/15 bg-white/5 text-white'}`}
              type="button"
            >
              {autoplay ? `Auto: ${INCOMING_BAR_ROTATE_MS / 1000}s` : 'Auto Off'}
            </button>
          </div>
        </div>

        <div className="mt-3 overflow-hidden rounded-full border border-white/10 bg-black/30">
          <div className="flex min-h-11 w-full">
            {entries.map((entry) => {
              const percent = totalValue > 0 ? ((Math.abs(entry.value) / totalValue) * 100) : fallbackPercent;
              return (
                <div
                  key={entry.team}
                  className={`flex min-w-0 items-center justify-center bg-gradient-to-r ${entry.colorClass} px-2 text-center text-sm font-extrabold text-slate-950 transition-all duration-500`}
                  style={{ width: `${percent}%` }}
                  title={`${entry.team}: ${entry.formattedValue} (${percent.toFixed(1)}%)`}
                >
                  <span className="truncate">{entry.team} · {entry.formattedValue}</span>
                </div>
              );
            })}
          </div>
        </div>

        {showDetails && (
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {entries.map((entry) => (
              <div key={entry.team} className="rounded-xl border border-white/10 bg-black/25 px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className={`inline-block h-3 w-3 rounded-full bg-gradient-to-r ${entry.colorClass}`}></span>
                  <div className="truncate text-sm font-semibold text-white">{entry.team}</div>
                </div>
                <div className="mt-1 flex items-center justify-between gap-3">
                  <div className="text-lg font-bold text-white">{entry.formattedValue}</div>
                  <div className="text-sm font-semibold text-white/70">{entry.percentLabel} total</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TeamSection({ 
  label,
  participant,
  setTeam,
  setSearchTerm,
  setPositionFilter,
  setSortOption,
  filteredPlayers,
  addPlayer,
  removePlayer,
  updateDestination,
  uniqueTeams,
  availablePositions,
  teamOptions,
  impact,
  teamAvatars,
  canRemove,
  onRemove,
  canBrowseAssets = false,
  hideDestination = false,
  // ratios and toggle from parent
  ktcPerDollar,
  usePositionRatios,
  positionRatios,
  avgKtcByPosition
}) {
  const [showAssetPicker, setShowAssetPicker] = useState(false);
  const [popupPlayer, setPopupPlayer] = useState(null);

  return (
    <div className="min-w-0 flex-1 p-0 sm:p-4">
      <div className="rounded-lg border border-white/10 bg-black/30 p-3 sm:p-4">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold text-[#FF4B1F]">{label}</h2>
          {canRemove && (
            <button
              onClick={onRemove}
              className="text-red-400 hover:text-red-300 text-sm bg-black/40 rounded px-2 py-1 border border-white/10"
              title="Remove team from trade"
            >
              Remove
            </button>
          )}
        </div>
        <div className="mb-4 rounded-2xl border border-white/10 bg-gradient-to-br from-[#082033] via-[#061a2a] to-[#03101b] p-3 shadow-[0_14px_32px_rgba(0,0,0,0.2)]">
          <label className="mb-2 block text-[11px] font-bold uppercase tracking-[0.16em] text-white/45">
            Team Selection
          </label>
          <div className="relative">
            <select
              value={participant.team}
              onChange={(e) => {
                setTeam(e.target.value);
              }}
              className="w-full appearance-none rounded-xl border border-white/10 bg-[#0a1929] px-4 py-3 pr-12 text-base font-semibold text-white outline-none transition-colors hover:border-white/20 focus:border-[#FF4B1F]/40"
              style={{ color: 'white', backgroundColor: '#0a1929' }}
            >
              <option value="" style={{ color: '#FF4B1F', backgroundColor: '#0a1929' }}>Select Team</option>
              {uniqueTeams.map(team => (
                <option
                  key={team}
                  value={team}
                  style={{ color: 'white', backgroundColor: '#0a1929' }}
                >
                  {team}
                </option>
              ))}
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-4 text-white/45">
              <svg viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5">
                <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.168l3.71-3.938a.75.75 0 1 1 1.08 1.04l-4.25 4.512a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06Z" clipRule="evenodd" />
              </svg>
            </div>
          </div>
        </div>

        {participant.team && (
          <>
            <div className="mb-4 rounded-2xl border border-white/10 bg-gradient-to-br from-white/10 via-white/5 to-transparent p-4 shadow-[0_16px_40px_rgba(0,0,0,0.2)]">
              <div className="text-xs font-bold uppercase tracking-[0.14em] text-white/55">Available Assets</div>
              <button
                type="button"
                disabled={!canBrowseAssets}
                onClick={() => setShowAssetPicker(true)}
                className={`mt-3 w-full rounded-2xl border px-6 py-4 text-base font-extrabold tracking-[0.01em] transition-all ${canBrowseAssets ? 'border-[#ff8a6b]/40 bg-[#FF4B1F] text-white shadow-[0_14px_32px_rgba(255,75,31,0.34)] hover:-translate-y-0.5 hover:bg-[#ff6a45] hover:shadow-[0_18px_38px_rgba(255,75,31,0.4)]' : 'cursor-not-allowed border-white/10 bg-white/10 text-white/35'}`}
              >
                Browse Assets
              </button>
              {!canBrowseAssets && (
                <div className="mt-2 text-xs text-white/45">
                  Add at least two teams to the trade to browse assets.
                </div>
              )}
            </div>

            <div className="mb-4 mt-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h3 className="text-sm font-bold text-white/[0.78]">Selected Assets</h3>
                <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-white/[0.48]">
                  {participant.selectedPlayers.length} selected
                </span>
              </div>

              <div className="space-y-4">
                {participant.selectedPlayers.length === 0 && (
                  <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.025] px-4 py-8 text-center text-sm text-white/[0.38]">
                    No assets selected.
                  </div>
                )}

                <AnimatePresence>
                  {participant.selectedPlayers.map((player) => {
                    const isPick = isDraftPickAsset(player);
                    const contractDisplayLabel = isPick
                      ? formatSalary(player.pickSalary ?? player.year2 ?? 0)
                      : `${player.contractType || '-'} · ${formatSalary(player.curYear)}`;
                    const year1BudgetValue = getBudgetValue(player, {
                      ktcPerDollar,
                      usePositionRatios,
                      positionRatios,
                      avgKtcByPosition,
                      mode: 'year1',
                    });
                    const longTermBudgetValue = getBudgetValue(player, {
                      ktcPerDollar,
                      usePositionRatios,
                      positionRatios,
                      avgKtcByPosition,
                      mode: 'long-term',
                    });
                    const ktcDisplayValue = formatCompactMetric(player.ktcValue, 'integer');
                    const yearOneDisplayValue = formatCompactMetric(year1BudgetValue, 'integer');
                    const longTermDisplayValue = formatCompactMetric(longTermBudgetValue, 'integer');
                    const positionLabel = isPick
                      ? (getDisplayDraftSlot(player) || player.pickBucketLabel || 'PICK')
                      : (player.position || '—');

                    return (
                      <motion.div
                        key={player.uniqueKey}
                        initial={{ opacity: 0, y: 14, scale: 0.99 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 14, scale: 0.99 }}
                        transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                        className="relative overflow-hidden rounded-[24px] border border-[#27425b]/70 bg-[#06111c] shadow-[0_20px_52px_rgba(0,0,0,0.34)]"
                      >
                        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_15%_12%,rgba(45,167,255,0.12),transparent_28%),radial-gradient(circle_at_92%_8%,rgba(37,99,235,0.08),transparent_23%)]" />
                        <div className="pointer-events-none absolute right-0 top-0 h-32 w-32 opacity-20 [background-image:radial-gradient(rgba(56,189,248,0.7)_1px,transparent_1px)] [background-size:12px_12px] [mask-image:linear-gradient(to_bottom_left,black,transparent_72%)]" />

                        <div className="relative p-3 sm:p-4">
                          <div className="grid grid-cols-[104px_minmax(0,1fr)] items-start gap-2.5 sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-3">
                            <div className="relative overflow-hidden rounded-[20px] border border-blue-400/30 bg-[#071525] p-1.5 shadow-[0_0_0_1px_rgba(45,167,255,0.08),0_14px_30px_rgba(0,0,0,0.35)]">
                              <div className="pointer-events-none absolute inset-0 rounded-[20px] bg-[linear-gradient(135deg,rgba(45,167,255,0.16),transparent_34%,transparent_68%,rgba(37,99,235,0.12))]" />
                              <div className="relative flex min-h-[168px] items-center justify-center overflow-hidden rounded-[15px] border border-white/[0.08] bg-[radial-gradient(circle_at_top,rgba(45,167,255,0.18),rgba(5,13,22,0.4)_45%,rgba(2,7,12,0.92)_100%)] sm:min-h-[220px]">
                                <span className="absolute left-2 top-2 z-10 max-w-[calc(100%-2.5rem)] truncate rounded-md border border-white/10 bg-[#07111d]/[0.85] px-1.5 py-1 text-[7px] font-extrabold uppercase tracking-[0.14em] text-sky-200 backdrop-blur-sm">
                                  {isPick ? 'Draft Asset' : 'Player Asset'}
                                </span>

                                {isPick ? (
                                  <div className="flex flex-col items-center justify-center px-2 text-center">
                                    <div className="flex h-16 w-16 items-center justify-center rounded-[20px] border border-sky-300/20 bg-sky-400/10 text-3xl font-black text-white shadow-[0_0_35px_rgba(56,189,248,0.13)] sm:h-20 sm:w-20 sm:text-4xl">
                                      R{player.round}
                                    </div>
                                    <div className="mt-3 text-xs font-semibold text-sky-100/[0.75]">{player.pickBucketLabel}</div>
                                    <div className="mt-1 text-[10px] text-white/[0.42]">{player.season} Draft</div>
                                  </div>
                                ) : (
                                  <>
                                    <PlayerProfileCard
                                      playerId={player.id}
                                      imageExtension="png"
                                      expanded={false}
                                      avatarOnly
                                      className="h-[7rem] w-[7rem] sm:h-[9.75rem] sm:w-[9.75rem]"
                                      ktcPerDollar={ktcPerDollar}
                                      usePositionRatios={usePositionRatios}
                                      positionRatios={positionRatios}
                                    />
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setPopupPlayer(player);
                                      }}
                                      className="absolute right-2 top-2 z-10 rounded-md border border-white/10 bg-black/[0.65] px-1.5 py-1 text-[8px] font-bold text-white/[0.76] backdrop-blur-sm transition-colors hover:bg-black/[0.85] hover:text-white"
                                      aria-label={`Show details for ${player.playerName}`}
                                    >
                                      Info
                                    </button>
                                  </>
                                )}

                                <div className="absolute inset-x-2 bottom-2 flex overflow-hidden rounded-lg border border-white/10 bg-[#07111d]/90 shadow-lg backdrop-blur-sm">
                                  <div className="min-w-[58px] flex-1 bg-blue-600/[0.85] px-2 py-2 text-center text-sm font-black text-white sm:text-base">
                                    {positionLabel}
                                  </div>
                                </div>
                              </div>
                            </div>

                            <div className="min-w-0">
                              <div className="flex min-w-0 items-start gap-2">
                                <h4
                                  className="min-w-0 flex-1 break-words text-lg font-black leading-[1.04] tracking-[-0.035em] text-white sm:text-[1.55rem]"
                                  title={player.playerName}
                                >
                                  {player.playerName}
                                </h4>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    removePlayer(getAssetKey(player));
                                  }}
                                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-red-500/35 bg-red-500/[0.08] p-0 text-[10px] font-bold text-red-300 transition-all hover:border-red-400/55 hover:bg-red-500/15 hover:text-red-200 sm:h-auto sm:w-auto sm:px-2 sm:py-1.5"
                                  aria-label={`Remove ${player.playerName}`}
                                >
                                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5" aria-hidden="true">
                                    <path d="M4.5 7.5h15" />
                                    <path d="M9.5 10.5v6" />
                                    <path d="M14.5 10.5v6" />
                                    <path d="M6.75 7.5 7.5 18A1.5 1.5 0 0 0 9 19.5h6A1.5 1.5 0 0 0 16.5 18l.75-10.5" />
                                    <path d="M9 7.5V5.25A1.5 1.5 0 0 1 10.5 3.75h3A1.5 1.5 0 0 1 15 5.25V7.5" />
                                  </svg>
                                  <span className="hidden sm:inline">Remove</span>
                                </button>
                              </div>

                              <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className={`rounded-lg border px-2 py-1 text-xs font-black ${isPick ? 'border-sky-400/20 bg-sky-500/15 text-sky-100' : 'border-blue-400/20 bg-blue-500/15 text-blue-100'}`}>
                                  {positionLabel}
                                </span>
                                <span className="inline-flex min-w-0 max-w-full items-center rounded-lg border border-white/10 bg-white/[0.045] px-2 py-1 text-xs font-semibold text-white/[0.72]">
                                  {teamAvatars[player.team] ? (
                                    <img
                                      src={`https://sleepercdn.com/avatars/${teamAvatars[player.team]}`}
                                      alt=""
                                      className="mr-1.5 h-4 w-4 shrink-0 rounded-full"
                                    />
                                  ) : (
                                    <span className="mr-1.5 h-4 w-4 shrink-0 rounded-full border border-white/10 bg-white/10" />
                                  )}
                                  <span className="truncate">{player.team}</span>
                                </span>
                              </div>

                              <div className="mt-3 hidden grid-cols-2 gap-1.5 sm:grid">
                                <SelectedAssetMetaItem
                                  label="Final Year"
                                  value={player.contractFinalYear || '-'}
                                  icon={(
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                      <path d="M7 3.75h7l5 5V19.5A1.75 1.75 0 0 1 17.25 21H7A1.75 1.75 0 0 1 5.25 19.5v-14A1.75 1.75 0 0 1 7 3.75Z" />
                                      <path d="M14 3.75V9h5" />
                                    </svg>
                                  )}
                                />
                                {!isPick && (
                                  <SelectedAssetMetaItem
                                    label="Age"
                                    value={player.age || '-'}
                                    icon={(
                                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                        <circle cx="12" cy="8" r="3.25" />
                                        <path d="M5.5 19.5c.75-3.5 3-5.25 6.5-5.25s5.75 1.75 6.5 5.25" />
                                      </svg>
                                    )}
                                  />
                                )}
                                {!isPick && (
                                  <SelectedAssetMetaItem
                                    label="RFA"
                                    value={getEligibilityText(player.rfaEligible)}
                                    icon={(
                                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                        <path d="M7 3.75h7l5 5V19.5A1.75 1.75 0 0 1 17.25 21H7A1.75 1.75 0 0 1 5.25 19.5v-14A1.75 1.75 0 0 1 7 3.75Z" />
                                        <path d="M14 3.75V9h5M8.5 13h7M8.5 16.5h5" />
                                      </svg>
                                    )}
                                  />
                                )}
                                {!isPick && (
                                  <SelectedAssetMetaItem
                                    label="Franchise Tag"
                                    value={getEligibilityText(player.franchiseTagEligible)}
                                    icon={(
                                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                        <path d="M4.5 12.5 11 6h6.5l2 2v6.5L13 21 4.5 12.5Z" />
                                        <circle cx="15.5" cy="10" r="1" />
                                      </svg>
                                    )}
                                  />
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="mt-3 grid grid-cols-2 gap-1.5 sm:hidden">
                            <SelectedAssetMetaItem
                              label="Final Year"
                              value={player.contractFinalYear || '-'}
                              icon={(
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                  <path d="M7 3.75h7l5 5V19.5A1.75 1.75 0 0 1 17.25 21H7A1.75 1.75 0 0 1 5.25 19.5v-14A1.75 1.75 0 0 1 7 3.75Z" />
                                  <path d="M14 3.75V9h5" />
                                </svg>
                              )}
                            />
                            {!isPick && (
                              <SelectedAssetMetaItem
                                label="Age"
                                value={player.age || '-'}
                                icon={(
                                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                    <circle cx="12" cy="8" r="3.25" />
                                    <path d="M5.5 19.5c.75-3.5 3-5.25 6.5-5.25s5.75 1.75 6.5 5.25" />
                                  </svg>
                                )}
                              />
                            )}
                            {!isPick && (
                              <SelectedAssetMetaItem
                                label="RFA"
                                value={getEligibilityText(player.rfaEligible)}
                                icon={(
                                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                    <path d="M7 3.75h7l5 5V19.5A1.75 1.75 0 0 1 17.25 21H7A1.75 1.75 0 0 1 5.25 19.5v-14A1.75 1.75 0 0 1 7 3.75Z" />
                                    <path d="M14 3.75V9h5M8.5 13h7M8.5 16.5h5" />
                                  </svg>
                                )}
                              />
                            )}
                            {!isPick && (
                              <SelectedAssetMetaItem
                                label="Franchise Tag"
                                value={getEligibilityText(player.franchiseTagEligible)}
                                icon={(
                                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                    <path d="M4.5 12.5 11 6h6.5l2 2v6.5L13 21 4.5 12.5Z" />
                                    <circle cx="15.5" cy="10" r="1" />
                                  </svg>
                                )}
                              />
                            )}
                          </div>

                          <div className="mt-3">
                            <SelectedAssetOverviewCard
                              contractValue={contractDisplayLabel}
                              ktcValue={ktcDisplayValue}
                              isPick={isPick}
                            />
                          </div>

                          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <SelectedAssetFeatureCard
                              label="Year 1 BV"
                              value={yearOneDisplayValue}
                              tooltip={YEAR_ONE_BV_TOOLTIP}
                              subtitle="Current-season value"
                              tone="cyan"
                              icon={(
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                  <path d="M4.5 16.5 9 12l3 3 7.5-7.5" />
                                  <path d="M15.75 7.5h3.75v3.75" />
                                  <path d="M5.25 19.5V15M10.5 19.5v-6M15.75 19.5v-3.75" />
                                </svg>
                              )}
                            />
                            <SelectedAssetFeatureCard
                              label="Long-Term BV"
                              value={longTermDisplayValue}
                              tooltip={LONG_TERM_BV_TOOLTIP}
                              subtitle="Full-contract value"
                              tone="amber"
                              icon={(
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                  <path d="M4.5 16.5 9 12l3 3 7.5-7.5" />
                                  <path d="M15.75 7.5h3.75v3.75" />
                                  <path d="M5.25 19.5V15M10.5 19.5v-6M15.75 19.5v-3.75" />
                                </svg>
                              )}
                            />
                          </div>

                          {!hideDestination && (
                            <div className="mt-3 flex flex-col gap-2 rounded-[16px] border border-white/[0.07] bg-black/20 p-3 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0">
                                <div className="text-[8px] font-extrabold uppercase tracking-[0.15em] text-white/[0.38]">Destination</div>
                                <div className="mt-0.5 truncate text-xs text-white/[0.58]">Receiving team for this asset</div>
                              </div>
                              <select
                                className="w-full rounded-lg border border-white/10 bg-[#0a1929] px-3 py-2 text-xs font-semibold text-white outline-none transition-colors hover:border-white/20 focus:border-sky-400/35 sm:w-[190px]"
                                value={player.toTeam || ''}
                                onChange={(e) => updateDestination(getAssetKey(player), e.target.value)}
                              >
                                <option value="">Select team</option>
                                {teamOptions
                                  .filter((team) => team !== participant.team)
                                  .map((team) => (
                                    <option key={team} value={team}>{team}</option>
                                  ))}
                              </select>
                            </div>
                          )}
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>
            </div>

            {impact && (
              <CapSpaceImpactSection
                impact={impact}
                currentSeason={participant.currentSeason}
              />
            )}
          </>
        )}
      </div>

      <AssetPickerModal
        isOpen={showAssetPicker}
        onClose={() => setShowAssetPicker(false)}
        participant={participant}
        filteredAssets={filteredPlayers}
        availablePositions={availablePositions}
        setSearchTerm={setSearchTerm}
        setPositionFilter={setPositionFilter}
        setSortOption={setSortOption}
        addAsset={addPlayer}
        removeAsset={removePlayer}
        ktcPerDollar={ktcPerDollar}
        usePositionRatios={usePositionRatios}
        positionRatios={positionRatios}
        avgKtcByPosition={avgKtcByPosition}
      />

      {popupPlayer && !isDraftPickAsset(popupPlayer) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
          onClick={() => setPopupPlayer(null)}
        >
          <div
            className="bg-transparent p-0 rounded-lg shadow-2xl relative"
            onClick={e => e.stopPropagation()}
          >
            <PlayerProfileCard
              playerId={popupPlayer.id}
              imageExtension="png"
              expanded={true}
              className="w-56 h-80 sm:w-72 sm:h-[26rem] md:w-80 md:h-[30rem] max-w-full max-h-[90vh]"
              // Close handler for the in-card X
              onExpandClick={() => setPopupPlayer(null)}
            />
            <button
              className="absolute top-2 right-2 text-white bg-black/60 rounded-full px-3 py-1 hover:bg-black"
              onClick={() => setPopupPlayer(null)}
            >
              ×
            </button>
            <div className="mt-2 text-center text-lg font-bold text-white">
              {popupPlayer.playerName}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const formatCapDelta = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return '$-';
  if (Math.abs(num) < 0.05) return '$0.0';
  return `${num > 0 ? '+' : '-'}$${Math.abs(num).toFixed(1)}`;
};

const getCapDeltaColor = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || Math.abs(num) < 0.05) return 'text-white/40';
  return num > 0 ? 'text-cyan-300' : 'text-rose-300';
};

function CapSpaceImpactSection({ impact, currentSeason }) {
  const beforeImpact = impact?.before || {};
  const afterImpact = impact?.after || {};
  const yearKeys = ['curYear', 'year2', 'year3', 'year4'].filter(
    (yearKey) => beforeImpact[yearKey] || afterImpact[yearKey]
  );

  const currentBefore = Number(beforeImpact?.curYear?.remaining);
  const currentAfter = Number(afterImpact?.curYear?.remaining);
  const currentDelta = Number.isFinite(currentBefore) && Number.isFinite(currentAfter)
    ? currentAfter - currentBefore
    : null;

  const yearData = yearKeys.map((yearKey) => {
    const before = Number(beforeImpact?.[yearKey]?.remaining);
    const after = Number(afterImpact?.[yearKey]?.remaining);
    return {
      yearKey,
      yearLabel: getLeagueYearLabel(currentSeason, yearKey),
      before,
      after,
      delta: Number.isFinite(before) && Number.isFinite(after) ? after - before : null,
    };
  });

  const tableGridStyle = {
    gridTemplateColumns: `82px repeat(${Math.max(yearData.length, 1)}, minmax(96px, 1fr))`,
  };
  const tableMinWidth = 82 + (Math.max(yearData.length, 1) * 108);

  return (
    <section className="relative mt-4 overflow-hidden rounded-[22px] border border-[#27425b]/70 bg-[#06111c] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_14px_34px_rgba(0,0,0,0.18)] sm:p-4">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_8%_0%,rgba(34,211,238,0.10),transparent_28%),radial-gradient(circle_at_92%_8%,rgba(37,99,235,0.08),transparent_24%)]" />
      <div className="pointer-events-none absolute right-0 top-0 h-24 w-32 opacity-15 [background-image:radial-gradient(rgba(56,189,248,0.7)_1px,transparent_1px)] [background-size:12px_12px] [mask-image:linear-gradient(to_bottom_left,black,transparent_72%)]" />

      <div className="relative flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-400/20 bg-cyan-400/10 text-cyan-300">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5" aria-hidden="true">
              <path d="M4.5 7.25h15v10.5h-15z" />
              <path d="M7.5 7.25V5.5h9v1.75" />
              <path d="M15.25 12.5h4.25" />
              <circle cx="15.25" cy="12.5" r="0.75" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <div className="min-w-0">
            <div className="text-[10px] font-extrabold uppercase tracking-[0.15em] text-cyan-300">Cap Space Impact</div>
            <div className="mt-0.5 text-xs text-white/[0.46]">Projected room before and after the trade</div>
          </div>
        </div>

        {Number.isFinite(currentDelta) ? (
          <span className={`self-start shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-extrabold ${
            currentDelta > 0.049
              ? 'border-cyan-400/20 bg-cyan-400/10 text-cyan-300'
              : currentDelta < -0.049
                ? 'border-red-400/20 bg-red-400/10 text-red-300'
                : 'border-white/10 bg-white/[0.04] text-white/50'
          }`}>
            Year 1 {formatCapDelta(currentDelta)}
          </span>
        ) : null}
      </div>

      <div className="relative mt-3 grid grid-cols-2 gap-2 sm:hidden">
        {yearData.map(({ yearKey, yearLabel, before, after, delta }) => (
          <div key={yearKey} className="overflow-hidden rounded-[16px] border border-white/[0.08] bg-[#091522]/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] bg-white/[0.025] px-3 py-2.5">
              <span className="text-[10px] font-extrabold tracking-[0.1em] text-white/[0.62]">{yearLabel}</span>
              <span className={`whitespace-nowrap text-[9px] font-bold tabular-nums ${getCapDeltaColor(delta)}`}>
                {formatCapDelta(delta)}
              </span>
            </div>
            <div className="space-y-2 px-3 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[9px] font-extrabold uppercase tracking-[0.12em] text-white/[0.36]">Before</span>
                <span className={`whitespace-nowrap text-sm font-bold tabular-nums ${getValidationColor(before)}`}>
                  {formatSalary(before)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
                <span className="text-[9px] font-extrabold uppercase tracking-[0.12em] text-cyan-300">After</span>
                <span className={`whitespace-nowrap text-base font-black leading-none tabular-nums ${getValidationColor(after)}`}>
                  {formatSalary(after)}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="relative mt-3 hidden overflow-x-auto pb-1 sm:block">
        <div
          className="overflow-hidden rounded-[18px] border border-white/[0.08] bg-[#091522]/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]"
          style={{ minWidth: `${tableMinWidth}px` }}
        >
          <div className="grid items-center border-b border-white/[0.07] bg-white/[0.025]" style={tableGridStyle}>
            <div className="px-3 py-2.5 text-[9px] font-extrabold uppercase tracking-[0.14em] text-white/[0.34]">Year</div>
            {yearData.map(({ yearKey, yearLabel }) => (
              <div key={yearKey} className="border-l border-white/[0.06] px-2 py-2.5 text-center text-[10px] font-extrabold tracking-[0.1em] text-white/[0.58]">
                {yearLabel}
              </div>
            ))}
          </div>

          <div className="grid items-stretch border-b border-white/[0.07]" style={tableGridStyle}>
            <div className="flex items-center gap-2 px-3 py-3 text-[9px] font-extrabold uppercase tracking-[0.12em] text-white/[0.40]">
              <span className="h-1.5 w-1.5 rounded-full bg-white/30" />
              Before
            </div>
            {yearData.map(({ yearKey, before }) => (
              <div key={yearKey} className="flex min-w-0 items-center justify-center border-l border-white/[0.06] px-2 py-3">
                <span className={`whitespace-nowrap text-sm font-bold tabular-nums ${getValidationColor(before)}`}>
                  {formatSalary(before)}
                </span>
              </div>
            ))}
          </div>

          <div className="grid items-stretch bg-cyan-400/[0.015]" style={tableGridStyle}>
            <div className="flex items-center gap-2 px-3 py-3 text-[9px] font-extrabold uppercase tracking-[0.12em] text-cyan-300">
              <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />
              After
            </div>
            {yearData.map(({ yearKey, after, delta }) => (
              <div key={yearKey} className="flex min-w-0 flex-col items-center justify-center border-l border-white/[0.06] px-2 py-2.5 text-center">
                <span className={`whitespace-nowrap text-base font-black leading-none tracking-[-0.02em] tabular-nums ${getValidationColor(after)}`}>
                  {formatSalary(after)}
                </span>
                <span className={`mt-1 whitespace-nowrap text-[9px] font-bold tabular-nums ${getCapDeltaColor(delta)}`}>
                  {formatCapDelta(delta)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const formatSalary = (value) => {
  const num = Number(value);
  if (isNaN(num)) return "$-";
  return `$${num.toFixed(1)}`;
};

const getValidationColor = (value) => {
  if (value < 0) return 'text-red-400';
  if (value < 50) return 'text-[#FF4B1F]';
  if (value < 100) return 'text-yellow-400';
  return 'text-green-400';
};

export function TradePage({ shareMode = false, shareToken = '' }) {
  const { data: session } = useSession();
  const sharedPayload = useMemo(() => decodeTradeSharePayload(shareToken), [shareToken]);
  const [contracts, setContracts] = useState([]);
  const [teamFinesList, setTeamFinesList] = useState([]);
  const [deadCapAccelerations, setDeadCapAccelerations] = useState([]);
  const [deadCapBaseSeason, setDeadCapBaseSeason] = useState(null);
  const [loading, setLoading] = useState(true);
  // Multi-team participants: {id, team, searchTerm, selectedPlayers:[{...player, toTeam?:string}]}
  const [participants, setParticipants] = useState(() => (
    sharedPayload
      ? buildInitialParticipantsFromSharePayload(sharedPayload)
      : createDefaultTradeParticipants()
  ));
  const [showSummary, setShowSummary] = useState(Boolean(sharedPayload?.s));
  const [teamAvatars, setTeamAvatars] = useState({});
  const [leagueId, setLeagueId] = useState(sharedPayload?.l || null);
  const [players, setPlayers] = useState([]);
  const [showImport, setShowImport] = useState(false);
  const [draftPickAssetsByTeam, setDraftPickAssetsByTeam] = useState({});
  const [draftAssetsLoaded, setDraftAssetsLoaded] = useState(false);
  // KTC-to-Salary ratio (KTC points per $1 of salary), computed on refresh
  const [ktcPerDollar, setKtcPerDollar] = useState(null);
  // Position-specific ratios (KTC per $1) for Active contracts
  const [positionRatios, setPositionRatios] = useState({});
  // Average KTC per position across Active contracts
  const [avgKtcByPosition, setAvgKtcByPosition] = useState({});
  // Toggle to use position-specific ratios in Budget Value calculations
  const [usePositionRatios, setUsePositionRatios] = useState(true);
  // Debug info for ratio calculation
  const [ratioDebug, setRatioDebug] = useState({ totalActiveSalary: 0, totalActiveKtc: 0, activeCount: 0, sample: [] });
  const [showRatioDebug, setShowRatioDebug] = useState(false);
  const [incomingMetricIndex, setIncomingMetricIndex] = useState(0);
  const [incomingMetricAutoplay, setIncomingMetricAutoplay] = useState(true);
  const [currentSeason, setCurrentSeason] = useState(Number(sharedPayload?.y) || new Date().getFullYear());
  const [contractYearOverride, setContractYearOverride] = useState(null);
  const [shareWarnings, setShareWarnings] = useState([]);
  const [shareStatus, setShareStatus] = useState(null);
  const [importToast, setImportToast] = useState(null);
  const [hydratedShareToken, setHydratedShareToken] = useState('');
  const capDisplaySeason = Number.isFinite(contractYearOverride) ? contractYearOverride : currentSeason;
  // Same fines base year as the Salary Cap page: contract-year override, else the league season.
  const fines = useMemo(
    () => teamFinesListToMap(teamFinesList, capDisplaySeason || new Date().getFullYear()),
    [teamFinesList, capDisplaySeason],
  );

  useEffect(() => {
    if (!importToast) return undefined;

    const timeoutId = window.setTimeout(() => {
      setImportToast(null);
    }, 3200);

    return () => window.clearTimeout(timeoutId);
  }, [importToast]);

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
    if (sharedPayload?.l) return;

    async function findBBBLeague() {
      try {
        const seasonResponse = await fetch('https://api.sleeper.app/v1/state/nfl');
        if (!seasonResponse.ok) throw new Error('Failed to fetch NFL state');
        const seasonState = await seasonResponse.json();
        const detectedSeason = seasonState.season;

        const userLeaguesResponse = await fetch(`https://api.sleeper.app/v1/user/${USER_ID}/leagues/nfl/${detectedSeason}`);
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
          const prevSeason = (parseInt(detectedSeason, 10) - 1).toString();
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
        setCurrentSeason(Number(mostRecentLeague.season) || Number(detectedSeason) || new Date().getFullYear());
      } catch (err) {
        setLeagueId(null);
        setCurrentSeason(new Date().getFullYear());
      }
    }
    findBBBLeague();
  }, [sharedPayload?.l]);

  // Fetch contract data (KTC from contracts CSV)
  useEffect(() => {
    async function fetchData() {
      try {
        // Fetch contracts data (normalized so ownership and dead cap match the Salary Cap page)
        const contractsResponse = await fetch('/api/contracts/normalized', { cache: 'no-store' });
        const contractsText = await contractsResponse.text();

        // Fetch fines data
        const finesResponse = await fetch('/api/team-fines', { cache: 'no-store' });
        if (!finesResponse.ok) throw new Error('Failed to fetch team fines');
        const finesJson = await finesResponse.json();

        // Fetch dead cap acceleration data
        const accelerationResponse = await fetch('/api/dead-cap-acceleration', { cache: 'no-store' });
        const accelerationJson = accelerationResponse.ok ? await accelerationResponse.json() : { accelerations: [], electionSeason: null };
        setDeadCapAccelerations(Array.isArray(accelerationJson?.accelerations) ? accelerationJson.accelerations : []);
        setDeadCapBaseSeason(Number(accelerationJson?.electionSeason) || null);

        // Parse contracts by column name
        const parsedCsv = Papa.parse(contractsText, {
          header: true,
          skipEmptyLines: true,
          transformHeader: (header) => String(header || '').trim(),
        });
        const parsedContracts = (Array.isArray(parsedCsv.data) ? parsedCsv.data : [])
          .map((row, index) => {
            const status = String(row?.Status || '').trim();
            const toNum = (value) => parseFloat(String(value ?? '').replace(/[$,]/g, '').trim()) || 0;
            return {
              // stable unique key per CSV row
              uniqueKey: `${row?.['Player ID']}-${row?.['Contract Final Year']}-${row?.['Contract Type']}-${status}-${index}`,
              id: String(row?.['Player ID'] || '').trim(),
              playerName: String(row?.['Player Name'] || '').trim(),
              contractType: String(row?.['Contract Type'] || '').trim(),
              team: String(row?.TeamDisplayName || '').trim(),
              status,
              isActive: status === 'Active',
              curYear: toNum(row?.['Relative Year 1 Salary']),
              year2: toNum(row?.['Relative Year 2 Salary']),
              year3: toNum(row?.['Relative Year 3 Salary']),
              year4: toNum(row?.['Relative Year 4 Salary']),
              deadCurYear: toNum(row?.['Relative Year 1 Dead']),
              deadYear2: toNum(row?.['Relative Year 2 Dead']),
              deadYear3: toNum(row?.['Relative Year 3 Dead']),
              deadYear4: toNum(row?.['Relative Year 4 Dead']),
              position: String(row?.Position || '').trim(),
              nflTeam: String(row?.['NFL Team'] || '').trim(),
              contractFinalYear: String(row?.['Contract Final Year'] || '').trim(),
              age: String(row?.Age || '').trim(),
              ktcValue: String(row?.['Current KTC Value'] || '').trim(),
              rfaEligible: String(row?.['Will Be RFA?'] || '').trim(),
              franchiseTagEligible: String(row?.['Franchise Tag Eligible?'] || '').trim(),
            };
          })
          .filter((contract) => contract.playerName && contract.team);
      setContracts(parsedContracts);
      // Compute KTC-per-dollar ratio using global totals across Active contracts
      try {
        const activeContracts = parsedContracts.filter(c => c.isActive || c.status === 'Active');
        const totalActiveSalary = activeContracts.reduce((sum, c) => sum + (parseFloat(c.curYear) || 0), 0);
        const totalActiveKtc = activeContracts.reduce((sum, c) => sum + (parseFloat(c.ktcValue) || 0), 0);
        const ratio = totalActiveSalary > 0 ? (totalActiveKtc / totalActiveSalary) : 0;
        setKtcPerDollar(ratio);

        // Compute per-position ratios (KTC/$)
        const byPos = activeContracts.reduce((acc, c) => {
          const pos = (c.position || 'UNKNOWN').toUpperCase();
          const sal = parseFloat(c.curYear) || 0;
          const ktc = parseFloat(c.ktcValue) || 0;
          if (!acc[pos]) acc[pos] = { salary: 0, ktc: 0, count: 0 };
          acc[pos].salary += sal;
          acc[pos].ktc += ktc;
          acc[pos].count += 1;
          return acc;
        }, {});
        const posRatios = Object.keys(byPos).reduce((acc, pos) => {
          const { salary, ktc } = byPos[pos];
          acc[pos] = salary > 0 ? (ktc / salary) : 0;
          return acc;
        }, {});
        setPositionRatios(posRatios);
        // Compute average KTC per position across Active contracts
        const posAverages = Object.keys(byPos).reduce((acc, pos) => {
          const { ktc, count } = byPos[pos];
          acc[pos] = count > 0 ? (ktc / count) : 0;
          return acc;
        }, {});
        setAvgKtcByPosition(posAverages);
        setRatioDebug({
          totalActiveSalary,
          totalActiveKtc,
          activeCount: activeContracts.length,
          sample: activeContracts.slice(0, 10).map(c => ({
            playerName: c.playerName,
            team: c.team,
            curYear: parseFloat(c.curYear) || 0,
            ktcValue: parseFloat(c.ktcValue) || 0,
          })),
        });
      } catch (e) {
        setKtcPerDollar(0);
        setRatioDebug({ totalActiveSalary: 0, totalActiveKtc: 0, activeCount: 0, sample: [] });
      }

      // Fines are mapped to cap years in a memo once the base season is known
      setTeamFinesList(Array.isArray(finesJson?.teamFines) ? finesJson.teamFines : []);

      // Only show active players for selection, but aggregate active + future contracts per player
      setPlayers(buildPlayerAssetsFromContracts(parsedContracts));
    } catch (error) {
      console.error('Error fetching data:', error);
    } finally {
      setLoading(false);
    }
  }
  fetchData();
  }, []);

  // Fetch avatars using detected leagueId
  useEffect(() => {
    if (!leagueId) return;
    async function fetchAvatars() {
      try {
        const res = await fetch(`https://api.sleeper.app/v1/league/${leagueId}/users`);
        const users = await res.json();
        if (!users || !Array.isArray(users)) return;
        const avatarMap = {};
        users.forEach(user => {
          avatarMap[user.display_name] = user.avatar;
        });
        setTeamAvatars(avatarMap);
      } catch (e) {
        // Optionally handle error
      }
    }
    fetchAvatars();
  }, [leagueId]);

  const uniqueTeams = [...new Set(players.map(player => player.team))].sort();
  const uniqueTeamsKey = uniqueTeams.join('|');

  useEffect(() => {
    if (!leagueId || !uniqueTeams.length) return;

    let cancelled = false;

    async function fetchDraftAssets() {
      if (!cancelled) {
        setDraftAssetsLoaded(false);
      }

      try {
        const [usersRes, rostersRes, tradedRes, draftsRes, orderRes] = await Promise.all([
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/users`, { cache: 'no-store' }),
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/rosters`, { cache: 'no-store' }),
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/traded_picks`, { cache: 'no-store' }),
          fetch(`https://api.sleeper.app/v1/league/${leagueId}/drafts`, { cache: 'no-store' }),
          fetch(`/api/debug/draft-order?leagueId=${leagueId}`, { cache: 'no-store' }),
        ]);

        if (!usersRes.ok || !rostersRes.ok || !tradedRes.ok || !draftsRes.ok || !orderRes.ok) {
          throw new Error('Failed to fetch draft pick data');
        }

        const [users, rosters, tradedPicks, draftsJson, orderJson] = await Promise.all([
          usersRes.json(),
          rostersRes.json(),
          tradedRes.json(),
          draftsRes.json(),
          orderRes.json(),
        ]);

        const normalize = (value) => String(value || '').trim().toLowerCase();
        const resolveKnownTeamName = (teamName) => {
          const normalizedTeam = normalize(teamName);
          return (
            uniqueTeams.find((knownTeam) => normalize(knownTeam) === normalizedTeam) ||
            uniqueTeams.find((knownTeam) => normalize(knownTeam).includes(normalizedTeam) || normalizedTeam.includes(normalize(knownTeam))) ||
            teamName
          );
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
            .sort((a, b) => {
              const priorityA = statusPriority[String(a.status)] ?? 99;
              const priorityB = statusPriority[String(b.status)] ?? 99;
              if (priorityA !== priorityB) return priorityA - priorityB;
              return Number(b.start_time || 0) - Number(a.start_time || 0);
            })[0];
        };

        const activeDraft = pickActiveDraft(draftsJson);
        const activeDraftOrderEntries = activeDraft?.draft_order
          ? Object.entries(activeDraft.draft_order).map(([userId, slot]) => ({
              roster_id: Number(rosters.find((roster) => String(roster.owner_id) === String(userId))?.roster_id),
              original_roster_id: Number(rosters.find((roster) => String(roster.owner_id) === String(userId))?.roster_id),
              slot: Number(slot),
            }))
          : [];
        const canonicalOrderEntries = activeDraftOrderEntries.length > 0
          ? activeDraftOrderEntries
          : (orderJson?.draft_order || []);

        const draftOrder = canonicalOrderEntries
          .slice()
          .sort((a, b) => Number(a.slot) - Number(b.slot))
          .map((entry) => ({
            rosterId: Number(entry.original_roster_id ?? entry.roster_id),
            slot: Number(entry.slot),
          }));
        const projectedSlotsByOriginalRosterId = Object.fromEntries(
          canonicalOrderEntries.map((entry) => [
            Number(entry.original_roster_id ?? entry.roster_id),
            Number(entry.slot),
          ])
        );
        const baseSeason = Number(orderJson?.targetSeason || currentSeason + 1);
        const seasonsToShow = Array.from({ length: 3 }, (_, index) => String(baseSeason + index));

        const nextAssets = uniqueTeams.reduce((acc, teamName) => {
          acc[teamName] = [];
          return acc;
        }, {});

        seasonsToShow.forEach((season, seasonIndex) => {
          if (seasonIndex === 0) {
            const canonicalDraftOrder = (orderJson?.draft_order || [])
              .slice()
              .sort((a, b) => Number(a.slot) - Number(b.slot));

            canonicalDraftOrder.forEach((entry) => {
              const originalRosterId = Number(entry.original_roster_id ?? entry.roster_id);
              const projectedSlot = projectedSlotsByOriginalRosterId[originalRosterId];
              const originalOwnerName = resolveKnownTeamName(getTeamName(originalRosterId, rosters, users));

              for (let round = 1; round <= 7; round += 1) {
                const trade = tradedPicks.find((pick) => (
                  String(pick.season) === season &&
                  Number(pick.round) === round &&
                  Number(pick.roster_id) === originalRosterId
                ));

                const currentOwnerRosterId = trade ? Number(trade.owner_id) : originalRosterId;
                const currentOwnerName = resolveKnownTeamName(getTeamName(currentOwnerRosterId, rosters, users));

                if (!nextAssets[currentOwnerName]) {
                  nextAssets[currentOwnerName] = [];
                }

                nextAssets[currentOwnerName].push(createDraftPickAsset({
                  season,
                  round,
                  pickPosition: projectedSlot || 1,
                  originalOwner: originalOwnerName,
                  currentOwner: currentOwnerName,
                  mappedSlotDebug: projectedSlot != null ? String(projectedSlot) : 'mapping failed',
                  bucketOverride: projectedSlot ? undefined : DEFAULT_FUTURE_PICK_BUCKET,
                }));
              }
            });

            return;
          }

          const estimatedTeamPicks = estimateDraftPositions(
            rosters,
            tradedPicks,
            { season, settings: { rounds: 7 } },
            draftOrder,
            (rosterId) => resolveKnownTeamName(getTeamName(rosterId, rosters, users)),
            season,
          );

          Object.entries(estimatedTeamPicks || {}).forEach(([teamName, picks]) => {
            const resolvedTeamName = resolveKnownTeamName(teamName);
            const currentPicks = Array.isArray(picks?.currentPicks) ? picks.currentPicks : [];
            const seasonAssets = currentPicks.map((pick) => createDraftPickAsset({
              season,
              round: pick.round,
              pickPosition: pick.pickPosition,
              originalOwner: resolveKnownTeamName(pick.originalOwner),
              currentOwner: resolvedTeamName,
              bucketOverride: DEFAULT_FUTURE_PICK_BUCKET,
              mappedSlotDebug: 'future default',
            }));

            nextAssets[resolvedTeamName] = [
              ...(nextAssets[resolvedTeamName] || []),
              ...seasonAssets,
            ];
          });
        });

        Object.keys(nextAssets).forEach((teamName) => {
          nextAssets[teamName] = (nextAssets[teamName] || []).sort((a, b) => {
            const seasonDiff = Number(a.season) - Number(b.season);
            if (seasonDiff !== 0) return seasonDiff;
            const roundDiff = Number(a.round) - Number(b.round);
            if (roundDiff !== 0) return roundDiff;
            return Number(a.pickPosition) - Number(b.pickPosition);
          });
        });

        if (!cancelled) {
          setDraftPickAssetsByTeam(nextAssets);
          setDraftAssetsLoaded(true);
        }
      } catch {
        if (!cancelled) {
          setDraftPickAssetsByTeam(uniqueTeams.reduce((acc, teamName) => {
            acc[teamName] = [];
            return acc;
          }, {}));
          setDraftAssetsLoaded(true);
        }
      }
    }

    fetchDraftAssets();

    return () => {
      cancelled = true;
    };
  }, [leagueId, uniqueTeamsKey, currentSeason]);

  useEffect(() => {
    if (!shareMode || !shareToken) {
      setShareWarnings([]);
      return;
    }

    if (!sharedPayload) {
      setShareWarnings([{ message: 'This shared trade link is invalid or no longer supported.' }]);
      setHydratedShareToken(shareToken);
    }
  }, [shareMode, shareToken, sharedPayload]);

  useEffect(() => {
    if (!shareMode || !shareToken || !sharedPayload) return;
    if (!players.length || !draftAssetsLoaded) return;
    if (hydratedShareToken === shareToken) return;

    const { participants: hydratedParticipants, missingAssets } = hydrateParticipantsFromSharePayload({
      payload: sharedPayload,
      players,
      draftPickAssetsByTeam,
    });

    setParticipants(hydratedParticipants);
    setShareWarnings(missingAssets);
    setShowSummary(Boolean(sharedPayload?.s));
    setHydratedShareToken(shareToken);
  }, [draftAssetsLoaded, draftPickAssetsByTeam, hydratedShareToken, players, shareMode, shareToken, sharedPayload]);

  const availablePositions = [...new Set(
    [...players, ...Object.values(draftPickAssetsByTeam).flat()]
      .map(player => (player.position || '').toUpperCase().trim())
      .filter(Boolean)
  )].sort();

  useEffect(() => {
    if (!uniqueTeams.length) return;

    const normalize = (value) => String(value || '').trim().toLowerCase();
    const sessionCandidates = [
      session?.user?.teamName,
      session?.user?.team,
      session?.user?.team_name,
      session?.user?.teamSlug,
      session?.user?.team_slug,
      session?.user?.name,
      session?.user?.username,
    ].filter(Boolean);

    if (!sessionCandidates.length) return;

    const resolvedTeam = sessionCandidates.reduce((foundTeam, candidate) => {
      if (foundTeam) return foundTeam;
      const normalizedCandidate = normalize(candidate);
      return (
        uniqueTeams.find((team) => normalize(team) === normalizedCandidate) ||
        uniqueTeams.find((team) => normalize(team).includes(normalizedCandidate)) ||
        ''
      );
    }, '');

    if (!resolvedTeam) return;

    setParticipants((prev) => {
      if (!prev.length || prev[0].team) return prev;
      const next = [...prev];
      next[0] = {
        ...next[0],
        team: resolvedTeam,
      };
      return next;
    });
  }, [session, uniqueTeamsKey]);

  // Utility: set team for a participant and clear their selections
  const setParticipantTeam = (id, team) => {
    setParticipants(prev => prev.map(p => p.id === id ? {
      ...p,
      team,
      selectedPlayers: [],
      searchTerm: '',
      positionFilter: DEFAULT_POSITION_FILTER,
      sortOption: DEFAULT_SORT_OPTION,
    } : p));
  };

  const setParticipantSearch = (id, term) => {
    setParticipants(prev => prev.map(p => p.id === id ? { ...p, searchTerm: term } : p));
  };

  const setParticipantPositionFilter = (id, positionFilter) => {
    setParticipants(prev => prev.map(p => p.id === id ? { ...p, positionFilter } : p));
  };

  const setParticipantSortOption = (id, sortOption) => {
    setParticipants(prev => prev.map(p => p.id === id ? { ...p, sortOption } : p));
  };

  const addParticipant = () => {
    setParticipants(prev => {
      const nextId = prev.length ? Math.max(...prev.map(p => p.id)) + 1 : 1;
      return [...prev, { id: nextId, team: '', searchTerm: '', positionFilter: DEFAULT_POSITION_FILTER, sortOption: DEFAULT_SORT_OPTION, selectedPlayers: [] }];
    });
  };

  const removeParticipant = (id) => {
    setParticipants(prev => prev.filter(p => p.id !== id));
  };

  const addPlayerToParticipant = (id, player) => {
    setParticipants(prev => prev.map(p => {
      if (p.id !== id) return p;
      if (p.selectedPlayers.some(sp => getAssetKey(sp) === getAssetKey(player))) return p;
      return { ...p, selectedPlayers: [...p.selectedPlayers, { ...player, toTeam: '' }] };
    }));
  };

  const removePlayerFromParticipant = (id, playerId) => {
    setParticipants(prev => prev.map(p => p.id === id ? { ...p, selectedPlayers: p.selectedPlayers.filter(sp => getAssetKey(sp) !== playerId) } : p));
  };

  const updatePlayerDestination = (id, playerId, toTeam) => {
    setParticipants(prev => prev.map(p => p.id === id ? {
      ...p,
      selectedPlayers: p.selectedPlayers.map(sp => getAssetKey(sp) === playerId ? { ...sp, toTeam } : sp)
    } : p));
  };

  // Track which participant currently owns a selected asset so the active team can still see and remove its own picks.
  const selectedAssetOwnerById = participants.reduce((acc, participant) => {
    participant.selectedPlayers.forEach((selectedAsset) => {
      acc.set(getAssetKey(selectedAsset), participant.id);
    });
    return acc;
  }, new Map());

  // Build filtered list per participant
  const getFilteredPlayers = (participant) => {
    const searchTerm = (participant.searchTerm || '').toLowerCase();
    const positionFilter = participant.positionFilter || DEFAULT_POSITION_FILTER;
    const currentParticipantId = participant.id;
    const teamAssets = [
      ...players.filter((player) => player.team === participant.team),
      ...(draftPickAssetsByTeam[participant.team] || []),
    ];

    return teamAssets
      .filter((player) => {
        const assetKey = getAssetKey(player);
        const selectedOwnerId = selectedAssetOwnerById.get(assetKey);

        return player.playerName.toLowerCase().includes(searchTerm)
          && (isDraftPickAsset(player) || positionFilter === DEFAULT_POSITION_FILTER || (player.position || '').toUpperCase() === positionFilter)
          && (!selectedOwnerId || selectedOwnerId === currentParticipantId);
      })
      .sort((a, b) => {
        switch (participant.sortOption) {
          case 'cost-desc':
            return getSortableContractCost(b) - getSortableContractCost(a);
          case 'ktc-desc':
            return (parseFloat(b.ktcValue) || 0) - (parseFloat(a.ktcValue) || 0);
          case 'bv-desc': {
            const bvA = getBudgetValue(a, { ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition }) || 0;
            const bvB = getBudgetValue(b, { ktcPerDollar, usePositionRatios, positionRatios, avgKtcByPosition }) || 0;
            return bvB - bvA;
          }
          case 'name-asc':
          default:
            return a.playerName.localeCompare(b.playerName);
        }
      });
  };

  // Calculate cap space for a team (match Salary Cap page)
  const createEmptyCap = () => ({
    curYear: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 },
    year2: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 },
    year3: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 },
    year4: { total: 300, active: 0, dead: 0, fines: 0, remaining: 300 }
  });

  const addAssetCapHit = (cap, asset) => {
    if (isDraftPickAsset(asset)) return;
    cap.curYear.active += Number(asset?.curYear) || 0;
    cap.year2.active += Number(asset?.year2) || 0;
    cap.year3.active += Number(asset?.year3) || 0;
    cap.year4.active += Number(asset?.year4) || 0;
  };

  // Single rounding step, identical to the Salary Cap page.
  const recomputeRemaining = (cap) => {
    ['curYear', 'year2', 'year3', 'year4'].forEach(year => {
      const y = cap[year];
      y.remaining = roundCapValue(
        y.total - y.active - y.dead - y.fines - (y.deadCapAccelerationDebit || 0) + (y.deadCapAccelerationCredit || 0)
      );
    });
  };

  const calculateTeamCapSpace = (teamName, excludeAssets = []) => {
    const excludedContractKeys = new Set(
      (excludeAssets || []).flatMap((asset) => (
        Array.isArray(asset?.contractRowKeys) && asset.contractRowKeys.length
          ? asset.contractRowKeys
          : [getAssetKey(asset)]
      ))
    );
    const teamContracts = contracts.filter(
      c => c.team === teamName && !excludedContractKeys.has(getAssetKey(c))
    );
    const teamDraftPicks = (draftPickAssetsByTeam[teamName] || []).filter(
      (pick) => !excludedContractKeys.has(getAssetKey(pick))
    );
    const cap = createEmptyCap();
    teamContracts.forEach(c => {
      cap.curYear.active += c.curYear;
      cap.curYear.dead += c.deadCurYear;
      cap.year2.active += c.year2;
      cap.year2.dead += c.deadYear2;
      cap.year3.active += c.year3;
      cap.year3.dead += c.deadYear3;
      cap.year4.active += c.year4;
      cap.year4.dead += c.deadYear4;
    });
    teamDraftPicks.forEach((pick) => addAssetCapHit(cap, pick));
    const teamFines = fines[teamName] || { curYear: 0, year2: 0, year3: 0, year4: 0 };
    cap.curYear.fines = teamFines.curYear;
    cap.year2.fines = teamFines.year2;
    cap.year3.fines = teamFines.year3;
    cap.year4.fines = teamFines.year4;
    const accelerationModifiers = mapDeadCapAccelerationsToModifiers({ records: deadCapAccelerations, teamName, baseSeason: deadCapBaseSeason || capDisplaySeason });
    ['curYear', 'year2', 'year3', 'year4'].forEach(year => {
      const modifier = accelerationModifiers[year] || {};
      cap[year].deadCapAccelerationDebit = Number(modifier.deadCapAccelerationDebit) || 0;
      cap[year].deadCapAccelerationCredit = Number(modifier.deadCapAccelerationCredit) || 0;
      cap[year].deadCapAccelerationPenalty = Number(modifier.deadCapAccelerationPenalty) || 0;
    });
    recomputeRemaining(cap);
    return cap;
  };

  // Calculate trade impact using new cap logic
  const calculateTradeImpact = (teamName, incomingPlayers, outgoingPlayers) => {
    const before = calculateTeamCapSpace(teamName);
    const afterCap = calculateTeamCapSpace(teamName, outgoingPlayers);
    incomingPlayers.forEach((asset) => addAssetCapHit(afterCap, asset));
    recomputeRemaining(afterCap);
    return {
      before: {
        curYear: before.curYear,
        year2: before.year2,
        year3: before.year3,
        year4: before.year4,
      },
      after: {
        curYear: afterCap.curYear,
        year2: afterCap.year2,
        year3: afterCap.year3,
        year4: afterCap.year4,
      }
    };
  };

  // Build incoming/outgoing for each team from destinations
  const buildTeamFlows = () => {
    const teamToIncoming = {};
    const teamToOutgoing = {};
    const teams = participants.map(p => p.team).filter(Boolean);
    const uniqueActiveTeamsLocal = [...new Set(teams)];
    const isTwoTeamTradeLocal = uniqueActiveTeamsLocal.length === 2;
    participants.forEach(p => {
      if (!p.team) return;
      teamToIncoming[p.team] = [];
      teamToOutgoing[p.team] = p.selectedPlayers.map(sp => ({ ...sp }));
    });
    participants.forEach(p => {
      p.selectedPlayers.forEach(sp => {
        let dest = sp.toTeam;
        if (!dest && isTwoTeamTradeLocal && p.team) {
          dest = uniqueActiveTeamsLocal.find(t => t !== p.team);
        }
        if (dest && teamToIncoming[dest]) {
          teamToIncoming[dest].push({ ...sp });
        }
      });
    });
    return { teamToIncoming, teamToOutgoing };
  };

  const validateTrade = () => {
    const { teamToIncoming, teamToOutgoing } = buildTeamFlows();
    const teams = participants.map(p => p.team).filter(Boolean);
    const impactsByTeam = {};
    teams.forEach(teamName => {
      const incoming = teamToIncoming[teamName] || [];
      const outgoing = teamToOutgoing[teamName] || [];
      impactsByTeam[teamName] = calculateTradeImpact(teamName, incoming, outgoing);
    });

    const remainders = [];
    const curYearNegatives = [];
    const futureNegatives = [];
    const closeList = [];
    const yearKeys = [
      { key: 'curYear', label: getLeagueYearLabel(capDisplaySeason, 'curYear') },
      { key: 'year2', label: getLeagueYearLabel(capDisplaySeason, 'year2') },
      { key: 'year3', label: getLeagueYearLabel(capDisplaySeason, 'year3') },
      { key: 'year4', label: getLeagueYearLabel(capDisplaySeason, 'year4') },
    ];
    teams.forEach(teamName => {
      const imp = impactsByTeam[teamName];
      yearKeys.forEach(({ key }) => remainders.push(imp.after[key].remaining));
      // Collect detailed warnings
      if (imp.after.curYear.remaining < 0) {
        curYearNegatives.push({ team: teamName, remaining: imp.after.curYear.remaining });
      }
      const yearsNeg = [];
      ['year2','year3','year4'].forEach(k => {
        const val = imp.after[k].remaining;
        if (val < 0) yearsNeg.push({ year: getLeagueYearLabel(capDisplaySeason, k), remaining: val });
      });
      if (yearsNeg.length) futureNegatives.push({ team: teamName, years: yearsNeg });
      yearKeys.forEach(({ key, label }) => {
        const val = imp.after[key].remaining;
        if (val >= 0 && val < 50) closeList.push({ team: teamName, year: label, remaining: val });
      });
    });
    const isInvalidCurYear = teams.some(teamName => impactsByTeam[teamName].after.curYear.remaining < 0);
    const isFutureYearOverCap = teams.some(teamName => (
      impactsByTeam[teamName].after.year2.remaining < 0 ||
      impactsByTeam[teamName].after.year3.remaining < 0 ||
      impactsByTeam[teamName].after.year4.remaining < 0
    ));
    const isClose = remainders.some(val => val >= 0 && val < 50);

    // Ensure all selected players have destinations and those destinations are valid existing teams (not self)
  const currentTeamsSet = new Set(teams);
  const isTwoTeamLocal = [...currentTeamsSet].length === 2;
  const anyMissing = isTwoTeamLocal ? false : participants.some(p => p.selectedPlayers.some(sp => !sp.toTeam));
    const anyInvalid = participants.some(p => p.selectedPlayers.some(sp => sp.toTeam && (!currentTeamsSet.has(sp.toTeam) || sp.toTeam === p.team)));
    const unassigned = anyMissing || anyInvalid;

    return {
      isValid: !isInvalidCurYear && !isFutureYearOverCap && !unassigned,
      isInvalidCurYear,
      isFutureYearOverCap,
      isClose,
      unassigned,
      impactsByTeam,
      details: {
        curYearNegatives,
        futureNegatives,
        closeList,
      }
    };
  };

  const haveAtLeastTwoTeams = participants.filter(p => p.team).length >= 2;
  const activeTeams = participants.map(p => p.team).filter(Boolean);
  const activeParticipants = participants.filter((p) => p.team);
  const uniqueActiveTeams = [...new Set(activeTeams)];
  const isTwoTeamTrade = uniqueActiveTeams.length === 2;
  const tradeValidation = haveAtLeastTwoTeams ? validateTrade() : null;
  const { teamToIncoming } = buildTeamFlows();
  const showIncomingTradeBar = activeParticipants.length >= 2 && activeParticipants.every((participant) => participant.selectedPlayers.length > 0);
  const currentIncomingMetricKey = INCOMING_BAR_METRICS[incomingMetricIndex] || INCOMING_BAR_METRICS[0];
  const incomingMetricConfig = getIncomingMetricConfig({
    metricKey: currentIncomingMetricKey,
    ktcPerDollar,
    usePositionRatios,
    positionRatios,
    avgKtcByPosition,
    currentSeason,
    participants,
  });
  const incomingBarEntries = uniqueActiveTeams.map((team, index) => {
    const value = incomingMetricConfig.getValue(team);
    return {
      team,
      value,
      formattedValue: formatCompactMetric(value, incomingMetricConfig.type),
      colorClass: TEAM_BAR_COLORS[index % TEAM_BAR_COLORS.length],
    };
  });
  const incomingBarTotal = incomingBarEntries.reduce((sum, entry) => sum + (Number.isFinite(entry.value) ? Math.abs(entry.value) : 0), 0);
  const incomingBarEntriesWithPercent = incomingBarEntries.map((entry) => {
    const percent = incomingBarTotal > 0
      ? ((Math.abs(entry.value) / incomingBarTotal) * 100)
      : (incomingBarEntries.length ? 100 / incomingBarEntries.length : 0);
    return {
      ...entry,
      percentLabel: `${percent.toFixed(1)}%`,
    };
  });

  useEffect(() => {
    if (!incomingMetricAutoplay || !showIncomingTradeBar) return undefined;

    const intervalId = window.setInterval(() => {
      setIncomingMetricIndex((prev) => (prev + 1) % INCOMING_BAR_METRICS.length);
    }, INCOMING_BAR_ROTATE_MS);

    return () => window.clearInterval(intervalId);
  }, [incomingMetricAutoplay, showIncomingTradeBar]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#001A2B] flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-[#FF4B1F] border-t-transparent"></div>
      </div>
    );
  }

  // Reset handler
  const handleReset = () => {
    setParticipants([
      { id: 1, team: '', searchTerm: '', positionFilter: DEFAULT_POSITION_FILTER, sortOption: DEFAULT_SORT_OPTION, selectedPlayers: [] },
      { id: 2, team: '', searchTerm: '', positionFilter: DEFAULT_POSITION_FILTER, sortOption: DEFAULT_SORT_OPTION, selectedPlayers: [] },
    ]);
    setShowSummary(false);
  };

  // Apply handler from import modal
  const handleApplyImport = (importParticipants) => {
    // sanitize
    const cleaned = (importParticipants || [])
      .filter(p => p && p.team)
      .map((p, idx) => ({
        id: idx + 1,
        team: p.team,
        searchTerm: '',
        positionFilter: DEFAULT_POSITION_FILTER,
        sortOption: DEFAULT_SORT_OPTION,
        selectedPlayers: Array.isArray(p.selectedPlayers) ? p.selectedPlayers : [],
      }));
    if (cleaned.length >= 2) {
      const importedAssetCount = cleaned.reduce((sum, participant) => sum + participant.selectedPlayers.length, 0);
      setParticipants(cleaned);
      setShowSummary(false);
      setImportToast({
        title: 'Import applied',
        message: `Rebuilt ${cleaned.length} teams and overwrote the current trade with ${importedAssetCount} imported asset${importedAssetCount === 1 ? '' : 's'}.`,
      });
    }
    setShowImport(false);
  };

  const tradeBannerTone = tradeValidation?.isInvalidCurYear
    ? {
        wrapper: 'border-red-500/40 bg-gradient-to-br from-red-500/20 via-red-500/10 to-black/20',
        badge: 'border-red-400/30 bg-red-500/20 text-red-100',
        icon: 'bg-red-500/25 text-red-200',
        title: 'text-red-100',
        accent: 'text-red-200',
        button: 'bg-red-500 text-white hover:bg-red-400 shadow-[0_10px_30px_rgba(239,68,68,0.28)]',
      }
    : tradeValidation?.isFutureYearOverCap || tradeValidation?.isClose
    ? {
        wrapper: 'border-yellow-500/35 bg-gradient-to-br from-yellow-500/18 via-amber-500/10 to-black/20',
        badge: 'border-yellow-300/30 bg-yellow-500/20 text-yellow-100',
        icon: 'bg-yellow-500/20 text-yellow-100',
        title: 'text-yellow-50',
        accent: 'text-yellow-100',
        button: 'bg-yellow-400 text-slate-950 hover:bg-yellow-300 shadow-[0_10px_30px_rgba(250,204,21,0.24)]',
      }
    : {
        wrapper: 'border-emerald-500/35 bg-gradient-to-br from-emerald-500/18 via-emerald-500/10 to-black/20',
        badge: 'border-emerald-300/30 bg-emerald-500/20 text-emerald-100',
        icon: 'bg-emerald-500/20 text-emerald-100',
        title: 'text-emerald-50',
        accent: 'text-emerald-100',
        button: 'bg-[#FF4B1F] text-white hover:bg-[#ff6a45] shadow-[0_10px_30px_rgba(255,75,31,0.28)]',
      };

  const curYearIssueCount = tradeValidation?.details?.curYearNegatives?.length || 0;
  const futureIssueCount = tradeValidation?.details?.futureNegatives?.length || 0;
  const closeIssueCount = tradeValidation?.details?.closeList?.length || 0;

  const tradeBannerHeading = tradeValidation?.unassigned
    ? 'Assign destinations'
    : tradeValidation?.isInvalidCurYear
    ? 'Over current cap'
    : tradeValidation?.isFutureYearOverCap
    ? 'Future cap warning'
    : tradeValidation?.isClose
    ? 'Cap is tight'
    : 'Trade is valid';

  const tradeBannerSummary = tradeValidation?.unassigned
    ? 'Every asset needs a destination.'
    : tradeValidation?.isInvalidCurYear
    ? `${curYearIssueCount} team${curYearIssueCount === 1 ? '' : 's'} over the current cap.`
    : tradeValidation?.isFutureYearOverCap
    ? `${futureIssueCount} team${futureIssueCount === 1 ? '' : 's'} with future cap issues.`
    : tradeValidation?.isClose
    ? `${closeIssueCount} cap check${closeIssueCount === 1 ? '' : 's'} running close.`
    : 'All teams stay under the cap.';

  const tradeBannerBadges = tradeValidation ? [
    ...(curYearIssueCount ? [{
      label: 'Current',
      value: `${curYearIssueCount} over`,
    }] : []),
    ...(futureIssueCount ? [{
      label: 'Future',
      value: `${futureIssueCount} issue${futureIssueCount === 1 ? '' : 's'}`,
    }] : []),
    ...(closeIssueCount ? [{
      label: 'Close',
      value: `${closeIssueCount} flagged`,
    }] : []),
    ...(!tradeValidation.unassigned && !curYearIssueCount && !futureIssueCount && !closeIssueCount ? [{
      label: 'Status',
      value: 'Clear',
    }] : []),
  ] : [];

  const canShareTrade = Boolean(leagueId)
    && participants.filter((participant) => participant.team).length >= 2
    && participants.some((participant) => participant.selectedPlayers.length > 0);

  const handleShareTrade = async () => {
    if (!canShareTrade || typeof window === 'undefined') return;

    const payload = buildTradeSharePayload({
      participants,
      leagueId,
      currentSeason,
      showSummary,
    });
    const encodedPayload = encodeTradeSharePayload(payload);

    if (!encodedPayload) {
      setShareStatus({ tone: 'error', message: 'Could not generate a shareable trade link.' });
      return;
    }

    const shareUrl = `${window.location.origin}/trade/share?s=${encodedPayload}`;

    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        setShareStatus({ tone: 'success', message: 'Share link copied to clipboard.' });
        return;
      }

      setShareStatus({ tone: 'warning', message: shareUrl });
    } catch {
      setShareStatus({ tone: 'warning', message: shareUrl });
    }
  };

  return (
    <main className={`min-h-screen bg-[#001A2B] text-white ${showIncomingTradeBar ? 'pb-64 md:pb-56' : ''}`}>
      <AnimatePresence>
        {importToast && (
          <motion.div
            initial={{ opacity: 0, y: -18, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.98 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="pointer-events-none fixed right-4 top-4 z-[70] w-[min(26rem,calc(100vw-2rem))]"
          >
            <div className="overflow-hidden rounded-2xl border border-emerald-400/25 bg-[#05281d]/95 shadow-[0_18px_42px_rgba(0,0,0,0.35)] backdrop-blur">
              <div className="flex items-start gap-3 px-4 py-3.5">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-emerald-300/25 bg-emerald-500/15 text-emerald-100">
                  <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="m4.5 10 3.5 3.5L15.5 6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-emerald-50">{importToast.title}</div>
                  <div className="mt-1 text-sm leading-5 text-emerald-100/85">{importToast.message}</div>
                </div>
              </div>
              <div className="h-1 w-full bg-white/5">
                <motion.div
                  className="h-full bg-gradient-to-r from-emerald-300 via-emerald-400 to-emerald-200"
                  initial={{ width: '100%' }}
                  animate={{ width: 0 }}
                  transition={{ duration: 3.2, ease: 'linear' }}
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="border-b border-white/10 bg-black/30 p-4 sm:p-6">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between">
          <div className="flex items-center gap-4 mb-4 md:mb-0">
            <img 
              src="/logo.png" 
              className="h-16 w-16 transition-transform hover:scale-105"
            />
            <h1 className="text-3xl font-bold text-[#FF4B1F]">Trade Calculator</h1>
          </div>
          <div className="flex items-start gap-5">
            <div className="flex flex-col items-center gap-2">
              <button
                onClick={() => setShowImport(true)}
                className="flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white transition-colors hover:bg-white/20"
                title="Import Sleeper Screenshot"
                aria-label="Import Sleeper Screenshot"
                type="button"
              >
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3v10" />
                  <path d="m8 9 4 4 4-4" />
                  <path d="M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />
                </svg>
              </button>
              <span className="text-xs font-medium text-white/80">Import</span>
            </div>

            <div className="flex flex-col items-center gap-2">
              <button
                onClick={handleShareTrade}
                disabled={!canShareTrade}
                className={`flex h-12 w-12 items-center justify-center rounded-full border transition-colors ${canShareTrade ? 'border-white/20 bg-white/10 text-white hover:bg-white/20' : 'cursor-not-allowed border-white/10 bg-white/5 text-white/35'}`}
                title="Copy Share Link"
                aria-label="Copy Share Link"
                type="button"
              >
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.9 5.02" />
                  <path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 1 0 7.07 7.07l1.19-1.19" />
                </svg>
              </button>
              <span className={`text-xs font-medium ${canShareTrade ? 'text-white/80' : 'text-white/35'}`}>Share</span>
            </div>

            <div className="flex flex-col items-center gap-2">
              <button
                onClick={handleReset}
                className="flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white transition-colors hover:bg-[#FF4B1F]/80 hover:text-white"
                title="Reset Trade"
                aria-label="Reset Trade"
                type="button"
              >
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 12a9 9 0 1 0 3-6.71" />
                  <path d="M3 4v5h5" />
                </svg>
              </button>
              <span className="text-xs font-medium text-white/80">Reset</span>
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-7xl p-3 sm:p-6">
        {shareMode && (
          <div className="mb-4 rounded-2xl border border-sky-400/25 bg-sky-500/10 px-4 py-3 text-sm text-sky-100">
            <div className="font-semibold">Shared trade link</div>
            <div className="mt-1 text-sky-100/80">This public calculator rebuilds shared trades from current live league data.</div>
          </div>
        )}

        {shareStatus && (
          <div className={`mb-4 rounded-2xl border px-4 py-3 text-sm ${shareStatus.tone === 'success' ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-100' : shareStatus.tone === 'error' ? 'border-red-400/25 bg-red-500/10 text-red-100' : 'border-amber-400/25 bg-amber-500/10 text-amber-100'}`}>
            {shareStatus.message}
          </div>
        )}

        {shareWarnings.length > 0 && (
          <div className="mb-4 rounded-2xl border border-amber-400/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
            <div className="font-semibold">Some shared assets could not be rebuilt.</div>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-amber-100/85">
              {shareWarnings.map((warning, index) => (
                <li key={`${warning.message}-${index}`}>{warning.message}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Ratio Debug Controls */}
        <div className="mb-4 flex items-center justify-between">
          <div className="text-white/60 text-xs">Ratio: {ktcPerDollar != null ? ktcPerDollar.toFixed(6) : 'n/a'}</div>
          <button
            onClick={() => setShowRatioDebug(v => !v)}
            className="px-3 py-1.5 bg-white/10 border border-white/20 rounded text-white hover:bg-white/20 text-xs"
          >
            {showRatioDebug ? 'Hide Ratio Debug' : 'Show Ratio Debug'}
          </button>
        </div>
        {/* Toggle for using position-specific ratios */}
        <div className="mb-4 flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-white/80">
            <input
              type="checkbox"
              checked={usePositionRatios}
              onChange={(e) => setUsePositionRatios(e.target.checked)}
            />
            Use position-specific ratios for Year 1 BV
          </label>
          {usePositionRatios && (
            <span className="text-[10px] text-white/60">Uses ratio by player position (e.g., QB/RB/WR/TE). Falls back to global ratio if position is missing.</span>
          )}
        </div>
        {showRatioDebug && (
          <div className="mb-6 p-4 rounded-lg bg-black/30 border border-white/10">
            <div className="font-bold text-[#FF4B1F] mb-2">KTC-to-Salary Ratio Debug</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <div className="bg-black/20 border border-white/10 rounded p-2">
                <div className="text-white/70">Active Contracts</div>
                <div className="text-white font-semibold">{ratioDebug.activeCount}</div>
              </div>
              <div className="bg-black/20 border border-white/10 rounded p-2">
                <div className="text-white/70">Total Active Salary ({getLeagueYearLabel(capDisplaySeason, 'curYear')})</div>
                <div className="text-white font-semibold">${ratioDebug.totalActiveSalary.toFixed(1)}</div>
              </div>
              <div className="bg-black/20 border border-white/10 rounded p-2">
                <div className="text-white/70">Total Active KTC</div>
                <div className="text-white font-semibold">{Math.round(ratioDebug.totalActiveKtc)}</div>
              </div>
              <div className="bg-black/20 border border-white/10 rounded p-2">
                <div className="text-white/70">Ratio (KTC per $1)</div>
                <div className="text-white font-semibold">{ktcPerDollar != null ? ktcPerDollar.toFixed(6) : '-'}</div>
              </div>
            </div>
            <div className="mt-2 text-xs text-white/70">
              Global Avg KTC per player: {ratioDebug.activeCount > 0 ? Math.round(ratioDebug.totalActiveKtc / ratioDebug.activeCount) : 0}
            </div>
            {/* Position ratios table */}
            <div className="mt-3 text-xs text-white/70">Position metrics (Ratio & Avg KTC):</div>
            <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-2">
              {Object.keys(positionRatios).sort().map((pos) => (
                <div key={pos} className="bg-black/20 border border-white/10 rounded p-2">
                  <div className="flex items-center justify-between">
                    <div className="text-white/80 font-semibold">{pos}</div>
                    <div className="text-white text-[11px]">{positionRatios[pos] != null ? positionRatios[pos].toFixed(6) : '-'}</div>
                  </div>
                  <div className="mt-1 text-white/60 text-[11px]">AvgKTC: {Math.round((avgKtcByPosition && avgKtcByPosition[pos]) ? avgKtcByPosition[pos] : 0)}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 text-xs text-white/70">Sample rows (first 10):</div>
            <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2">
              {ratioDebug.sample.map((s, i) => (
                <div key={i} className="bg-black/20 border border-white/10 rounded p-2 flex items-center justify-between">
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-white truncate">{s.playerName}</div>
                    <div className="text-white/60 text-xs truncate">{s.team}</div>
                  </div>
                    <div className="text-white text-xs">{getLeagueYearLabel(capDisplaySeason, 'curYear')}: ${s.curYear.toFixed(1)}</div>
                  <div className="text-white text-xs ml-3">KTC: {Math.round(s.ktcValue)}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 text-xs text-white/60">
              Formula: Ratio = (Σ Active KTC) / (Σ Active {getLeagueYearLabel(capDisplaySeason, 'curYear')} Salary). Year 1 BV = KTC + Salary × (−Ratio) + AvgKTC(pos).
            </div>
          </div>
        )}
        {tradeValidation && haveAtLeastTwoTeams && (
          <div className={`mb-6 overflow-hidden rounded-2xl border p-5 shadow-[0_20px_60px_rgba(0,0,0,0.25)] ${tradeBannerTone.wrapper}`}>
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div className="flex min-w-0 gap-4">
                <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-xl font-bold ${tradeBannerTone.icon}`}>
                  {tradeValidation.unassigned ? '!' : tradeValidation.isInvalidCurYear ? '×' : tradeValidation.isFutureYearOverCap || tradeValidation.isClose ? '!' : '✓'}
                </div>

                <div className="min-w-0">
                  <div className={`inline-flex rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] ${tradeBannerTone.badge}`}>
                    Trade Status
                  </div>
                  <h3 className={`mt-3 text-xl font-bold ${tradeBannerTone.title}`}>{tradeBannerHeading}</h3>
                  <p className="mt-1 text-sm text-white/75">{tradeBannerSummary}</p>

                  {tradeBannerBadges.length > 0 && (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {tradeBannerBadges.map((item, index) => (
                        <div key={`${item.label}-${item.value}-${index}`} className="rounded-full border border-white/10 bg-black/25 px-3 py-1.5 text-xs text-white/85">
                          <span className="font-semibold text-white/70">{item.label}</span>
                          <span className={`ml-2 font-semibold ${tradeBannerTone.accent}`}>{item.value}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 flex-col items-stretch gap-2 lg:min-w-[220px]">
                <button
                  disabled={tradeValidation.unassigned}
                  onClick={() => setShowSummary(true)}
                  className={`rounded-xl px-5 py-3 text-base font-bold transition-all ${tradeValidation.unassigned ? 'cursor-not-allowed border border-white/10 bg-white/5 text-white/35' : tradeBannerTone.button}`}
                >
                  {tradeValidation.unassigned ? 'Assign Teams First' : 'Open Trade Summary'}
                </button>
                <div className="text-center text-xs text-white/55">
                  {tradeValidation.unassigned ? 'Destinations are required before the summary can open.' : 'Review cap impact, incoming values, draft picks, and roster fit.'}
                </div>
              </div>
            </div>
          </div>
        )}

        {showSummary && tradeValidation && (
          <TradeSummary
            participants={participants}
            impactsByTeam={tradeValidation.impactsByTeam}
            onClose={() => setShowSummary(false)}
            teamAvatars={teamAvatars}
            salaryKtcRatio={ktcPerDollar}
            positionRatios={positionRatios}
            usePositionRatios={usePositionRatios}
            avgKtcByPosition={avgKtcByPosition}
            currentSeason={currentSeason}
            capDisplaySeason={capDisplaySeason}
          />
        )}

        <div className="flex items-center justify-between mb-4">
          <div className="text-white/70 text-sm">Teams in trade: {participants.filter(p => p.team).length}</div>
          <button
            onClick={addParticipant}
            className="px-3 py-1.5 bg-white/10 border border-white/20 rounded text-white hover:bg-white/20"
          >
            + Add Team
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:gap-6 xl:grid-cols-2">
          {participants.map((p, idx) => {
            const filtered = getFilteredPlayers(p);
            const teamOptions = participants.map(pp => pp.team).filter(Boolean);
            const impact = p.team && tradeValidation ? tradeValidation.impactsByTeam?.[p.team] : null;
            return (
              <TeamSection
                key={p.id}
                label={`Team ${idx + 1}`}
                participant={{ ...p, currentSeason: capDisplaySeason }}
                setTeam={(team) => setParticipantTeam(p.id, team)}
                setSearchTerm={(term) => setParticipantSearch(p.id, term)}
                setPositionFilter={(position) => setParticipantPositionFilter(p.id, position)}
                setSortOption={(sortOption) => setParticipantSortOption(p.id, sortOption)}
                filteredPlayers={filtered}
                addPlayer={(player) => addPlayerToParticipant(p.id, player)}
                removePlayer={(playerId) => removePlayerFromParticipant(p.id, playerId)}
                updateDestination={(playerId, toTeam) => updatePlayerDestination(p.id, playerId, toTeam)}
                uniqueTeams={uniqueTeams
                  .filter(t => !participants.some(pp => pp.id !== p.id && pp.team === t))
                  .slice()
                  .sort((a, b) => a.localeCompare(b))}
                availablePositions={availablePositions}
                teamOptions={teamOptions}
                impact={impact}
                teamAvatars={teamAvatars}
                canRemove={participants.length > 2}
                onRemove={() => removeParticipant(p.id)}
                canBrowseAssets={haveAtLeastTwoTeams}
                hideDestination={isTwoTeamTrade}
                ktcPerDollar={ktcPerDollar}
                usePositionRatios={usePositionRatios}
                positionRatios={positionRatios}
                avgKtcByPosition={avgKtcByPosition}
              />
            );
          })}
        </div>
      </div>
      <SleeperImportModal
        isOpen={showImport}
        onClose={() => setShowImport(false)}
        onApply={handleApplyImport}
        allPlayers={players}
        teamOptions={uniqueTeams}
        teamAvatars={teamAvatars}
      />
      {showIncomingTradeBar && (
        <IncomingTradeBar
          entries={incomingBarEntriesWithPercent}
          metricConfig={incomingMetricConfig}
          autoplay={incomingMetricAutoplay}
          onToggleAutoplay={() => setIncomingMetricAutoplay((prev) => !prev)}
          onNextMetric={() => setIncomingMetricIndex((prev) => (prev + 1) % INCOMING_BAR_METRICS.length)}
        />
      )}
    </main>
  );
}

export default function Trade() {
  return <TradePage />;
}

// --- Add this CSS file in your project (src/app/trade/playerCardAnimations.css) ---
// .player-card-pop-enter {
//   opacity: 0;
//   transform: scale(0.95);
// }
// .player-card-pop-enter-active {
//   opacity: 1;
//   transform: scale(1.05);
//   transition: opacity 0.3s, transform 0.3s;
// }
// .player-card-pop-exit {
//   opacity: 1;
// }
// .player-card-pop-exit-active {
//   opacity: 0;
//   transition: opacity 0.3s;
// }
// -------------------------------------------------------------------------------