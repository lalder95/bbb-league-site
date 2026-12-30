'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowRight, CalendarDays, Check, Layers3, Minus, Plus, RotateCcw } from 'lucide-react';
import { getAccelerationFee } from '@/lib/salary-cap-calculator';

const round1 = (n) => Math.round((n + Number.EPSILON) * 10) / 10;

function formatMoney(value) {
  const number = Number(value) || 0;
  return `$${number.toFixed(number % 1 ? 1 : 0)}`;
}

function Stepper({ season, value, floor, max, active, off, onAdjust }) {
  return (
    <div className="flex items-center justify-center gap-2">
      <div className={`flex items-center overflow-hidden rounded-lg border ${active ? 'border-orange-400' : 'border-slate-600'} bg-[#091a23]`}>
        <button aria-label={`Decrease ${season} acceleration`} disabled={off || value <= floor} onClick={() => onAdjust(value - 0.1)} className="bg-white/10 p-3 disabled:opacity-30 md:p-2"><Minus size={17} /></button>
        <span className="min-w-[64px] px-2 text-center text-lg font-black">{formatMoney(value)}</span>
        <button aria-label={`Increase ${season} acceleration`} disabled={off || value >= max} onClick={() => onAdjust(value + 0.1)} className="bg-white/10 p-3 disabled:opacity-30 md:p-2"><Plus size={17} /></button>
      </div>
      <button disabled={off || value >= max} onClick={() => onAdjust(max)} className="rounded-lg border border-orange-400 px-3 py-3 text-sm font-bold text-orange-300 disabled:border-slate-600 disabled:text-slate-500 md:px-2 md:py-2">Max</button>
    </div>
  );
}

