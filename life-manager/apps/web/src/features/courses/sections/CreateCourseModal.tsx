import React from 'react';
import { FuiButton, FuiInput, FuiModal, FuiSelect } from '@hermes/ui';
import {
  COURSE_PROVIDER_LABELS,
  COURSE_STATUS_LABELS,
  type CourseProvider,
  type CourseStatus,
} from '../api';
import type { CoursesData } from '../hooks/useCoursesData';

export interface CreateCourseModalProps {
  data: CoursesData;
}

/** Modal: create a new course. */
export function CreateCourseModal({ data }: CreateCourseModalProps) {
  const {
    createModalOpen,
    setCreateModalOpen,
    courseTitleInput,
    setCourseTitleInput,
    courseProviderInput,
    setCourseProviderInput,
    courseInstructorInput,
    setCourseInstructorInput,
    courseStatusInput,
    setCourseStatusInput,
    courseEstMinutesInput,
    setCourseEstMinutesInput,
    courseRatingInput,
    setCourseRatingInput,
    courseSourceUrlInput,
    setCourseSourceUrlInput,
    handleCreateCourse,
  } = data;

  return (
    <FuiModal
      open={createModalOpen}
      onClose={() => setCreateModalOpen(false)}
      title="CREATE NEW COURSE // SYLLABUS TRACKER"
    >
      <form
        onSubmit={handleCreateCourse}
        style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}
      >
        <FuiInput
          label="COURSE TITLE"
          placeholder="Enter course title..."
          value={courseTitleInput}
          onChange={(e) => setCourseTitleInput(e.target.value)}
          required
        />
        <FuiSelect
          label="PROVIDER"
          value={courseProviderInput}
          onChange={(e) => setCourseProviderInput(e.target.value as CourseProvider)}
          options={(Object.keys(COURSE_PROVIDER_LABELS) as CourseProvider[]).map((p) => ({
            value: p,
            label: COURSE_PROVIDER_LABELS[p],
          }))}
        />
        <FuiInput
          label="INSTRUCTOR / INSTITUTION"
          placeholder="Instructor or institution..."
          value={courseInstructorInput}
          onChange={(e) => setCourseInstructorInput(e.target.value)}
        />
        <FuiSelect
          label="STATUS"
          value={courseStatusInput}
          onChange={(e) => setCourseStatusInput(e.target.value as CourseStatus)}
          options={(Object.keys(COURSE_STATUS_LABELS) as CourseStatus[]).map((s) => ({
            value: s,
            label: COURSE_STATUS_LABELS[s],
          }))}
        />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
          <FuiInput
            label="ESTIMATED TOTAL MINUTES"
            type="number"
            min={0}
            value={courseEstMinutesInput}
            onChange={(e) => setCourseEstMinutesInput(e.target.value)}
          />
          <FuiInput
            label="RATING (1..5)"
            type="number"
            min={1}
            max={5}
            value={courseRatingInput}
            onChange={(e) => setCourseRatingInput(e.target.value)}
          />
        </div>
        <FuiInput
          label="SOURCE URL (OPTIONAL)"
          placeholder="https://..."
          value={courseSourceUrlInput}
          onChange={(e) => setCourseSourceUrlInput(e.target.value)}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
          <FuiButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setCreateModalOpen(false)}
          >
            CANCEL
          </FuiButton>
          <FuiButton
            type="button"
            variant="primary"
            size="sm"
            data-testid="confirm-create-course-btn"
            onClick={(e) => void handleCreateCourse(e)}
          >
            CREATE COURSE
          </FuiButton>
        </div>
      </form>
    </FuiModal>
  );
}
