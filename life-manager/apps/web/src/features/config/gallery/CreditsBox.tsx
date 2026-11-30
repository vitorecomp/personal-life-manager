import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  GALLERY_CREDITS_QUERY_KEY,
  addGalleryCredits,
  galleryErrorMessage,
  type GalleryCredits,
} from './galleryApi';
import { CREDITS_ADD_MAX, creditReasonLabel, formatCreditDelta, shortDate } from './galleryModel';

const ADD_MAX = CREDITS_ADD_MAX;

/**
 * Credits: 1 credit = 1 character with 16 pose generations. [+ ADD CHARACTERS] tops the balance up
 * (the operator's own budget for the image model); the log shows what spent or refunded each credit.
 */
export function CreditsBox({
  credits,
  loading,
  error,
  onOpenAsset,
}: {
  credits: GalleryCredits | undefined;
  loading: boolean;
  error: unknown;
  onOpenAsset: (assetId: string) => void;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [amount, setAmount] = useState(5);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);

  const add = useMutation({
    mutationFn: (n: number) => addGalleryCredits(n),
    onSuccess: (next, n) => {
      queryClient.setQueryData(GALLERY_CREDITS_QUERY_KEY, (prev: GalleryCredits | undefined) =>
        next.log.length > 0 || !prev ? next : { ...prev, balance: next.balance },
      );
      void queryClient.invalidateQueries({ queryKey: GALLERY_CREDITS_QUERY_KEY });
      setStatus({ text: `Added ${n} character${n === 1 ? '' : 's'}.`, error: false });
      setAdding(false);
    },
    onError: (e) => setStatus({ text: galleryErrorMessage(e), error: true }),
  });

  const valid = Number.isInteger(amount) && amount >= 1 && amount <= ADD_MAX;

  return (
    <section className="plm-gallery-box" data-testid="char-gallery-credits" aria-label="Gallery credits">
      <div className="plm-gallery-box__title">
        <span>CREDITS</span>
        <span className="plm-gallery-note">1 = 1 character · {credits?.poses_per_credit ?? 16} poses</span>
      </div>
      {loading && <span className="plm-gallery-note">Loading…</span>}
      {Boolean(error) && !credits && (
        <div className="plm-gallery-error" role="alert">
          Could not load the credits: {galleryErrorMessage(error)}
        </div>
      )}
      {credits && (
        <div className="plm-gallery-balance">
          <strong data-testid="char-gallery-balance">{credits.balance}</strong>
          <span className="plm-gallery-note">CHARACTER{credits.balance === 1 ? '' : 'S'} LEFT</span>
        </div>
      )}
      {credits && !credits.generator_configured && (
        <span className="plm-gallery-error" data-testid="char-gallery-not-configured">
          Image generation is not configured: set NANOBANANA_API in .env.
        </span>
      )}
      {credits && credits.daily_limit !== null && (
        <span className="plm-gallery-note" data-testid="char-gallery-daily-limit">
          Daily image limit: {credits.generations_left_today ?? '—'} of {credits.daily_limit} left today (a hard cap over credits).
        </span>
      )}
      {adding ? (
        <div className="plm-gallery-row">
          <input
            className="plm-gallery-input"
            style={{ width: 80 }}
            type="number"
            min={1}
            max={ADD_MAX}
            aria-label="Characters to add"
            data-testid="char-gallery-add-amount"
            value={amount}
            onChange={(e) => setAmount(Number(e.target.value))}
          />
          <button
            type="button"
            className="plm-gallery-btn plm-gallery-btn--primary"
            data-testid="char-gallery-add-confirm"
            disabled={!valid || add.isPending}
            onClick={() => add.mutate(amount)}
          >
            {add.isPending ? '[ADDING…]' : '[ADD]'}
          </button>
          <button type="button" className="plm-gallery-btn plm-gallery-btn--ghost" onClick={() => setAdding(false)}>
            [CANCEL]
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="plm-gallery-btn"
          data-testid="char-gallery-add-credits"
          onClick={() => {
            setStatus(null);
            setAdding(true);
          }}
        >
          [+ ADD CHARACTERS]
        </button>
      )}
      {status && (
        <span role="status" className={status.error ? 'plm-gallery-error' : 'plm-gallery-note'} data-testid="char-gallery-credits-status">
          {status.text}
        </span>
      )}
      <div className="plm-gallery-box__title" style={{ color: '#8a909e', marginTop: 4 }}>
        <span>USAGE LOG</span>
      </div>
      <div className="plm-gallery-scroll">
        {credits && credits.log.length === 0 && <span className="plm-gallery-note">No credit used yet.</span>}
        {credits && credits.log.length > 0 && (
          <table className="plm-gallery-log" data-testid="char-gallery-credit-log">
            <tbody>
              {credits.log.map((e) => (
                <tr key={e.id}>
                  <td className="plm-gallery-log__delta" style={{ color: e.delta >= 0 ? '#a8f040' : '#f87c18' }}>
                    {formatCreditDelta(e.delta)}
                  </td>
                  <td>
                    <div>{creditReasonLabel(e.reason)}</div>
                    {e.note && <div className="plm-gallery-note">{e.note}</div>}
                    <div className="plm-gallery-note">
                      {shortDate(e.at)}
                      {e.asset_id && (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="plm-gallery-btn plm-gallery-btn--ghost plm-gallery-btn--small"
                            style={{ padding: 0, minHeight: 0 }}
                            onClick={() => onOpenAsset(e.asset_id!)}
                          >
                            view
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
