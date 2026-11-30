import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import { useTodosData } from './hooks/useTodosData';
import { CapacityMeterSection } from './sections/CapacityMeterSection';
import { LayoutCanvasSection } from './sections/LayoutCanvasSection';
import { QuickCaptureSection } from './sections/QuickCaptureSection';
import { TaskFiltersSection } from './sections/TaskFiltersSection';
import { TaskInspectorSection } from './sections/TaskInspectorSection';

export function TodosPage() {
  const data = useTodosData();

  return (
    <div
      data-testid="todos-page"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        minWidth: 0,
        overflowX: 'hidden',
        borderRadius: '0px',
      }}
    >
      {/* 1. Today Capacity Meter & Top Telemetry Deck */}
      <CapacityMeterSection data={data} />

      {/* 2. Inline NLP Quick-Capture Bar (MUST be first input[type="text"]) + Search Input (input[type="search"]) */}
      <QuickCaptureSection data={data} />

      {/* 3. GTD Smart Perspectives & 3-Layout Switcher Deck */}
      <TaskFiltersSection data={data} />

      {/* 4. Active Layout Canvas (Signal List REF-05, Project Flow REF-04, Eisenhower Matrix) */}
      <LayoutCanvasSection data={data} />

      {/* 5. Task & Dependency & TimeSession Inspector Modal */}
      <TaskInspectorSection data={data} />
    </div>
  );
}
