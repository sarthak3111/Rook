import { useEffect, useRef, useState } from 'react';
import type { RecipientEntry } from '../../types/rook';
import { RookMarkSvg } from '../brand/RookLogo';

interface EditPermissionsModalProps {
  open: boolean;
  agentName: string;
  initialTxLimit: number;
  initialDailyBudget: number;
  initialRecipients: RecipientEntry[];
  liveModeLabel?: string;
  perTxCapEditable?: boolean;
  externalError?: string | null;
  onClose: () => void;
  onSave: (next: {
    txLimitXlm: number;
    dailyBudgetXlm: number;
    recipients: RecipientEntry[];
  }) => boolean | void | Promise<boolean | void>;
}

const STELLAR_ADDRESS_REGEX = /^[GC][A-Z2-7]{55}$/;

export function EditPermissionsModal({
  open,
  agentName,
  initialTxLimit,
  initialDailyBudget,
  initialRecipients,
  liveModeLabel,
  perTxCapEditable = true,
  externalError,
  onClose,
  onSave,
}: EditPermissionsModalProps) {
  const [txLimit, setTxLimit] = useState(String(initialTxLimit));
  const [dailyBudget, setDailyBudget] = useState(String(initialDailyBudget));
  const [recipients, setRecipients] = useState<RecipientEntry[]>(initialRecipients);
  const [newRecipient, setNewRecipient] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveRejectedFallback, setSaveRejectedFallback] = useState(false);
  const [saving, setSaving] = useState(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setTxLimit(String(initialTxLimit));
      setDailyBudget(String(initialDailyBudget));
      setRecipients(initialRecipients);
      setNewRecipient('');
      setValidationError(null);
      setSaveRejectedFallback(false);
      setSaving(false);
    }
    wasOpenRef.current = open;
  }, [open, initialTxLimit, initialDailyBudget, initialRecipients]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, saving]);

  if (!open) return null;

  const rawTx = Number(txLimit.trim());
  const rawBudget = Number(dailyBudget.trim());
  const validTxPreview =
    Number.isFinite(rawTx) && rawTx >= 1 && rawTx <= 500 ? Math.trunc(rawTx) : null;
  const validBudgetPreview =
    Number.isFinite(rawBudget) && rawBudget >= 5 && rawBudget <= 5000
      ? Math.trunc(rawBudget)
      : null;

  const handleAddRecipient = () => {
    const trimmed = newRecipient.trim();
    if (!trimmed) {
      setValidationError('Enter a Stellar G.../C... address or recipient label before adding.');
      return;
    }

    const isValidStellar = STELLAR_ADDRESS_REGEX.test(trimmed);
    const looksPartialAddress =
      (trimmed.startsWith('G') || trimmed.startsWith('C')) && trimmed.length >= 10 && !isValidStellar;

    if (liveModeLabel && !isValidStellar) {
      setValidationError(
        'On-chain allowlist updates require a valid 56-character Stellar address starting with G or C.',
      );
      return;
    }
    if (looksPartialAddress) {
      setValidationError(
        'Incomplete Stellar address. Enter a valid 56-character G.../C... address or a descriptive demo label.',
      );
      return;
    }

    const duplicate = recipients.some(
      (r) =>
        (r.addressFull && r.addressFull === trimmed) ||
        r.label.toLowerCase() === trimmed.toLowerCase(),
    );
    if (duplicate) {
      setValidationError('That recipient is already in the allowlist.');
      return;
    }

    const entry: RecipientEntry = {
      id: `rec-${Date.now()}-${recipients.length}`,
      label: isValidStellar ? 'Custom Stellar Address' : trimmed,
      addressDisplay: isValidStellar
        ? `${trimmed.slice(0, 5)}...${trimmed.slice(-4)}`
        : 'Demo Address',
      addressFull: isValidStellar ? trimmed : undefined,
      modeTag: isValidStellar ? 'Testnet' : 'Demo',
    };
    setRecipients((prev) => [...prev, entry]);
    setNewRecipient('');
    setValidationError(null);
  };

  const handleSubmit = async () => {
    if (saving) return;
    setValidationError(null);

    if (perTxCapEditable) {
      if (!Number.isInteger(rawTx) || rawTx < 1 || rawTx > 500) {
        setValidationError('Per-transaction limit must be a whole number between 1 and 500 XLM.');
        return;
      }
    }

    if (!Number.isInteger(rawBudget) || rawBudget < 5 || rawBudget > 5000) {
      setValidationError('Daily budget must be a whole number between 5 and 5000 XLM.');
      return;
    }

    if (perTxCapEditable && rawTx > rawBudget) {
      setValidationError('Per-transaction limit cannot exceed the rolling 24-hour budget.');
      return;
    }

    if (recipients.length === 0) {
      setValidationError('Keep or add at least one approved recipient before saving.');
      return;
    }

    const payload = {
      txLimitXlm: perTxCapEditable ? rawTx : initialTxLimit,
      dailyBudgetXlm: rawBudget,
      recipients,
    };

    try {
      const result = onSave(payload);
      if (result === false) {
        setSaveRejectedFallback(true);
        return;
      }
      if (result && typeof (result as Promise<boolean | void>).then === 'function') {
        setSaving(true);
        const ok = await result;
        setSaving(false);
        if (ok === false) {
          setSaveRejectedFallback(true);
          return;
        }
      }
      onClose();
    } catch (err) {
      setSaving(false);
      setValidationError(
        err instanceof Error
          ? err.message
          : 'Unable to save permission updates. Your edits remain intact.',
      );
    }
  };

  return (
    <div
      id="permissions-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      className="fixed inset-0 z-50 bg-surface/80 flex items-center justify-center p-gutter-md overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-xl my-auto rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col gap-gutter-md">
        <header className="flex items-start justify-between gap-gutter-md pb-gutter-sm border-b border-outline-variant">
          <div className="flex flex-col gap-gutter-xs min-w-0">
            <div className="flex flex-wrap items-center gap-gutter-sm">
              <RookMarkSvg className="w-5 h-5 shrink-0" variant="dark" decorative />
              <h2 id="modal-title" className="font-headline text-headline-md text-on-surface">
                Edit spending permissions
              </h2>
              <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono text-label-sm">
                {liveModeLabel ? liveModeLabel : 'Local Draft'}
              </span>
            </div>
            <p className="font-body text-body-sm text-on-surface-variant">
              {liveModeLabel
                ? 'Authorized changes prepare unsigned Testnet XDRs for client-side owner signing.'
                : 'Updates local draft values only until signed on-chain by an owner wallet.'}
            </p>
          </div>
          <button
            id="modal-close-btn"
            type="button"
            disabled={saving}
            aria-label="Close dialog"
            onClick={onClose}
            className="inline-flex items-center justify-center w-9 h-9 rounded bg-surface-container-high border border-outline-variant text-on-surface hover:bg-surface-container-highest focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40 shrink-0"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              close
            </span>
          </button>
        </header>

        <div className="flex flex-col gap-gutter-md">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
            <div className="flex flex-col gap-gutter-xs">
              <label htmlFor="modal-tx-limit" className="font-label text-label-md text-on-surface">
                Maximum per-transaction amount
              </label>
              <div className="relative flex items-center">
                <input
                  id="modal-tx-limit"
                  type="number"
                  min={1}
                  max={500}
                  disabled={!perTxCapEditable || saving}
                  value={txLimit}
                  onChange={(e) => {
                    setTxLimit(e.target.value);
                    setValidationError(null);
                    setSaveRejectedFallback(false);
                  }}
                  className="w-full rounded bg-surface-container-high border border-outline-variant px-gutter-md py-gutter-xs pr-12 font-mono text-mono-md text-on-surface tabular-nums focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-40"
                />
                <span className="absolute right-3 font-mono text-label-sm text-on-surface-variant">
                  XLM
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              <label
                htmlFor="modal-daily-budget"
                className="font-label text-label-md text-on-surface"
              >
                Maximum rolling 24h budget
              </label>
              <div className="relative flex items-center">
                <input
                  id="modal-daily-budget"
                  type="number"
                  min={5}
                  max={5000}
                  disabled={saving}
                  value={dailyBudget}
                  onChange={(e) => {
                    setDailyBudget(e.target.value);
                    setValidationError(null);
                    setSaveRejectedFallback(false);
                  }}
                  className="w-full rounded bg-surface-container-high border border-outline-variant px-gutter-md py-gutter-xs pr-12 font-mono text-mono-md text-on-surface tabular-nums focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-40"
                />
                <span className="absolute right-3 font-mono text-label-sm text-on-surface-variant">
                  XLM
                </span>
              </div>
            </div>
          </div>

          {/* Approved recipient addresses */}
          <div className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-md text-on-surface">
              Approved recipient addresses
            </span>
            <ul
              id="modal-recipients-list"
              className="max-h-48 overflow-y-auto divide-y divide-outline-variant rounded bg-surface-container-low border border-outline-variant px-gutter-md"
            >
              {recipients.length === 0 ? (
                <li className="py-gutter-xs font-body text-body-sm text-on-surface-variant">
                  No recipients left — add at least one recipient before saving.
                </li>
              ) : (
                recipients.map((rec) => (
                  <li
                    key={rec.id}
                    className="py-gutter-xs flex items-center justify-between gap-gutter-sm"
                  >
                    <span className="font-body text-body-sm text-on-surface break-words min-w-0">
                      {rec.label}{' '}
                      <span className="font-mono text-label-sm text-on-surface-variant">
                        ({rec.addressDisplay})
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setRecipients((prev) => prev.filter((item) => item.id !== rec.id));
                        setValidationError(null);
                      }}
                      className="remove-recipient-btn text-error font-mono text-label-sm hover:underline shrink-0 disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </li>
                ))
              )}
            </ul>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-gutter-xs pt-gutter-xs">
              <label htmlFor="modal-new-recipient" className="sr-only">
                Add recipient label or Stellar address
              </label>
              <input
                id="modal-new-recipient"
                type="text"
                disabled={saving}
                value={newRecipient}
                onChange={(e) => {
                  setNewRecipient(e.target.value);
                  setValidationError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddRecipient();
                  }
                }}
                placeholder="Add recipient label or G... address"
                className="flex-1 rounded bg-surface-container-high border border-outline-variant px-gutter-md py-gutter-xs font-body text-body-sm text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-40"
              />
              <button
                id="modal-add-recipient-btn"
                type="button"
                disabled={saving}
                onClick={handleAddRecipient}
                className="px-gutter-md py-gutter-xs rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-lg hover:bg-surface-container-highest disabled:opacity-40"
              >
                Add
              </button>
            </div>
          </div>

          {/* Review changes before saving */}
          <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-sm flex flex-wrap items-center justify-between gap-gutter-sm">
            <span className="font-mono text-label-sm text-on-surface-variant">
              {liveModeLabel ? 'REVIEW CHANGES' : 'DRAFT SUMMARY'}
            </span>
            <span
              id="modal-review-summary"
              className="font-mono text-label-sm text-primary tabular-nums"
            >
              {validTxPreview ?? '--'} XLM / tx · {validBudgetPreview ?? '--'} XLM / day ·{' '}
              {recipients.length} recipients
            </span>
          </div>

          {(validationError || externalError || saveRejectedFallback) && (
            <div
              role="alert"
              className="rounded bg-error-container border border-error/50 p-gutter-sm font-body text-body-sm text-on-error-container"
            >
              {validationError ??
                externalError ??
                'Unable to complete save. Your edited permissions remain intact.'}
            </div>
          )}

          {/* Warning */}
          <div className="rounded bg-error-container/50 border border-error/40 p-gutter-sm flex items-start gap-gutter-sm">
            <span
              className="material-symbols-outlined text-error text-[18px] mt-0.5 shrink-0"
              aria-hidden="true"
            >
              warning
            </span>
            <p className="font-body text-body-sm text-on-error-container text-pretty">
              {liveModeLabel
                ? `Signing updates what ${agentName} is authorized to spend on Stellar Testnet.`
                : `Saving here updates your local draft for ${agentName}. On-chain policy changes require an owner-signed Testnet transaction.`}
            </p>
          </div>
        </div>

        <footer className="pt-gutter-sm border-t border-outline-variant flex items-center justify-end gap-gutter-sm">
          <button
            id="modal-cancel-btn"
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-gutter-md py-gutter-xs min-h-[40px] rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-lg hover:bg-surface-container-highest disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            id="modal-save-btn"
            type="button"
            disabled={saving}
            onClick={() => void handleSubmit()}
            className="px-gutter-lg py-gutter-xs min-h-[40px] rounded bg-primary text-on-primary font-label text-label-lg hover:bg-on-primary-container disabled:opacity-60"
          >
            {saving ? 'Signing...' : 'Save Permissions'}
          </button>
        </footer>
      </div>
    </div>
  );
}
