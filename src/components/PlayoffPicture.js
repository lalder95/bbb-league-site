'use client';

import React from 'react';

function Avatar({ team }) {
  return (
    <div className="w-7 h-7 rounded-full bg-white/10 overflow-hidden flex items-center justify-center border border-[#FF4B1F] shrink-0">
      {team.avatar ? (
        <img src={`https://sleepercdn.com/avatars/${team.avatar}`} alt={team.teamName} className="w-full h-full object-cover" />
      ) : (
        <span className="text-sm font-bold text-[#FF4B1F]">{team.teamName?.charAt(0) || 'T'}</span>
      )}
    </div>
  );
}

function Badge({ children, className }) {
  return (
    <span className={`text-[10px] md:text-xs font-bold uppercase tracking-wide rounded px-1.5 py-0.5 whitespace-nowrap ${className}`}>
      {children}
    </span>
  );
}

function StatusBadges({ team }) {
  return (
    <div className="flex flex-wrap gap-1 justify-end">
      {team.clinchedBye && <Badge className="bg-yellow-400/20 text-yellow-300">Bye</Badge>}
      {team.clinchedDivision && <Badge className="bg-[#FF4B1F]/25 text-[#FF4B1F]">Division</Badge>}
      {team.clinchedPlayoff && <Badge className="bg-green-500/20 text-green-300">Clinched</Badge>}
      {team.eliminated && <Badge className="bg-red-500/20 text-red-300">Eliminated</Badge>}
    </div>
  );
}

function recordLabel(team) {
  return `${team.wins}-${team.losses}${team.ties ? `-${team.ties}` : ''}`;
}

function TeamRow({ team, lead, showMax }) {
  return (
    <div className="flex items-center gap-2 bg-black/20 border border-white/10 rounded-lg px-3 py-2">
      <span className="w-6 text-center font-bold text-white/80">{lead}</span>
      <Avatar team={team} />
      <div className="min-w-0 flex-1">
        <div className="font-bold truncate">{team.teamName}</div>
        <div className="text-xs text-white/60">
          {recordLabel(team)} · {team.divisionName}
          {team.seed && team.isDivisionWinner ? ' · Div. leader' : ''}
          {showMax ? ` · Max ${team.maxWins} W` : ''}
        </div>
      </div>
      <StatusBadges team={team} />
    </div>
  );
}

export default function PlayoffPicture({ picture }) {
  if (!picture) return null;
  const { seeds, hunt, eliminated, weeksRemaining, seasonOver, exact } = picture;

  return (
    <div className="mt-8">
      <h3 className="text-xl font-bold border-b border-[#FF4B1F] pb-2 text-[#FF4B1F] mb-2">Playoff Picture</h3>
      <p className="text-xs text-white/60 mb-4">
        {seasonOver ? 'Regular season complete.' : `${weeksRemaining} regular-season week${weeksRemaining === 1 ? '' : 's'} remaining.`}{' '}
        Seeds 1-3 are division leaders; seeds 4-6 are the best remaining records. Top 2 seeds get a bye.
        {!exact && ' Clinch/elimination status is conservative until fewer weeks remain.'}
      </p>

      <h4 className="text-sm font-semibold text-white/80 mb-2">{seasonOver ? 'Playoff Field' : 'Current Playoff Seeds'}</h4>
      <div className="space-y-2 mb-4">
        {seeds.map((team) => (
          <TeamRow key={team.rosterId} team={team} lead={team.seed} />
        ))}
      </div>

      {hunt.length > 0 && (
        <>
          <h4 className="text-sm font-semibold text-white/80 mb-2">In the Hunt</h4>
          <div className="space-y-2 mb-4">
            {hunt.map((team) => (
              <TeamRow key={team.rosterId} team={team} lead="•" showMax />
            ))}
          </div>
        </>
      )}

      {eliminated.length > 0 && (
        <>
          <h4 className="text-sm font-semibold text-white/80 mb-2">Eliminated</h4>
          <div className="space-y-2">
            {eliminated.map((team) => (
              <TeamRow key={team.rosterId} team={team} lead="×" />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
