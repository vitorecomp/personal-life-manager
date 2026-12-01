import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import { FIXED_INCOME_INDEXES, FIXED_INCOME_INDEX_LABELS, type FixedIncomeIndex } from '../portfolioModel';
import { INPUT_STYLE } from '../financeStyles';

export interface FixedIncomeValues {
  fi_index: FixedIncomeIndex | '';
  fi_rate_pct: string;
  fi_start_date: string;
  fi_maturity_date: string;
}

export const EMPTY_FIXED_INCOME: FixedIncomeValues = {
  fi_index: '',
  fi_rate_pct: '',
  fi_start_date: '',
  fi_maturity_date: '',
};

/** The asset payload's fixed-income fields (all `null` when no index is chosen). */
export function fixedIncomePayload(values: FixedIncomeValues): {
  fi_index: FixedIncomeIndex | null;
  fi_rate_pct: string | null;
  fi_start_date: string | null;
  fi_maturity_date: string | null;
} {
  if (!values.fi_index) {
    return { fi_index: null, fi_rate_pct: null, fi_start_date: null, fi_maturity_date: null };
  }
  const rate = values.fi_rate_pct.trim().replace(',', '.');
  return {
    fi_index: values.fi_index,
    fi_rate_pct: rate && Number.isFinite(Number(rate)) ? rate : null,
    fi_start_date: values.fi_start_date || null,
    fi_maturity_date: values.fi_maturity_date || null,
  };
}

const LABEL_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  fontSize: '12px',
  borderRadius: '0px',
};

const RATE_HINT: Record<FixedIncomeIndex, string> = {
  cdi: 'e.g. 110 (% of CDI)',
  ipca: 'e.g. 6.5 (IPCA + 6.5% a.a.)',
  prefixed: 'e.g. 12.4 (% a.a.)',
};

/**
 * Bank fixed income (CDB / LCI / LCA): index, rate and dates. Tesouro Direto titles need none of
 * this (they are valued from Tesouro's official prices by name, e.g. `TESOURO IPCA+ 2029`).
 */
export function FixedIncomeFields({
  values,
  onChange,
  testIdPrefix,
}: {
  values: FixedIncomeValues;
  onChange: (next: FixedIncomeValues) => void;
  testIdPrefix: string;
}) {
  const set = (patch: Partial<FixedIncomeValues>) => onChange({ ...values, ...patch });
  return (
    <fieldset
      data-testid={`${testIdPrefix}-fixed-income`}
      style={{
        gridColumn: '1 / -1',
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
        gap: '8px',
        margin: 0,
        padding: '8px',
        border: `1px dashed ${FUI_TOKENS.borderHairline}`,
        borderRadius: '0px',
      }}
    >
      <legend style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, padding: '0 4px' }}>
        BANK FIXED INCOME (CDB / LCI / LCA) — LEAVE EMPTY FOR TESOURO DIRETO
      </legend>
      <label style={LABEL_STYLE}>
        <span>INDEX</span>
        <select
          data-testid={`${testIdPrefix}-fi-index-select`}
          value={values.fi_index}
          onChange={(e) => set({ fi_index: e.target.value as FixedIncomeIndex | '' })}
          style={INPUT_STYLE}
        >
          <option value="">— NONE —</option>
          {FIXED_INCOME_INDEXES.map((idx) => (
            <option key={idx} value={idx}>
              {FIXED_INCOME_INDEX_LABELS[idx]}
            </option>
          ))}
        </select>
      </label>
      <label style={LABEL_STYLE}>
        <span>RATE (%)</span>
        <input
          type="text"
          inputMode="decimal"
          data-testid={`${testIdPrefix}-fi-rate-input`}
          value={values.fi_rate_pct}
          disabled={!values.fi_index}
          placeholder={values.fi_index ? RATE_HINT[values.fi_index] : ''}
          onChange={(e) => set({ fi_rate_pct: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      <label style={LABEL_STYLE}>
        <span>START DATE</span>
        <input
          type="date"
          data-testid={`${testIdPrefix}-fi-start-input`}
          value={values.fi_start_date}
          disabled={!values.fi_index}
          onChange={(e) => set({ fi_start_date: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      <label style={LABEL_STYLE}>
        <span>MATURITY DATE</span>
        <input
          type="date"
          data-testid={`${testIdPrefix}-fi-maturity-input`}
          value={values.fi_maturity_date}
          disabled={!values.fi_index}
          onChange={(e) => set({ fi_maturity_date: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
    </fieldset>
  );
}
