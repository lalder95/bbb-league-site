'use client';

import { useEffect, useState } from 'react';

function toMilliseconds(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

function formatSinceLastTrade(lastTradeMs) {
  if (!lastTradeMs) return 'No trades yet this season';

  const diffMs = Math.max(0, Date.now() - lastTradeMs);
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h since last trade`;
  if (hours > 0) return `${hours}h ${minutes}m since last trade`;
  return `${minutes}m since last trade`;
}

function getLastTradeMs(trades) {
  return trades.reduce((latest, trade) => {
    const createdAt = toMilliseconds(trade?.created);
    return createdAt && (!latest || createdAt > latest) ? createdAt : latest;
  }, null);
}

export default function FooterTradeCounter({ season, initialCount, initialLastTradeMs }) {
  const [tradeCounter, setTradeCounter] = useState({
    count: initialCount,
    lastTradeMs: initialLastTradeMs,
  });

  useEffect(() => {
    let cancelled = false;

    async function refreshTradeCounter() {
      try {
        const response = await fetch(`/api/history/trades?season=${encodeURIComponent(season)}`, {
          cache: 'no-store',
        });
        if (!response.ok) return;

        const payload = await response.json();
        const trades = Array.isArray(payload?.trades) ? payload.trades : [];
        if (!cancelled) {
          setTradeCounter({
            count: trades.length,
            lastTradeMs: getLastTradeMs(trades),
          });
        }
      } catch {
        // Keep the last known counter values when a background refresh fails.
      }
    }

    refreshTradeCounter();
    const intervalId = window.setInterval(refreshTradeCounter, 60 * 1000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [season]);

  return (
    <div className="inline-flex min-w-[150px] flex-col items-center rounded-md border border-[#223] bg-[rgba(0,0,0,0.2)] px-3 py-2 text-center">
      <div className="text-[0.65rem] leading-tight text-[#888]">{season} Season</div>
      <div className="mt-1 text-2xl font-semibold leading-none text-[#f2f2f2]">{tradeCounter.count} Trades</div>
      <div className="mt-1 text-[0.65rem] leading-tight text-[#888]">{formatSinceLastTrade(tradeCounter.lastTradeMs)}</div>
    </div>
  );
}