export default function DeadCapAccelerationPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [payload, setPayload] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [adminTeam, setAdminTeam] = useState('');
  const [overrideWindow, setOverrideWindow] = useState(false);

  useEffect(() => {
    if (status === 'unauthenticated') router.replace('/login');
  }, [status, router]);

  async function load(team) {
    setLoading(true);
    setError('');
    try {
      const query = team ? `?team=${encodeURIComponent(team)}` : '';
      const response = await fetch(`/api/dead-cap-acceleration${query}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load dead cap acceleration');
      setPayload(data);

      const nextDrafts = {};
      Object.values(data.targets || {}).forEach((target) => {
        nextDrafts[target.season] = String(round1((Number(target.priorAmount) || 0) + (Number(target.currentAmount) || 0)));
      });
      setDrafts(nextDrafts);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (status === 'authenticated') load();
  }, [status]);

  const targets = useMemo(() => Object.values(payload?.targets || {}).sort((a, b) => a.season - b.season), [payload]);
  const isAdmin = session?.user?.role === 'admin';
  const windowClosed = Boolean(payload?.electionLock?.locked);
  const overrideActive = isAdmin && overrideWindow;
  const locked = windowClosed && !overrideActive;
  const disabled = locked || saving || loading;
  const year = Number(payload?.electionSeason);
  const round = round1;
  // Earlier-year elections are a locked floor; only the increase made this year is charged.
  const prior = (target) => Number(target.priorAmount || 0);
  const savedAmount = (target) => round(prior(target) + Number(target.currentAmount || 0));
  const amount = (target) => Number(drafts[target.season] || 0);
  const increment = (target) => round(Math.max(0, amount(target) - prior(target)));
  const changed = targets.filter(t => amount(t) !== savedAmount(t));
  const principal = round(targets.reduce((sum, t) => sum + increment(t), 0));
  const penalty = round(targets.reduce((sum, t) => sum + getAccelerationFee(increment(t)), 0));
  const debit = round(principal + penalty);
  const current = round(Number(payload?.teamDeadCap?.curYear || 0) - Number(payload?.priorCredit || 0));
  const impact = [{ year, before: current, after: round(current + debit) }, ...targets.map(t => ({ year: t.season, before: round(Number(t.deadCap || 0) - prior(t)), after: round(Math.max(0, Number(t.deadCap || 0) - amount(t))) }))];
  const currentRemainingCap = round(Number(payload?.currentCap ?? 300));
  const projectedRemainingCap = round(currentRemainingCap - debit);

  function adjust(target, value) {
    setDrafts(previous => ({ ...previous, [target.season]: String(Math.min(Number(target.eligibleAmount || 0), Math.max(prior(target), round(value)))) }));
  }

  async function saveAll() {
    if (disabled || !changed.length) return;
    setSaving(true); setError(''); setMessage('');
    const team = isAdmin && adminTeam ? adminTeam : payload?.team;
    const completed = [];
    try {
      if (!team) throw new Error('Unable to determine team');
      // Release existing charges first, then apply increases. Existing API saves one year per request.
      const ordered = [...changed].sort((a,b) => (amount(a)-savedAmount(a)) - (amount(b)-savedAmount(b)));
      for (const target of ordered) {
        const response = await fetch('/api/dead-cap-acceleration', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ team, targetSeason: target.season, totalAmount: amount(target), overrideWindow: overrideActive }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `Unable to save ${target.season}`);
        completed.push(target.season);
      }
      await load(team);
      setMessage('Payoff plan saved.');
    } catch (caught) {
      if (completed.length) await load(team);
      setError(`${caught.message}${completed.length ? ` — Years ${completed.join(', ')} were saved. Review the refreshed plan before retrying.` : ''}`);
    } finally { setSaving(false); }
  }

  function resetChanges() {
    setDrafts(Object.fromEntries(targets.map(t => [t.season, String(savedAmount(t))])));
    setError(''); setMessage('');
  }

  if (status !== 'authenticated') return null;
  const panel = 'rounded-xl border border-[#304955] bg-gradient-to-b from-[#10242e] to-[#05151e]';
  return (
    <main className="mx-auto max-w-[1560px] rounded-2xl bg-[#04131c] p-3 text-white sm:p-6">
      <header className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-4 text-xs font-black uppercase tracking-[.32em] text-slate-200">Budget Blitz Bowl <span className="h-px flex-1 bg-[#ff771a]" /></div>
          <h1 className="mt-2 text-3xl font-black italic tracking-tight sm:text-5xl">Dead Cap <span className="text-[#ff781b]">Acceleration</span></h1>
        </div>
        <div className="flex items-center gap-2 rounded-full border-2 border-[#ff941c] bg-[#291e17] px-4 py-2 font-bold"><CalendarDays className="text-[#ff941c]" size={22}/>{locked ? 'Elections closed' : overrideActive && windowClosed ? 'Admin override' : 'Open April-August'}</div>
      </header>
      {error && <div role="alert" className="mb-4 rounded-lg border border-red-500/50 bg-red-950/40 p-3 text-red-200">{error}</div>}
      {message && <div role="status" className="mb-4 rounded-lg border border-teal-500/50 bg-teal-950/40 p-3 text-teal-200">{message}</div>}
      {loading ? <div className={panel + ' p-10 text-center'}>Loading dead cap data…</div> : !payload ? <button onClick={() => load(adminTeam)} className="rounded-lg bg-orange-600 px-4 py-2">Retry loading</button> : <>
        {isAdmin && <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3"><div className="flex items-center gap-3"><label htmlFor="admin-team" className="text-sm text-slate-300">Admin team</label><select id="admin-team" disabled={saving} value={adminTeam} onChange={e => {setAdminTeam(e.target.value); load(e.target.value);}} className="min-w-0 max-w-full rounded-lg border border-slate-600 bg-[#10242e] p-2"> <option value="">Selected team</option>{(payload.allTeamNames || []).map(team => <option key={team}>{team}</option>)}</select></div><label htmlFor="override-window" className="flex cursor-pointer items-center gap-2 text-sm text-slate-300"><input id="override-window" type="checkbox" checked={overrideWindow} disabled={saving} onChange={e => setOverrideWindow(e.target.checked)} className="h-4 w-4 accent-[#ff781b]"/>Override April-August window{windowClosed ? <span className="text-xs text-amber-300">(window is currently closed)</span> : null}</label></div>}
        <div className="grid gap-5 xl:grid-cols-[minmax(0,2.05fr)_minmax(300px,1fr)] xl:items-stretch">
          <div className="min-w-0 space-y-5">
            <section className={panel + ' p-4'}>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                <div className="shrink-0 border-b-2 border-[#ff781b] pb-3 text-lg font-bold italic leading-tight sm:w-[145px] sm:border-b-0 sm:border-r-2 sm:pb-0 sm:pr-4 sm:text-xl">Move future obligations into {year}</div>
                <div className="relative min-w-0 flex-1 pt-12">
                  <svg className="absolute inset-x-0 top-0 h-16 w-full" viewBox="0 0 400 64" preserveAspectRatio="none" aria-hidden="true">
                    <defs><marker id="payoff-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6Z" fill="#ff8b20"/></marker></defs>
                    {targets.map((t,i) => increment(t)>0 && <path key={t.season} d={`M ${50+(i+1)*100} 55 Q ${50+(i+1)*100} ${-35-i*12} 50 47`} fill="none" stroke="#ff8b20" strokeWidth="3" markerEnd="url(#payoff-arrow)"/>)}
                  </svg>
                  {principal>0 && <span className="absolute left-[25%] top-0 z-10 rounded-full bg-[#f45b0a] px-3 py-1 font-black">{formatMoney(principal)}</span>}
                  <div className="relative grid grid-cols-4 items-center gap-1.5 sm:gap-3 before:absolute before:left-[10%] before:right-[10%] before:top-1/2 before:h-px before:bg-slate-400">
                    {impact.map((r,i) => <div key={r.year} className={`relative rounded-xl border-2 px-0.5 py-2.5 text-center sm:px-1 sm:py-3 ${i===0?'border-[#ff9c28] bg-gradient-to-b from-[#6a3915] to-[#362115] shadow-[0_0_24px_#ff790044]':r.before!==r.after?'border-[#4ad5dc] bg-[#103740]':'border-[#59707b] bg-[#10242e]'}`}><div className="text-xs font-bold sm:text-base">{r.year}</div><div className="text-sm font-black tabular-nums sm:text-2xl">{formatMoney(r.after)}</div></div>)}
                  </div>
                </div>
              </div>
            </section>
            <section className="space-y-3 md:hidden" aria-label="Acceleration elections">
              {targets.map(t => {
                const a = amount(t); const max = Number(t.eligibleAmount || 0); const floor = prior(t); const active = increment(t)>0; const off = disabled || max<=0;
                return <div key={t.season} className={`rounded-xl border p-4 ${active?'border-[#ff781b]/60 bg-gradient-to-br from-[#603517] to-[#30241d]':'border-[#304955] bg-[#091a23]'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-2xl font-black italic">{t.season}</div>
                      {floor>0 && <div className="text-[11px] text-slate-400">{formatMoney(floor)} locked</div>}
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Eligible (limit)</div>
                      <div className="text-sm font-bold text-slate-200">{Math.round(t.percent*100)}% / {formatMoney(max)}</div>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-center tabular-nums">
                    <div className="rounded-lg bg-black/25 px-2 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Current obligation</div>
                      <div className="mt-1 text-lg font-black">{formatMoney(round(Number(t.deadCap||0)-floor))}</div>
                    </div>
                    <div className="rounded-lg bg-black/25 px-2 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Remaining after</div>
                      <div className={`mt-1 text-lg font-black ${active?'text-[#59e5d8]':'text-slate-200'}`}>{formatMoney(Math.max(0,round(Number(t.deadCap||0)-a)))}</div>
                    </div>
                  </div>
                  <div className="mt-3">
                    <div className="mb-1.5 text-center text-[10px] font-bold uppercase tracking-wide text-slate-400">Pay early (accelerate)</div>
                    <Stepper season={t.season} value={a} floor={floor} max={max} active={active} off={off} onAdjust={(v)=>adjust(t,v)} />
                  </div>
                </div>;
              })}
            </section>
            <section className={panel + ' hidden overflow-hidden md:block'}>
              <table className="w-full border-collapse text-center tabular-nums">
                <thead className="bg-[#142832] text-xs font-bold uppercase tracking-wide"><tr>{['Season','Current obligation','Eligible (limit)','Pay early (accelerate)','Remaining after election'].map(label => <th key={label} className="px-3 py-4">{label}</th>)}</tr></thead>
                <tbody>{targets.map(t => {
                  const a = amount(t); const max = Number(t.eligibleAmount || 0); const floor = prior(t); const active = increment(t)>0; const off = disabled || max<=0;
                  return <tr key={t.season} className={`border-t border-[#304955] ${active?'bg-gradient-to-r from-[#603517] to-[#30241d]':'bg-[#091a23]'}`}>
                    <th scope="row" className={`px-3 py-5 text-xl font-black italic ${active?'border-l-4 border-[#ff781b]':''}`}>{t.season}{floor>0 && <div className="mt-1 text-[10px] font-semibold not-italic text-slate-400">{formatMoney(floor)} locked</div>}</th>
                    <td className="px-2 text-lg font-bold">{formatMoney(round(Number(t.deadCap||0)-floor))}</td>
                    <td className="px-2 text-sm text-slate-300">{Math.round(t.percent*100)}% / {formatMoney(max)}</td>
                    <td className="px-2"><Stepper season={t.season} value={a} floor={floor} max={max} active={active} off={off} onAdjust={(v)=>adjust(t,v)} /></td>
                    <td className={`px-3 text-xl font-black ${active?'text-[#59e5d8]':'text-slate-300'}`}>{formatMoney(Math.max(0,round(Number(t.deadCap||0)-a)))}</td>
                  </tr>;
                })}</tbody>
              </table>
            </section>
            <section className={panel+' flex flex-col gap-4 p-4 sm:flex-row sm:items-center'}>
              <h2 className="shrink-0 border-l-4 border-[#ff781b] pl-3 text-xl font-black uppercase sm:w-[150px]">Dead Cap Impact</h2>
              <div className="min-w-0 flex-1 overflow-hidden rounded-xl border border-[#304955]">
                <table className="w-full text-center tabular-nums"><thead className="bg-[#142832] text-xs uppercase"><tr><th className="p-3">Season</th><th>Before</th><th></th><th className="text-orange-400">After</th></tr></thead><tbody>
                  {impact.filter((r,i)=>i===0 || r.before!==0 || r.after!==0).map((r,i)=><tr key={r.year} className="border-t border-[#304955]"><th className="p-3 text-lg font-black italic">{r.year}</th><td><span className="inline-block min-w-[64px] rounded-md border border-[#536974] bg-[#20343d] px-2 py-1 font-bold sm:min-w-[75px] sm:px-3">{formatMoney(r.before)}</span></td><td><ArrowRight size={18} className="mx-auto"/></td><td><span className={`inline-block min-w-[64px] rounded-md border px-2 py-1 font-black sm:min-w-[75px] sm:px-3 ${i===0?'border-orange-400 bg-[#533016] text-white':'border-teal-400 bg-[#10413f] text-teal-200'}`}>{formatMoney(r.after)}</span></td></tr>)}
                </tbody></table>
              </div>
            </section>
          </div>
          <aside className="flex flex-col rounded-xl border-2 border-[#ff781b] bg-[radial-gradient(ellipse_at_top_left,#472818_0%,#101e24_38%,#04131c_75%)] p-5 sm:p-7">
            <h2 className="flex items-center gap-3 text-2xl font-black sm:text-3xl"><Layers3 size={32} className="shrink-0 text-[#ff8b20]"/>Your Payoff Plan</h2>
            <div className="mt-6 space-y-4 border-y border-slate-500/70 py-6 text-lg"><div className="flex justify-between gap-3"><span>Future debt removed</span><strong className="tabular-nums">{formatMoney(principal)}</strong></div><div className="flex justify-between gap-3"><span>Early payoff fee (10%)</span><strong className="tabular-nums">{formatMoney(penalty)}</strong></div></div>
            <div className="flex flex-1 flex-col justify-center py-8 text-center"><h3 className="text-2xl font-black italic">{year} Cap Charge</h3><div className="mt-3 text-6xl font-black italic tracking-tight text-[#ff781b] tabular-nums sm:text-8xl">{formatMoney(debit)}</div></div>
            <div className="mt-5 rounded-xl border border-slate-500/70 bg-[#091a23] p-4 text-center">
              <div className="text-xs font-black uppercase tracking-wide text-slate-400">Remaining {year} Cap Space</div>
              <div className={`mt-1 text-4xl font-black italic tabular-nums ${projectedRemainingCap < 0 ? 'text-red-400' : 'text-[#65d9cf]'}`}>{formatMoney(projectedRemainingCap)}</div>
              <div className="mt-1 text-xs text-slate-400">{formatMoney(currentRemainingCap)} available now • -{formatMoney(debit)} with election</div>
            </div>
            <button disabled={disabled || !changed.length} onClick={saveAll} className="flex w-full items-center justify-center gap-3 rounded-xl border border-orange-300 bg-gradient-to-b from-[#ff921f] to-[#e94700] px-4 py-4 text-xl font-black shadow-lg disabled:opacity-40"><Check size={25}/>{saving?'Saving…':'Apply Election'}</button>
            <button disabled={disabled || !changed.length} onClick={resetChanges} className="mt-3 flex w-full items-center justify-center gap-2 py-2 text-slate-300 disabled:opacity-40"><RotateCcw size={19}/>Reset Changes</button>
            <div className="mt-6 flex items-start gap-3 border-t border-slate-500/70 pt-6 text-sm italic text-slate-300"><AlertTriangle size={20} className="shrink-0"/>{locked ? (payload.electionLock.reason || 'Elections are closed.') : 'Elections can be adjusted April through August.'}</div>
          </aside>
        </div>
        {changed.length > 0 && <div className="sticky bottom-0 z-20 -mx-3 mt-5 -mb-3 flex items-center gap-3 rounded-b-2xl border-t-2 border-[#ff781b] bg-[#06161f]/95 px-3 py-3 backdrop-blur sm:-mx-6 sm:-mb-6 sm:px-6 xl:hidden">
          <div className="min-w-0 flex-1 tabular-nums">
            <div className="truncate text-[10px] font-bold uppercase tracking-wide text-slate-400">{year} cap charge</div>
            <div className="text-2xl font-black italic leading-tight text-[#ff781b]">{formatMoney(debit)}</div>
            <div className={`truncate text-[11px] ${projectedRemainingCap < 0 ? 'text-red-400' : 'text-[#65d9cf]'}`}>{formatMoney(projectedRemainingCap)} cap space after</div>
          </div>
          <button disabled={disabled} onClick={resetChanges} aria-label="Reset changes" className="shrink-0 rounded-xl border border-slate-500/70 p-3 text-slate-300 disabled:opacity-40"><RotateCcw size={20}/></button>
          <button disabled={disabled} onClick={saveAll} className="flex shrink-0 items-center justify-center gap-2 rounded-xl border border-orange-300 bg-gradient-to-b from-[#ff921f] to-[#e94700] px-4 py-3 text-base font-black shadow-lg disabled:opacity-40"><Check size={20}/>{saving?'Saving…':'Apply'}</button>
        </div>}
      </>}
    </main>
  );
}
