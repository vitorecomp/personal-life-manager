import { FUI_TOKENS } from '@hermes/ui';
import type { FinanceData } from '../hooks/useFinanceData';

type FinanceBannersProps = Pick<FinanceData, 'errorBanner' | 'statusBanner'>;

/** Error and status feedback banners. */
export function FinanceBanners({
  errorBanner,
  statusBanner,
}: FinanceBannersProps) {
  return (
    <>
      {errorBanner && (
        <div
          role="alert"
          data-testid="finance-error-banner"
          style={{
            padding: '8px 12px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${FUI_TOKENS.accentVermilion}`,
            color: FUI_TOKENS.accentVermilion,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          [ERROR // MOD_11]: {errorBanner}
        </div>
      )}

      {statusBanner && (
        <div
          data-testid="finance-status-banner"
          style={{
            padding: '8px 12px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${FUI_TOKENS.accentPhosphor}`,
            color: FUI_TOKENS.accentPhosphor,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          [OK // MOD_11]: {statusBanner}
        </div>
      )}
    </>
  );
}
