import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, Pencil, Plus, Search, Trash2, UserRound, X } from 'lucide-react';
import { useFinancials } from '../state/FinancialContext';
import { personListSummary, personRecordPresence, resolvePersonName } from '../lib/persons';
import { normalizePersonName, personNet, isSettled } from '../lib/money';
import { ConfirmDialog } from './ConfirmDialog';
import { PersonAllRecords } from './BorrowLendView';
import { useModalBack } from '../lib/modalStack';

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const FIELD =
  'w-full min-w-0 rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-3 outline-none focus:border-amber-500';

/**
 * Persons page (v4.5) — every person in the single global registry,
 * in one place. Anyone added anywhere (transaction person field,
 * borrow/lend, group member, History person input, Add New Person in
 * any picker) appears here, because every creation path goes through
 * the registry (ensurePerson / resolvePersonId — see lib/persons).
 *
 * Row: name, record + group counts, net position in plain words,
 * Edit + Delete. Tap a person for the SAME enriched detail the
 * Borrow & Lend page shows (shared PersonAllRecords component):
 * totals, per-group breakdown, newest-first timeline, export, AI
 * summary. Edit renames through the registry id, so the new name
 * shows everywhere at once; renaming onto an existing name offers
 * a merge, never a silent duplicate. Delete is the preserving
 * delete: records stay as "Removed member", totals reconcile.
 *
 * Hook discipline (v4.3 crash fix): every hook is declared at the
 * top, before the detail/list branch. No early returns before hooks.
 */
