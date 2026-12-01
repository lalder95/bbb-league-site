'use client';

import React, { useEffect, useRef, useState } from 'react';

const STYLES = {
  bye: 'bg-yellow-400/20 text-yellow-300 border-yellow-400/40',
  division: 'bg-[#FF4B1F]/25 text-[#FF4B1F] border-[#FF4B1F]/40',
  clinch: 'bg-green-500/20 text-green-300 border-green-500/40',
  avoid: 'bg-red-500/20 text-red-300 border-red-500/40',
};

export default function ImplicationBadge({ badge }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (ref.current && !ref.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  if (!badge) return null;

  const className = `text-[10px] md:text-xs font-bold uppercase tracking-wide rounded border px-1.5 py-0.5 whitespace-nowrap ${STYLES[badge.type] || STYLES.clinch}`;

  if (!badge.conditional) {
    return (
      <span className={className} title={badge.tooltip}>
        {badge.label}
      </span>
    );
  }

  return (
    <span
      ref={ref}
      className="relative inline-block"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className={`${className} cursor-help`}
        aria-expanded={open}
        aria-label={`${badge.label}: ${badge.tooltip}`}
        onClick={() => setOpen((prev) => !prev)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        {badge.label}*
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute z-30 left-1/2 top-full mt-1 w-52 -translate-x-1/2 rounded-md border border-white/20 bg-black/95 p-2 text-xs normal-case font-normal tracking-normal text-white/90 shadow-lg whitespace-normal"
        >
          {badge.tooltip}
        </span>
      )}
    </span>
  );
}
