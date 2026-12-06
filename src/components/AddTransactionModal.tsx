import React, { useState } from 'react';
import { PersonPicker } from './PersonPicker';
import { useFinancials } from '../state/FinancialContext';
import { Transaction, TransactionType, MainCategory } from '../types';
import { compressImageFile } from '../lib/image';
import { useModalBack } from '../lib/modalStack';
import { mapMethodToLegacy, round2, unionPaymentMethods } from '../lib/money';
import { MAIN_CATEGORIES } from '../lib/categories';
import {
  X,
  ArrowUpRight,
  ArrowDownLeft,
  HandCoins,
  Landmark,
  Plus,
  BookmarkCheck,
  Camera,
  Receipt,
  ImageOff,
  ArrowLeftRight,
} from 'lucide-react';

interface AddTransactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultType?: TransactionType;
  /** Edit mode: prefill from this record. The parent should key the modal by tx id. */
  initialTx?: Transaction;
}

export const AddTransactionModal: React.FC<AddTransactionModalProps> = ({
  isOpen,
  onClose,
  defaultType = 'expense',
  initialTx,
}) => {
  const {
    addTransaction,
    updateTransaction,
    transferFunds,
    addPersonEntry,
    saveCategoryDefinition,
    categoryMainNames,
    subCategoriesFor,
    borrowLendPersons,
    userProfile,
    accounts,
    isDark,
  } = useFinancials();

  const editing = !!initialTx;
  const [type, setType] = useState<TransactionType>(initialTx?.type ?? defaultType);
  const [title, setTitle] = useState(initialTx?.title ?? '');
  const [amount, setAmount] = useState(initialTx ? String(initialTx.amount) : '');
  const [mainCat, setMainCat] = useState<string>(
    initialTx?.mainCategory ?? (defaultType === 'income' ? 'Income' : 'Food & Living')
  );
  const [subCat, setSubCat] = useState<string>(initialTx?.subCategory ?? initialTx?.customCategoryTitle ?? '');
  const [isNewMain, setIsNewMain] = useState(false);
  const [newMain, setNewMain] = useState('');
  const [isNewSub, setIsNewSub] = useState(false);
  const [newSub, setNewSub] = useState('');
  const [saveCategoryForLater, setSaveCategoryForLater] = useState(true);

  const [date, setDate] = useState(
    initialTx ? new Date(initialTx.date).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]
  );
  // Wallet FIRST: the account picker drives the method list.
  const [accountId, setAccountId] = useState<string>(
    initialTx?.accountId ?? initialTx?.fromAccountId ?? ''
  );
  const [methodDetail, setMethodDetail] = useState<string>(initialTx?.paymentMethodDetail ?? '');
  const [toAccountId, setToAccountId] = useState<string>(initialTx?.toAccountId ?? '');
  const [personName, setPersonName] = useState('');
  // History person field (v4.2): the same global registry picker used
  // everywhere — pick existing or Add New Person on the spot.
  const [txPersonId, setTxPersonId] = useState<string | null>(initialTx?.personId ?? null);
  // v4.1: BOTH flags default ON. A pre-existing record keeps its wallet
  // behaviour: wallet-affected when it has a wallet link (or an explicit
  // affectsWallet flag), ledger-only otherwise.
  const [affectsWallet, setAffectsWallet] = useState(
    initialTx ? initialTx.affectsWallet ?? !!initialTx.accountId : true
  );
  const [includeInHistory, setIncludeInHistory] = useState(initialTx?.includeInHistory ?? true);
  const [notes, setNotes] = useState(initialTx?.notes ?? '');
  const [tags, setTags] = useState((initialTx?.tags ?? []).join(', '));
  const [error, setError] = useState('');

  const [showTaxBreakdown, setShowTaxBreakdown] = useState(false);
  const [baseAmount, setBaseAmount] = useState(initialTx?.baseAmount ? String(initialTx.baseAmount) : '');
  const [taxFeeAmount, setTaxFeeAmount] = useState(initialTx?.taxFeeAmount ? String(initialTx.taxFeeAmount) : '');

  const [receiptImage, setReceiptImage] = useState(initialTx?.receiptImage ?? '');
  const [imageError, setImageError] = useState('');
  const [isCompressing, setIsCompressing] = useState(false);

  const handlePickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImageError('');
    setIsCompressing(true);
    try {
      const dataUrl = await compressImageFile(file);
      setReceiptImage(dataUrl);
    } catch {
      setImageError('Could not attach that photo — try a different one.');
    } finally {
      setIsCompressing(false);
    }
  };

  // P2 hardware Back closes this modal only (it has sections, not wizard
  // steps, so there is no step to go back through). The user stays on
  // the same tab; unsaved form state is discarded, as with Cancel.
  useModalBack(isOpen, () => {
    onClose();
    return true;
  });

  if (!isOpen) return null;

  const mains = categoryMainNames.length > 0 ? categoryMainNames : [...MAIN_CATEGORIES];
  const subs = subCategoriesFor(mainCat);
  const selectedWallet = accounts.find((a) => a.id === accountId);
  const walletMethods = selectedWallet
    ? selectedWallet.paymentMethods && selectedWallet.paymentMethods.length > 0
      ? selectedWallet.paymentMethods
      : ['Cash']
    : unionPaymentMethods(accounts.map((a) => a.paymentMethods ?? []));
  // One method → fixed chip, no dropdown. Several → selector. None linked → union list.
  const effectiveMethod = methodDetail || walletMethods[0] || 'Cash';
  const showMethodSelect = walletMethods.length > 1;

  const handleMainCatChange = (value: string) => {
    if (value === '__new__') {
      setIsNewMain(true);
      setNewMain('');
      return;
    }
    setIsNewMain(false);
    setMainCat(value);
    setIsNewSub(false);
    const first = subCategoriesFor(value)[0];
    setSubCat(first ?? '');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const numAmount = round2(parseFloat(amount));
    if (Number.isNaN(numAmount) || numAmount <= 0) {
      setError('Please enter a valid positive amount');
      return;
    }

    const finalMain = (isNewMain ? newMain.trim() : mainCat.trim()) || mainCat;
    const finalSub = (isNewSub ? newSub.trim() : subCat.trim()) || undefined;
    if (!finalMain) {
      setError('Please pick or enter a main category');
      return;
    }

    // Save-for-future (default ON): a new main and/or sub is stored in the
    // category store. OFF: one-off use — the record keeps the literal
    // strings and nothing is saved.
    if (saveCategoryForLater) {
      saveCategoryDefinition(finalMain, finalSub);
    }
    const customTitle = !saveCategoryForLater && (isNewMain || isNewSub) ? finalSub ?? finalMain : undefined;
    const finalCategoryDisplay = finalSub ? `${finalMain} • ${finalSub}` : finalMain;

    if (type === 'transfer') {
      if (!accountId || !toAccountId) {
        setError('Pick both the source and destination wallets.');
        return;
      }
      if (editing && initialTx) {
        const upd = updateTransaction({
          ...initialTx,
          title: title.trim() || `Transfer: ${selectedWallet?.name ?? ''} → ${accounts.find((a) => a.id === toAccountId)?.name ?? ''}`,
          amount: numAmount,
          type: 'transfer',
          mainCategory: 'OTHERS',
          category: finalCategoryDisplay,
          date: new Date(date).toISOString(),
          fromAccountId: accountId,
          toAccountId,
          includeInHistory,
          notes,
        });
        if (!upd.ok) {
          setError(upd.message);
          return;
        }
        onClose();
        return;
      }
      const res = transferFunds(accountId, toAccountId, numAmount, notes || undefined, date, includeInHistory);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      onClose();
      return;
    }

    if (type === 'borrow' || type === 'lend') {
      if (editing) {
        // Linked borrow/lend records are edited from the person's timeline
        // (where the wallet reversal is handled). Here we only allow a
        // plain record edit via updateTransaction for unlinked records.
        if (initialTx && !initialTx.linkedEntryId) {
          const upd = updateTransaction({
            ...initialTx,
            title: title.trim() || initialTx.title,
            amount: numAmount,
            type,
            mainCategory: finalMain as MainCategory,
            subCategory: finalSub,
            customCategoryTitle: customTitle,
            category: finalCategoryDisplay,
            date: new Date(date).toISOString(),
            paymentMethod: mapMethodToLegacy(effectiveMethod),
            paymentMethodDetail: effectiveMethod,
            accountId: affectsWallet ? accountId || undefined : undefined,
            affectsWallet,
            includeInHistory,
            notes,
            tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
          });
          if (!upd.ok) {
            setError(upd.message);
            return;
          }
          onClose();
          return;
        }
        setError('Edit this record from the Borrow & Lend timeline so its wallet move stays correct.');
        return;
      }
      const pName = personName.trim() || title.trim();
      if (!pName && !txPersonId) {
        setError("Pick a person (or add a new one).");
        return;
      }
      const res = addPersonEntry({
        personId: txPersonId ?? undefined,
        personName: pName,
        kind: type === 'borrow' ? 'borrowed' : 'lent',
        amount: numAmount,
        notes: notes || `${type === 'borrow' ? 'Borrowed from' : 'Lent to'} ${pName}`,
        date,
        affectsWallet,
        walletId: affectsWallet ? accountId || undefined : undefined,
        includeInHistory,
      });
      if (!res.ok) {
        setError(res.message);
        return;
      }
      onClose();
      return;
    }

    if (!title.trim()) {
      setError('Please provide a title or description');
      return;
    }

    const parsedBase = parseFloat(baseAmount);
    const parsedTax = parseFloat(taxFeeAmount);
    const base: Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'> = {
      title: title.trim(),
      amount: numAmount,
      type: type as 'income' | 'expense',
      mainCategory: finalMain as MainCategory,
      subCategory: finalSub,
      customCategoryTitle: customTitle ?? (finalMain === 'OTHERS' ? finalSub : undefined),
      category: finalCategoryDisplay,
      date: new Date(date).toISOString(),
      paymentMethod: mapMethodToLegacy(effectiveMethod),
      paymentMethodDetail: effectiveMethod,
      // Wallet OFF = no wallet link, so updateTransaction applies no
      // delta (and reverses the old one on edit). Wallet ON with no
      // wallet picked also links nothing — same as before.
      accountId: affectsWallet ? accountId || undefined : undefined,
      affectsWallet,
      personId: txPersonId ?? undefined,
      includeInHistory,
      baseAmount: Number.isFinite(parsedBase) && parsedBase > 0 ? parsedBase : undefined,
      taxFeeAmount: Number.isFinite(parsedTax) && parsedTax > 0 ? parsedTax : undefined,
      receiptImage: receiptImage || undefined,
      notes,
      tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
    };
    if (editing && initialTx) {
      const upd = updateTransaction({ ...initialTx, ...base });
      if (!upd.ok) {
        setError(upd.message);
        return;
      }
    } else {
      const res = addTransaction(base);
      if (!res.ok) {
        setError(res.message);
        return;
      }
    }
    onClose();
  };

  const typeButton = (
    key: TransactionType,
    label: string,
    Icon: React.ElementType,
    activeCls: string,
    iconCls: string,
    onPick: () => void
  ) => (
    <button
      key={key}
      type="button"
      onClick={onPick}
      className={`flex flex-col items-center justify-center rounded-xl py-2.5 px-1 text-xs font-bold transition-all border ${
        type === key
          ? activeCls
          : isDark
          ? 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200'
          : 'bg-zinc-100 text-zinc-600 border-zinc-200 hover:text-zinc-900'
      }`}
    >
      <Icon className={`h-4 w-4 mb-1 ${iconCls}`} />
      {label}
    </button>
  );

  return (
    <div className="mp-modal-wrap bg-black/75 backdrop-blur-sm animate-in fade-in duration-200">
      <div className={`mp-modal ${isDark ? 'text-zinc-100' : 'text-zinc-900'}`}>
        <div className="mp-modal-head flex items-center justify-between gap-3 p-5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-500 font-bold">
              <Plus className="h-4 w-4" />
            </div>
            <h3 className="text-base font-bold">{editing ? 'Edit Record' : 'Add Transaction / Record'}</h3>
          </div>
          <button
            onClick={onClose}
            className={`rounded-lg p-1 transition-colors ${
              isDark ? 'text-zinc-400 hover:bg-zinc-800 hover:text-white' : 'text-zinc-500 hover:bg-zinc-100 hover:text-black'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* P2: the error lives at the top of the scrolling body, NOT
            between the pinned header and the body. */}
        <form id="add-transaction-form" onSubmit={handleSubmit} className="mp-modal-body p-5 flex flex-col gap-4">
          {error && (
            <div className="rounded-xl bg-rose-500/10 p-3 text-xs font-semibold text-rose-500 border border-rose-500/20">
              {error}
            </div>
          )}
          <div>
            <label className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider block mb-2">Action &amp; Type</label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {typeButton('expense', 'Expense', ArrowUpRight, 'bg-rose-500 text-white border-rose-600 shadow-md shadow-rose-500/20', 'text-rose-300', () => {
                setType('expense');
                setMainCat('Food & Living');
              })}
              {typeButton('income', 'Income', ArrowDownLeft, 'bg-emerald-500 text-white border-emerald-600 shadow-md shadow-emerald-500/20', 'text-emerald-300', () => {
                setType('income');
                setMainCat('Income');
              })}
              {typeButton('lend', 'Lend', HandCoins, 'bg-indigo-600 text-white border-indigo-700 shadow-md shadow-indigo-600/20', 'text-indigo-300', () => setType('lend'))}
              {typeButton('borrow', 'Borrow', Landmark, 'bg-amber-500 text-slate-950 border-amber-600 shadow-md shadow-amber-600/20', '', () => setType('borrow'))}
              {typeButton('transfer', 'Transfer', ArrowLeftRight, 'bg-violet-600 text-white border-violet-700 shadow-md shadow-violet-600/20', 'text-violet-300', () => setType('transfer'))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">Title / Description *</label>
              <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  type === 'expense'
                    ? 'e.g. Weekly Groceries'
                    : type === 'income'
                    ? 'e.g. Monthly Salary'
                    : type === 'transfer'
                    ? 'e.g. Bank to cash'
                    : 'e.g. Loan for Laptop'
                }
                className={`w-full rounded-xl border px-3.5 py-2 text-sm focus:border-emerald-500 focus:outline-none ${
                  isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder-zinc-600' : 'border-zinc-200 bg-zinc-50 text-zinc-900 placeholder-zinc-400'
                }`}
                required={type !== 'borrow' && type !== 'lend'}
              />
            </div>
            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">Amount ({userProfile.currencySymbol}) *</label>
              <div className="relative">
                <span className="absolute left-3 top-2 text-zinc-500 text-sm font-semibold">{userProfile.currencySymbol}</span>
                <input inputMode="decimal" enterKeyHint="done"
                  type="number"
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className={`w-full rounded-xl border pl-8 pr-3.5 py-2 text-sm font-semibold focus:border-emerald-500 focus:outline-none ${
                    isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder-zinc-600' : 'border-zinc-200 bg-zinc-50 text-zinc-900 placeholder-zinc-400'
                  }`}
                  required
                />
              </div>
            </div>
          </div>

          {(type === 'income' || type === 'expense') && showTaxBreakdown === false && (
            <div>
              <button
                type="button"
                onClick={() => setShowTaxBreakdown(true)}
                className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-500 hover:text-zinc-300"
              >
                <Receipt className="h-3.5 w-3.5" /> + Add tax / fee breakdown (optional)
              </button>
            </div>
          )}
          {(type === 'income' || type === 'expense') && showTaxBreakdown && (
            <div className={`rounded-xl border p-3 flex flex-col gap-2 ${isDark ? 'border-zinc-800 bg-zinc-900/60' : 'border-zinc-200 bg-zinc-50'}`}>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-zinc-500">Actual price vs. tax/fee charged</span>
                <button type="button" onClick={() => { setShowTaxBreakdown(false); setBaseAmount(''); setTaxFeeAmount(''); }} className="text-zinc-500 hover:text-zinc-300" aria-label="Remove breakdown">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input inputMode="decimal" enterKeyHint="done" type="number" step="0.01" value={baseAmount} onChange={(e) => setBaseAmount(e.target.value)} placeholder={`Actual price (${userProfile.currencySymbol})`} className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder-zinc-600' : 'border-zinc-200 bg-white text-zinc-900 placeholder-zinc-400'}`} />
                <input inputMode="decimal" enterKeyHint="done" type="number" step="0.01" value={taxFeeAmount} onChange={(e) => setTaxFeeAmount(e.target.value)} placeholder={`Tax / fee (${userProfile.currencySymbol})`} className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder-zinc-600' : 'border-zinc-200 bg-white text-zinc-900 placeholder-zinc-400'}`} />
              </div>
              <p className="text-[10px] text-zinc-500">Just for your records — the Amount above is still what actually left your account.</p>
            </div>
          )}

          {(type === 'borrow' || type === 'lend') && (
            <div>
              <PersonPicker
                value={txPersonId}
                label={`Person (${type === 'borrow' ? 'Lender' : 'Borrower'})`}
                onChange={(id, person) => {
                  setTxPersonId(id);
                  setPersonName(person?.name ?? '');
                }}
              />
              <p className="mt-1 text-[11px] text-zinc-500">One person, one timeline — a settled person reopens with the next entry.</p>
            </div>
          )}

          {(type === 'income' || type === 'expense') && (
            <div>
              <PersonPicker
                value={txPersonId}
                label="Person (optional)"
                allowNone
                noneLabel="No person"
                placeholder="No person"
                onChange={(id) => setTxPersonId(id)}
              />
              <p className="mt-1 text-[11px] text-zinc-500">Optional — links this record to a person for the History person filter and person detail.</p>
            </div>
          )}

          {/* Category: main + sub, with inline new entries */}
          {type !== 'transfer' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-zinc-500 block mb-1">Main Category</label>
                {isNewMain ? (
                  <div className="flex gap-2">
                    <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
                      value={newMain}
                      onChange={(e) => setNewMain(e.target.value)}
                      placeholder="New main category"
                      autoFocus
                      className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
                    />
                    <button type="button" onClick={() => setIsNewMain(false)} className="shrink-0 rounded-xl border border-zinc-800 px-3 text-xs font-semibold">Cancel</button>
                  </div>
                ) : (
                  <select
                    value={mainCat}
                    onChange={(e) => handleMainCatChange(e.target.value)}
                    className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
                  >
                    {mains.map((cat) => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                    <option value="__new__">+ New main…</option>
                  </select>
                )}
              </div>
              <div>
                <label className="text-xs font-medium text-zinc-500 block mb-1">Sub Category</label>
                {isNewSub ? (
                  <div className="flex gap-2">
                    <input autoCapitalize="sentences" spellCheck={true} inputMode="text" enterKeyHint="next"
                      value={newSub}
                      onChange={(e) => setNewSub(e.target.value)}
                      placeholder="New sub-category"
                      autoFocus
                      className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
                    />
                    <button type="button" onClick={() => setIsNewSub(false)} className="shrink-0 rounded-xl border border-zinc-800 px-3 text-xs font-semibold">Cancel</button>
                  </div>
                ) : (
                  <select
                    value={subCat}
                    onChange={(e) => {
                      if (e.target.value === '__new__') {
                        setIsNewSub(true);
                        setNewSub('');
                      } else setSubCat(e.target.value);
                    }}
                    className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
                  >
                    {(subs.length > 0 ? subs : ['General']).map((sub) => (
                      <option key={sub} value={sub}>{sub}</option>
                    ))}
                    <option value="__new__">+ New sub…</option>
                  </select>
                )}
              </div>
            </div>
          )}

          {type !== 'transfer' && (
            <div className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                id="saveCategoryLater"
                checked={saveCategoryForLater}
                onChange={(e) => setSaveCategoryForLater(e.target.checked)}
                className="rounded text-emerald-500 focus:ring-emerald-500"
              />
              <label htmlFor="saveCategoryLater" className="flex items-center gap-1.5 text-zinc-400">
                <BookmarkCheck className="h-3.5 w-3.5 text-emerald-500" />
                Save for future use (saves the new main / sub category)
              </label>
            </div>
          )}

          {/* Date */}
          <div>
            <label className="text-xs font-medium text-zinc-500 block mb-1">Date</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
            />
          </div>

          {/* Wallet FIRST, then method */}
          <div>
            <label className="text-xs font-medium text-zinc-500 block mb-1">
              {type === 'transfer' ? 'From wallet' : type === 'borrow' || type === 'lend' ? 'Wallet (only used when “Affect wallet” is on)' : 'Wallet'}
            </label>
            <select
              value={accountId}
              onChange={(e) => {
                setAccountId(e.target.value);
                setMethodDetail('');
              }}
              className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
            >
              <option value="">No wallet</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({userProfile.currencySymbol}
                  {a.balance.toLocaleString()})
                </option>
              ))}
            </select>
          </div>

          {type === 'transfer' && (
            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">To wallet</label>
              <select
                value={toAccountId}
                onChange={(e) => setToAccountId(e.target.value)}
                className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
              >
                <option value="">Pick a destination…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({userProfile.currencySymbol}
                    {a.balance.toLocaleString()})
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-zinc-500">Transfers are one record, never income or expense, and are blocked when the source wallet does not have enough.</p>
            </div>
          )}

          {type !== 'transfer' && (
            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">Payment Method</label>
              {showMethodSelect ? (
                <select
                  value={effectiveMethod}
                  onChange={(e) => setMethodDetail(e.target.value)}
                  className={`w-full rounded-xl border px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100' : 'border-zinc-200 bg-zinc-50 text-zinc-900'}`}
                >
                  {walletMethods.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              ) : (
                <p className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-3.5 py-2.5 text-sm font-semibold">
                  {effectiveMethod}
                  <span className="ml-2 text-[11px] font-normal text-zinc-500">
                    {selectedWallet ? 'Only method for this wallet' : 'Default — edit wallet methods in Accounts'}
                  </span>
                </p>
              )}
            </div>
          )}

          {/* v4.1 record flags — both default ON. "Add to history" only
              hides the record from History/timelines; totals and any
              wallet move are unchanged. Transfers always move wallets,
              so their wallet box is shown checked and disabled. */}
          {!(editing && initialTx?.linkedEntryId) && (
            <div className={`flex flex-col gap-2.5 rounded-xl border p-3 ${isDark ? 'border-zinc-800 bg-zinc-900/60' : 'border-zinc-200 bg-zinc-50'}`}>
              <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-zinc-400">
                <input
                  type="checkbox"
                  checked={includeInHistory}
                  onChange={(e) => setIncludeInHistory(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded text-emerald-500 focus:ring-emerald-500"
                />
                <span>
                  Add to history
                  <span className="block text-[11px] font-normal text-zinc-500">Shows in History and timelines. Off hides it there only — totals stay the same.</span>
                </span>
              </label>
              {type === 'transfer' ? (
                <p className="flex items-start gap-2 text-xs font-semibold text-zinc-400">
                  <input type="checkbox" checked disabled className="mt-0.5 h-4 w-4 shrink-0 rounded text-emerald-500" aria-label="Affects wallet balance (always on for transfers)" />
                  <span>
                    Affects wallet balance
                    <span className="block text-[11px] font-normal text-zinc-500">Transfers always move money between wallets.</span>
                  </span>
                </p>
              ) : (
                <label className="flex cursor-pointer items-start gap-2 text-xs font-semibold text-zinc-400">
                  <input
                    type="checkbox"
                    checked={affectsWallet}
                    onChange={(e) => setAffectsWallet(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded text-emerald-500 focus:ring-emerald-500"
                  />
                  <span>
                    Affects wallet balance
                    <span className="block text-[11px] font-normal text-zinc-500">Off = ledger-only, no balance change. Pick a wallet above for it to move money.</span>
                  </span>
                </label>
              )}
            </div>
          )}
          {editing && initialTx?.linkedEntryId && (
            <p className="text-[11px] text-zinc-500">
              This record is linked to a Borrow &amp; Lend entry — edit it from that person’s timeline so its wallet move stays correct.
            </p>
          )}

          {/* Bill / receipt photo */}
          {(type === 'income' || type === 'expense') && (
            <div>
              <label className="text-xs font-medium text-zinc-500 block mb-1">Bill / receipt photo (Optional)</label>
              {receiptImage ? (
                <div className="relative inline-block">
                  <img src={receiptImage} alt="Attached receipt" className="h-28 w-28 rounded-xl border object-cover" style={{ borderColor: isDark ? '#27272a' : '#e4e4e7' }} />
                  <button type="button" onClick={() => setReceiptImage('')} className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-rose-500 text-white" aria-label="Remove photo">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <label className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed py-4 text-xs font-bold ${isDark ? 'border-zinc-700 text-zinc-400 hover:border-zinc-500' : 'border-zinc-300 text-zinc-500 hover:border-zinc-400'}`}>
                  {isCompressing ? <>Attaching…</> : (<><Camera className="h-4 w-4" /> Attach a photo of the bill</>)}
                  <input type="file" accept="image/*" capture="environment" onChange={handlePickImage} className="hidden" disabled={isCompressing} />
                </label>
              )}
              {imageError && (
                <p className="mt-1 flex items-center gap-1 text-xs font-semibold text-rose-400"><ImageOff className="h-3.5 w-3.5" /> {imageError}</p>
              )}
            </div>
          )}

          <div>
            <label className="text-xs font-medium text-zinc-500 block mb-1">Notes (Optional)</label>
            <textarea autoCapitalize="sentences" spellCheck={true}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder="Add detail, store location, or receipt notes..."
              className={`w-full rounded-xl border px-3.5 py-2 text-sm focus:border-emerald-500 focus:outline-none resize-none ${isDark ? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder-zinc-600' : 'border-zinc-200 bg-zinc-50 text-zinc-900 placeholder-zinc-400'}`}
            />
          </div>
        </form>

        {/* P2 pinned footer: Save/Cancel live OUTSIDE the scrolling body
            (`.mp-modal-foot` in index.css), so they are always reachable —
            with the keyboard open or closed — instead of scrolling away
            at the end of the form, which was the reported breakage.
            The submit button targets the form by id. */}
        <div className="mp-modal-foot flex items-center justify-end gap-3 p-5">
          <button
            type="button"
            onClick={onClose}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${isDark ? 'text-zinc-400 hover:bg-zinc-800 hover:text-white' : 'text-zinc-600 hover:bg-zinc-100 hover:text-black'}`}
          >
            Cancel
          </button>
          <button type="submit" form="add-transaction-form" className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black px-5 py-2 text-xs font-bold shadow-md shadow-emerald-500/20 transition-all">
            {editing ? 'Save Changes' : 'Save Record'}
          </button>
        </div>
      </div>
    </div>
  );
};
