import React from 'react';
import { FuiButton, FUI_TOKENS } from '@hermes/ui';
import type { CoursesData } from '../hooks/useCoursesData';

export interface OutlineImportFormProps {
  data: CoursesData;
}

/** Syllabus workbench: bulk Markdown outline paste form. */
export function OutlineImportForm({ data }: OutlineImportFormProps) {
  const { outlineText, setOutlineText, outlineError, setOutlineError, handleImportOutline } = data;

  return (
    <form
      onSubmit={handleImportOutline}
      style={{
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        padding: '10px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        borderRadius: '0px',
      }}
    >
      <div style={{ color: FUI_TOKENS.accentOrange, fontWeight: 700 }}>
        BULK SYLLABUS OUTLINE PASTE (MARKDOWN)
      </div>
      <textarea
        data-testid="outline-paste-textarea"
        rows={4}
        placeholder={`## Module 1: Foundations\n- Ownership & Borrowing (20m)\n- Lifetimes & Traits (25m)`}
        value={outlineText}
        onChange={(e) => {
          setOutlineText(e.target.value);
          if (outlineError) setOutlineError(null);
        }}
        style={{
          width: '100%',
          padding: '8px',
          backgroundColor: FUI_TOKENS.bgCarbon,
          color: FUI_TOKENS.inkStark,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          fontFamily: FUI_TOKENS.fontMono,
          fontSize: '12px',
          borderRadius: '0px',
        }}
      />
      {outlineError && (
        <div
          role="alert"
          data-testid="outline-validation-error"
          style={{ color: FUI_TOKENS.accentVermilion, fontSize: '12px' }}
        >
          {outlineError}
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <FuiButton
          type="button"
          size="sm"
          variant="primary"
          data-testid="import-outline-btn"
          disabled={!outlineText.trim()}
          onClick={(e) => void handleImportOutline(e)}
        >
          IMPORT OUTLINE
        </FuiButton>
      </div>
    </form>
  );
}
