import React from 'react';
import { FuiPanel } from '@hermes/ui';
import type { CourseSyllabusResponse } from '../api';
import type { CoursesData } from '../hooks/useCoursesData';
import { AddModuleLessonForm } from './AddModuleLessonForm';
import { LessonNotesWorkbench } from './LessonNotesWorkbench';
import { OutlineImportForm } from './OutlineImportForm';
import { SyllabusModuleTree } from './SyllabusModuleTree';

export interface SyllabusWorkbenchSectionProps {
  data: CoursesData;
  selectedSyllabus: CourseSyllabusResponse;
}

/**
 * 2-level syllabus drawer of the selected course: modules -> lessons tree on the left; outline
 * import, module/lesson quick add and the active lesson's notes on the right.
 */
export function SyllabusWorkbenchSection({ data, selectedSyllabus }: SyllabusWorkbenchSectionProps) {
  const { activeLesson } = data;

  return (
    <FuiPanel
      surface="carbon"
      data-testid="course-syllabus-drawer"
      headerTitle={`2-LEVEL SYLLABUS WORKBENCH // ${selectedSyllabus.title.toUpperCase()} (${selectedSyllabus.completion_forecast_label})`}
      headerProps={{
        title: `2-LEVEL SYLLABUS WORKBENCH // ${selectedSyllabus.title.toUpperCase()} (${selectedSyllabus.completion_forecast_label})`,
        code: 'SYLLABUS',
        accent: 'phosphor',
      }}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: '14px',
          borderRadius: '0px',
        }}
      >
        {/* Left Column: Modules -> Lessons Tree */}
        <SyllabusModuleTree data={data} selectedSyllabus={selectedSyllabus} />

        {/* Right Column: Bulk Outline Importer + Module/Lesson Add + Active Lesson Notes */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', borderRadius: '0px' }}>
          {/* Bulk Markdown Outline Paste Form */}
          <OutlineImportForm data={data} />

          {/* Quick Add Module & Lesson */}
          <AddModuleLessonForm data={data} selectedSyllabus={selectedSyllabus} />

          {/* Active Lesson Takeaway Workbench */}
          {activeLesson && <LessonNotesWorkbench data={data} activeLesson={activeLesson} />}
        </div>
      </div>
    </FuiPanel>
  );
}
