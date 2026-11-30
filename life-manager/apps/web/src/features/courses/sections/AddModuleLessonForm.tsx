import React from 'react';
import { FuiButton, FuiInput, FuiSelect, FUI_TOKENS } from '@hermes/ui';
import { safeFiniteNumber, type CourseSyllabusResponse } from '../api';
import type { CoursesData } from '../hooks/useCoursesData';

export interface AddModuleLessonFormProps {
  data: CoursesData;
  selectedSyllabus: CourseSyllabusResponse;
}

/** Syllabus workbench: quick add module / lesson. */
export function AddModuleLessonForm({ data, selectedSyllabus }: AddModuleLessonFormProps) {
  const {
    newModuleTitle,
    setNewModuleTitle,
    newLessonModuleId,
    setNewLessonModuleId,
    newLessonTitle,
    setNewLessonTitle,
    newLessonDuration,
    setNewLessonDuration,
    createModuleMutation,
    createLessonMutation,
  } = data;

  return (
    <div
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
      <div style={{ color: FUI_TOKENS.accentCyan, fontWeight: 700 }}>
        ADD MODULE / LESSON
      </div>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }}>
        <div style={{ flex: 1 }}>
          <FuiInput
            label="NEW MODULE TITLE"
            placeholder="Module 2: Consensus"
            value={newModuleTitle}
            onChange={(e) => setNewModuleTitle(e.target.value)}
          />
        </div>
        <FuiButton
          type="button"
          size="sm"
          variant="secondary"
          data-testid="add-module-btn"
          onClick={async () => {
            const clean = newModuleTitle.trim();
            if (!clean || !selectedSyllabus.id) return;
            try {
              await createModuleMutation.mutateAsync({
                courseId: selectedSyllabus.id,
                title: clean,
              });
              setNewModuleTitle('');
            } catch {
              // Ignore error
            }
          }}
        >
          + MODULE
        </FuiButton>
      </div>

      {selectedSyllabus.modules.length > 0 && (
        <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: '140px' }}>
            <FuiSelect
              label="TARGET MODULE"
              value={newLessonModuleId || selectedSyllabus.modules[0]!.id}
              onChange={(e) => setNewLessonModuleId(e.target.value)}
              options={selectedSyllabus.modules.map((m) => ({
                value: m.id,
                label: m.title,
              }))}
            />
          </div>
          <div style={{ flex: 1, minWidth: '140px' }}>
            <FuiInput
              label="NEW LESSON TITLE"
              placeholder="Raft Leader Election"
              value={newLessonTitle}
              onChange={(e) => setNewLessonTitle(e.target.value)}
            />
          </div>
          <div style={{ width: '90px' }}>
            <FuiInput
              label="MINS"
              type="number"
              min={1}
              value={newLessonDuration}
              onChange={(e) => setNewLessonDuration(e.target.value)}
            />
          </div>
          <FuiButton
            type="button"
            size="sm"
            variant="secondary"
            data-testid="add-lesson-btn"
            onClick={async () => {
              const clean = newLessonTitle.trim();
              const modId = newLessonModuleId || selectedSyllabus.modules[0]?.id;
              if (!clean || !modId) return;
              try {
                await createLessonMutation.mutateAsync({
                  moduleId: modId,
                  title: clean,
                  duration_minutes: Math.max(
                    1,
                    Math.round(safeFiniteNumber(newLessonDuration, 25)),
                  ),
                });
                setNewLessonTitle('');
              } catch {
                // Ignore error
              }
            }}
          >
            + LESSON
          </FuiButton>
        </div>
      )}
    </div>
  );
}
