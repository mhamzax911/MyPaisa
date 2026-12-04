import React, { useMemo, useRef, useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import { normalizePersonName } from '../lib/money';
import type { BorrowLendPerson } from '../types';

/**
 * Person picker (v4.2, global registry): every person picker in the
 * app uses this component, so "Add New Person" behaves identically
 * everywhere — select it, type a name, and the person is created in
 * the registry on the spot, immediately usable in the same form, and
 * visible in all person lists afterwards. A name that already exists
 * (normalised: trim + casefold + collapsed whitespace) selects the
 * existing person instead of creating a duplicate.
 */
export function PersonPicker({
  value,
  onChange,
  label = 'Person',
  placeholder = 'Select a person…',
  allowNone = false,
  noneLabel = 'No person',
  autoFocus = false,
}: {
  value: string | null;
  onChange: (personId: string | null, person: BorrowLendPerson | null) => void;
  label?: string;
  placeholder?: string;
  allowNone?: boolean;
  noneLabel?: string;
  autoFocus?: boolean;
}) {
  const { borrowLendPersons, ensurePerson, isDark } = useFinancials();
  const [mode, setMode] = useState<'select' | 'new'>('select');
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const sorted = useMemo(
    () => [...borrowLendPersons].sort((a, b) => a.name.localeCompare(b.name)),
    [borrowLendPersons]
  );

  const inputCls = `w-full rounded-xl border px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-orange-500/40 ${
    isDark ? 'border-zinc-800 bg-[#09090B] text-white placeholder:text-zinc-500' : 'border-zinc-200 bg-white text-zinc-900 placeholder:text-zinc-400'
  }`;
  const labelCls = 'text-xs font-medium text-zinc-500 block mb-1';

  const createNow = () => {
    const name = newName.trim().replace(/\s+/g, ' ');
    if (!name) {
      setError('Enter a name.');
      return;
    }
    const key = normalizePersonName(name);
    const existing = sorted.find((p) => normalizePersonName(p.name) === key);
    if (existing) {
      onChange(existing.id, existing);
      setMode('select');
      setNewName('');
      setNewPhone('');
      setError('');
      return;
    }
    const { personId } = ensurePerson(name, newPhone || undefined);
    const created = borrowLendPersons.find((p) => p.id === personId) ?? {
      id: personId,
      name,
      phone: newPhone || undefined,
      createdAt: new Date().toISOString(),
      entries: [],
    };
    onChange(personId, created);
    setMode('select');
    setNewName('');
    setNewPhone('');
    setError('');
  };

  if (mode === 'new') {
    return (
      <div>
        <label className={labelCls}>{label} — new person</label>
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          className={inputCls}
          value={newName}
          onChange={(e) => {
            setNewName(e.target.value);
            setError('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              createNow();
            }
          }}
          placeholder="Full name"
          aria-label="New person's name"
        />
        <input
          className={`${inputCls} mt-2`}
          value={newPhone}
          onChange={(e) => setNewPhone(e.target.value)}
          placeholder="Phone (optional)"
          inputMode="tel"
          aria-label="New person's phone (optional)"
        />
        {error && (
          <p className="mt-1 text-xs font-semibold text-rose-500" role="alert">
            {error}
          </p>
        )}
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            className="flex-1 rounded-xl bg-orange-600 px-3 py-2.5 text-sm font-bold text-white active:scale-[0.98]"
            onClick={createNow}
          >
            Add person &amp; use
          </button>
          <button
            type="button"
            className={`rounded-xl px-3 py-2.5 text-sm font-semibold ${isDark ? 'bg-zinc-800 text-zinc-200' : 'bg-zinc-100 text-zinc-700'}`}
            onClick={() => {
              setMode('select');
              setError('');
            }}
          >
            Cancel
          </button>
        </div>
        <p className="mt-1 text-[11px] text-zinc-500">
          If this name already exists, the existing person is selected instead — no duplicate is created.
        </p>
      </div>
    );
  }

  return (
    <div>
      <label className={labelCls}>{label}</label>
      <select
        className={inputCls}
        value={value ?? ''}
        onChange={(e) => {
          const v = e.target.value;
          if (v === '__new__') {
            setMode('new');
            setError('');
            return;
          }
          if (v === '') {
            onChange(null, null);
            return;
          }
          const person = sorted.find((p) => p.id === v) ?? null;
          onChange(v, person);
        }}
        aria-label={label}
      >
        <option value="">{allowNone ? noneLabel : placeholder}</option>
        {sorted.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value="__new__">+ Add New Person…</option>
      </select>
    </div>
  );
}
