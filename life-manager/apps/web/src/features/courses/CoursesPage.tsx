import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import { useCoursesData } from './hooks/useCoursesData';
import { CourseCatalogSection } from './sections/CourseCatalogSection';
import { CoursesHeaderSection } from './sections/CoursesHeaderSection';
import { CreateCourseModal } from './sections/CreateCourseModal';
import { SpacedReviewsSection } from './sections/SpacedReviewsSection';
import { SyllabusWorkbenchSection } from './sections/SyllabusWorkbenchSection';
import { YoutubeImportModal } from './sections/YoutubeImportModal';

export function CoursesPage() {
  const data = useCoursesData();
  const { selectedSyllabus } = data;

  return (
    <div
      data-testid="courses-page"
      style={{
        flex: 1,
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        borderRadius: '0px',
      }}
    >
      {/* Top Command Header & WIP Telemetry */}
      <CoursesHeaderSection data={data} />

      {/* Course Catalog Cards with REF-10 Segmented Battery Capsule & Play Trigger */}
      <CourseCatalogSection data={data} />

      {/* 2-Level Syllabus Drawer / Detail Workbench & Bulk Outline Importer */}
      {selectedSyllabus && (
        <SyllabusWorkbenchSection data={data} selectedSyllabus={selectedSyllabus} />
      )}

      {/* 7d / 30d / 90d Spaced Review Prompts Queue */}
      <SpacedReviewsSection data={data} />

      {/* Modal: Create New Course */}
      <CreateCourseModal data={data} />

      {/* Modal: Read-Only YouTube Playlist Importer */}
      <YoutubeImportModal data={data} />
    </div>
  );
}