export const PersonsView: React.FC = () => {
  const {
    borrowLendPersons,
    transactions,
    borrowLendGroups,
    userProfile,
    ensurePerson,
    renamePersonWithMerge,
    mergePersonInto,
    deletePersonPreservingRecords,
    updateBorrowLendPerson,
    personAggregateFor,
    requestPersonAiSummary,
    openGroupDetail,
    requestedPersonId,
    clearRequestedPerson,
    isDark,
  } = useFinancials();

  const cur = userProfile.currencySymbol;

  // --- ALL state (before any conditional rendering) ---
  const [search, setSearch] = useState('');
  const [openPersonId, setOpenPersonId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [addMsg, setAddMsg] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editError, setEditError] = useState('');
  const [mergeOffer, setMergeOffer] = useState<{ sourceId: string; existingId: string; existingName: string; newName: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteResult, setDeleteResult] = useState('');
  const [personAiSummary, setPersonAiSummary] = useState<string | null>(null);
  const [personAiSource, setPersonAiSource] = useState<'live' | 'offline' | null>(null);
  const [personAiBusy, setPersonAiBusy] = useState(false);

  // --- ALL derived values ---
  const personNameOf = (id: string) => resolvePersonName(borrowLendPersons, id);

  const summaries = useMemo(() => {
    const map = new Map<string, ReturnType<typeof personListSummary>>();
    for (const p of borrowLendPersons) map.set(p.id, personListSummary(p, transactions, borrowLendGroups));
    return map;
  }, [borrowLendPersons, transactions, borrowLendGroups]);

  const filteredPersons = useMemo(() => {
    const q = normalizePersonName(search);
    const list = q
      ? borrowLendPersons.filter((p) => normalizePersonName(p.name).includes(q))
      : [...borrowLendPersons];
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }, [borrowLendPersons, search]);

  const activePerson = useMemo(
    () => borrowLendPersons.find((p) => p.id === openPersonId) ?? null,
    [borrowLendPersons, openPersonId]
  );

  const deletePresence = useMemo(
    () =>
      confirmDeleteId
        ? personRecordPresence(confirmDeleteId, borrowLendPersons, transactions, borrowLendGroups)
        : null,
    [confirmDeleteId, borrowLendPersons, transactions, borrowLendGroups]
  );
  const confirmDeletePerson = confirmDeleteId
    ? borrowLendPersons.find((p) => p.id === confirmDeleteId) ?? null
    : null;

  // --- ALL effects ---
  useEffect(() => {
    if (!requestedPersonId) return;
    if (borrowLendPersons.some((p) => p.id === requestedPersonId)) setOpenPersonId(requestedPersonId);
    clearRequestedPerson();
  }, [requestedPersonId, borrowLendPersons, clearRequestedPerson]);

  useEffect(() => {
    // A new person gets a fresh AI summary slot; a stale summary for
    // the previous person must never show under a new name.
    setPersonAiSummary(null);
    setPersonAiSource(null);
    setEditingId(null);
    setMergeOffer(null);
    setEditError('');
  }, [openPersonId]);

  // --- Back handling: detail first, then the tab stack ---
  const detailOpen = openPersonId !== null;
  useModalBack(detailOpen, () => {
    if (openPersonId !== null) {
      setOpenPersonId(null);
      setEditingId(null);
      setMergeOffer(null);
    }
    return true;
  });

  // --- Handlers (plain functions, no hooks) ---
  const openPerson = (id: string) => {
    setOpenPersonId(id);
    setDeleteResult('');
  };

  const startEdit = (person: { id: string; name: string; phone?: string; notes?: string }) => {
    setEditingId(person.id);
    setEditName(person.name);
    setEditPhone(person.phone ?? '');
    setEditNotes(person.notes ?? '');
    setEditError('');
    setMergeOffer(null);
  };

  const saveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    setEditError('');
    const res = renamePersonWithMerge(editingId, editName);
    if (res.action === 'merge-needed' && res.existingPersonId) {
      setMergeOffer({
        sourceId: editingId,
        existingId: res.existingPersonId,
        existingName: res.existingName ?? editName.trim(),
        newName: editName.trim(),
      });
      return;
    }
    if (!res.ok) {
      setEditError(res.message);
      return;
    }
    const upd = updateBorrowLendPerson(editingId, { phone: editPhone, notes: editNotes });
    if (!upd.ok) {
      setEditError(upd.message);
      return;
    }
    setEditingId(null);
    setMergeOffer(null);
  };

  const doMerge = () => {
    if (!mergeOffer) return;
    const res = mergePersonInto(mergeOffer.sourceId, mergeOffer.existingId);
    setMergeOffer(null);
    setEditingId(null);
    if (res.ok) {
      setDeleteResult(res.message);
      setOpenPersonId(mergeOffer.existingId);
    } else {
      setEditError(res.message);
    }
  };

  const submitAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim().replace(/\s+/g, ' ');
    if (!name) {
      setAddMsg('Enter a name.');
      return;
    }
    const { personId, created } = ensurePerson(name, newPhone.trim() || undefined);
    setNewName('');
    setNewPhone('');
    setShowAdd(false);
    if (created) {
      setAddMsg(`Added ${name}. They are now in the people list.`);
      setOpenPersonId(personId);
    } else {
      setAddMsg(`${personNameOf(personId)} already exists — opened their page instead of creating a duplicate.`);
      setOpenPersonId(personId);
    }
  };

  const editForm = (personId: string) => {
    if (editingId !== personId) return null;
    if (mergeOffer && mergeOffer.sourceId === personId) {
      return (
        <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
          <p className="text-xs font-bold">
            A person named “{mergeOffer.existingName}” already exists.
          </p>
          <p className="mt-1 text-xs mp-text-2">
            Merging combines both people&apos;s records under “{mergeOffer.existingName}” — nothing is lost, and no
            duplicate is created. Or cancel to keep the names separate.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={doMerge}
              className="mp-brand-bg flex-1 rounded-xl py-2.5 text-xs font-bold"
              style={{ color: 'var(--brand-ink)' }}
            >
              Merge into {mergeOffer.existingName}
            </button>
            <button
              type="button"
              onClick={() => setMergeOffer(null)}
              className="rounded-xl border border-zinc-800 px-4 py-2.5 text-xs font-semibold"
            >
              Cancel
            </button>
          </div>
        </div>
      );
    }
    return (
      <form className="mt-3 flex flex-col gap-2" onSubmit={saveEdit}>
        <input
          autoCapitalize="sentences"
          spellCheck
          inputMode="text"
          enterKeyHint="next"
          value={editName}
          onChange={(e) => setEditName(e.target.value)}
          className={FIELD}
          placeholder="Name"
          aria-label="Person name"
        />
        <input
          inputMode="tel"
          enterKeyHint="done"
          value={editPhone}
          onChange={(e) => setEditPhone(e.target.value)}
          className={FIELD}
          placeholder="Phone (optional)"
          aria-label="Person phone (optional)"
        />
        <input
          autoCapitalize="sentences"
          spellCheck
          inputMode="text"
          enterKeyHint="next"
          value={editNotes}
          onChange={(e) => setEditNotes(e.target.value)}
          className={FIELD}
          placeholder="Notes (optional)"
          aria-label="Person notes (optional)"
        />
        {editError && (
          <p className="text-xs font-semibold text-rose-400" role="alert">
            {editError}
          </p>
        )}
        <div className="flex gap-2">
          <button type="submit" className="mp-brand-bg flex-1 rounded-xl py-2.5 text-xs font-bold" style={{ color: 'var(--brand-ink)' }}>
            Save person
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              setMergeOffer(null);
              setEditError('');
            }}
            className="rounded-xl border border-zinc-800 px-4 py-2.5 text-xs font-semibold"
          >
            Cancel
          </button>
        </div>
      </form>
    );
  };

  const deleteDialog = (
    <ConfirmDialog
      open={confirmDeleteId !== null && confirmDeletePerson !== null}
      title={confirmDeletePerson ? `Delete ${confirmDeletePerson.name}?` : 'Delete this person?'}
      message={
        confirmDeletePerson && deletePresence
          ? deletePresence.hasRecords
            ? `${confirmDeletePerson.name} will be removed from the people list. Their ${deletePresence.recordCount} record(s) will stay and show as "Removed member" in History and groups. Group totals and History records do not change, and no wallet balance changes. Their borrow/lend balance leaves the Borrow & Lend totals.`
            : `${confirmDeletePerson.name} has no records and will be removed completely.`
          : ''
      }
      confirmLabel="Delete person"
      onConfirm={() => {
        if (!confirmDeleteId) return;
        const res = deletePersonPreservingRecords(confirmDeleteId);
        setConfirmDeleteId(null);
        if (res.ok) {
          if (openPersonId === confirmDeleteId) setOpenPersonId(null);
          setEditingId(null);
          setMergeOffer(null);
          setDeleteResult(res.message);
        } else {
          setDeleteResult(res.message);
        }
      }}
      onCancel={() => setConfirmDeleteId(null)}
    />
  );

  /* ------------------------------ person detail --------------------------- */
  if (activePerson) {
    const net = personNet(activePerson.entries);
    const settled = isSettled(net);
    const agg = personAggregateFor(activePerson.id);
    return (
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setOpenPersonId(null);
              setEditingId(null);
              setMergeOffer(null);
            }}
            className="mp-tap flex items-center justify-center rounded-full text-zinc-400"
            aria-label="Back to people"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <h2 className="mp-clamp-1 min-w-0 flex-1 text-lg font-bold tracking-tight">{activePerson.name}</h2>
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold uppercase ${
              settled ? 'bg-emerald-500/10 text-emerald-400' : net > 0 ? 'bg-amber-500/10 text-amber-400' : 'bg-rose-500/10 text-rose-400'
            }`}
          >
            {settled ? 'Settled' : net > 0 ? 'Owes you' : 'You owe'}
          </span>
        </div>

        <div className="mp-card p-5">
          <span className="text-xs font-semibold uppercase tracking-wide mp-text-3">
            {settled ? 'Balance' : net > 0 ? 'Owes you' : 'You owe'}
          </span>
          <p className="mp-num mt-1 text-[1.7rem] font-extrabold leading-tight [overflow-wrap:anywhere] sm:text-3xl">
            {cur}
            {Math.abs(net).toLocaleString()}
          </p>
          {agg && (
            <p className="mt-1 text-xs mp-text-2">
              {agg.totalRecordCount} record{agg.totalRecordCount === 1 ? '' : 's'} · {agg.perGroup.length} group
              {agg.perGroup.length === 1 ? '' : 's'} · Total amount {cur}
              {agg.recordTotal.toLocaleString()}
            </p>
          )}
          {activePerson.phone && <p className="mt-3 text-xs mp-text-2">Phone: {activePerson.phone}</p>}
          {activePerson.notes && <p className="mt-1 text-xs mp-text-2">{activePerson.notes}</p>}
          <p className="mt-1 text-xs mp-text-3">Added {fmtDate(activePerson.createdAt)}</p>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={() => startEdit(activePerson)}
              className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-800 py-2.5 text-xs font-bold"
            >
              <Pencil className="h-3.5 w-3.5" /> Edit person
            </button>
            <button
              type="button"
              onClick={() => setConfirmDeleteId(activePerson.id)}
              className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-bold text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete person
            </button>
          </div>
          {editForm(activePerson.id)}
        </div>

        {deleteResult && (
          <p className="text-xs font-semibold text-emerald-400" role="status">
            {deleteResult}
          </p>
        )}

        <PersonAllRecords
          personId={activePerson.id}
          personAggregateFor={personAggregateFor}
          personNameOf={personNameOf}
          cur={cur}
          isDark={isDark}
          aiSummary={personAiSummary}
          aiSource={personAiSource}
          aiBusy={personAiBusy}
          onAiSummary={async () => {
            setPersonAiBusy(true);
            const res = await requestPersonAiSummary(activePerson.id);
            setPersonAiSummary(res.text);
            setPersonAiSource(res.source);
            setPersonAiBusy(false);
          }}
          onOpenGroup={(groupId) => openGroupDetail(groupId)}
        />
        {deleteDialog}
      </div>
    );
  }

  /* ---------------------------------- list ---------------------------------- */
  return (
    <div className="flex flex-col gap-5">
      <div className="mp-card p-5">
        <h2 className="text-lg font-bold tracking-tight">Persons</h2>
        <p className="mt-0.5 text-xs mp-text-3">
          Everyone in one list — anyone you record money with, in any part of the app, is here. Tap a person to see
          everything about them: groups, personal records, borrow/lend, and payments.
        </p>
        <p className="mt-2 text-xs font-semibold mp-text-2">
          {borrowLendPersons.length} {borrowLendPersons.length === 1 ? 'person' : 'people'}
        </p>
      </div>

      <div className="relative min-w-0">
        <Search className="absolute left-3.5 top-3 h-4 w-4 text-zinc-500" />
        <input
          autoCapitalize="sentences"
          spellCheck
          inputMode="search"
          enterKeyHint="search"
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search people by name…"
          className="w-full rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 pl-10 pr-4 text-xs text-zinc-100 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
          aria-label="Search people by name"
        />
      </div>

      <button
        type="button"
        onClick={() => {
          setShowAdd((v) => !v);
          setAddMsg('');
        }}
        className="mp-brand-bg flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-sm font-bold"
        style={{ color: 'var(--brand-ink)' }}
      >
        <Plus className="h-4 w-4" /> Add person
      </button>

      {showAdd && (
        <form onSubmit={submitAdd} className="mp-card flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Add person</h3>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="mp-tap flex items-center justify-center rounded-full mp-text-3"
              aria-label="Cancel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <input
            autoCapitalize="sentences"
            spellCheck
            inputMode="text"
            enterKeyHint="next"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className={FIELD}
            placeholder="Full name"
            aria-label="New person's name"
          />
          <input
            inputMode="tel"
            enterKeyHint="done"
            value={newPhone}
            onChange={(e) => setNewPhone(e.target.value)}
            className={FIELD}
            placeholder="Phone (optional)"
            aria-label="New person's phone (optional)"
          />
          <p className="text-[11px] text-zinc-500">
            If this name already exists, the existing person opens instead — no duplicate is created.
          </p>
          <button type="submit" className="mp-brand-bg rounded-xl py-3.5 text-sm font-bold" style={{ color: 'var(--brand-ink)' }}>
            Add person
          </button>
        </form>
      )}

      {addMsg && (
        <p className="text-xs font-semibold text-emerald-400" role="status">
          {addMsg}
        </p>
      )}
      {deleteResult && (
        <p className="text-xs font-semibold text-emerald-400" role="status">
          {deleteResult}
        </p>
      )}

      {filteredPersons.length === 0 ? (
        <div className="mp-card px-6 py-12 text-center">
          <UserRound className="mx-auto mb-3 h-9 w-9 text-amber-400" />
          <p className="text-sm font-bold">{search ? 'No one matches that search' : 'No people yet'}</p>
          <p className="mt-1 text-xs mp-text-3">
            {search
              ? 'Try a different spelling, or add them with the button above.'
              : 'Add anyone you lend to, borrow from, or share group spending with.'}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {filteredPersons.map((person) => {
            const summary = summaries.get(person.id);
            const net = personNet(person.entries);
            const settled = isSettled(net);
            const recordCount = summary?.recordCount ?? person.entries.length;
            const groupCount = summary?.groupCount ?? 0;
            const groupPending = summary?.groupPending ?? 0;
            const groupCredit = summary?.groupCredit ?? 0;
            const isEditing = editingId === person.id;
            return (
              <div key={person.id} className="mp-card p-4">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => openPerson(person.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    aria-label={`Open ${person.name}'s page`}
                  >
                    <span
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                        net > 0
                          ? 'bg-emerald-500/10 text-emerald-400'
                          : net < 0
                          ? 'bg-rose-500/10 text-rose-400'
                          : 'bg-zinc-500/10 text-zinc-400'
                      }`}
                    >
                      {person.name.charAt(0).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="mp-clamp-1 block text-sm font-bold">{person.name}</span>
                      <span className="block text-[11px] mp-text-3">
                        {recordCount} record{recordCount === 1 ? '' : 's'} · {groupCount} group{groupCount === 1 ? '' : 's'}
                      </span>
                      <span className="block text-[11px] mp-text-2">
                        {settled ? 'Settled' : net > 0 ? `Owes you ${cur}${Math.abs(net).toLocaleString()}` : `You owe ${cur}${Math.abs(net).toLocaleString()}`}
                        {groupPending > 0.005 ? ` · Group pending ${cur}${groupPending.toLocaleString()}` : ''}
                        {groupCredit > 0.005 ? ` · Group credit ${cur}${groupCredit.toLocaleString()} (paid extra)` : ''}
                      </span>
                    </span>
                  </button>
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => startEdit(person)}
                      className="mp-tap flex items-center justify-center gap-1 rounded-xl px-2 text-[11px] font-bold mp-text-2"
                      aria-label={`Edit ${person.name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(person.id)}
                      className="mp-tap flex items-center justify-center gap-1 rounded-xl px-2 text-[11px] font-bold text-rose-400"
                      aria-label={`Delete ${person.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </span>
                </div>
                {isEditing && editForm(person.id)}
              </div>
            );
          })}
        </div>
      )}
      {deleteDialog}
    </div>
  );
};
