import React from 'react';
import { FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { DailyPulseCheckinPanel } from './components/DailyPulseCheckinPanel';
import { GuidedRoutineRunnerModal } from './components/GuidedRoutineRunnerModal';
import { IdealWeekBlueprintPanel } from './components/IdealWeekBlueprintPanel';
import { WeeklyReviewWizardPanel } from './components/WeeklyReviewWizardPanel';
import { useRoutinesData, type RoutinesWorkspaceTab } from './hooks/useRoutinesData';
import { CreateRoutineStackForm } from './sections/CreateRoutineStackForm';
import { DayProfileActionBar } from './sections/DayProfileActionBar';
import { RoutinesKpiBadges } from './sections/RoutinesKpiBadges';
import { RoutineStacksPanel } from './sections/RoutineStacksPanel';
import { RoutinesTelemetryStrip } from './sections/RoutinesTelemetryStrip';
import { RoutinesWorkspaceTabs } from './sections/RoutinesWorkspaceTabs';

const WORKSPACE_TABS: ReadonlyArray<{
  id: RoutinesWorkspaceTab;
  label: string;
  code: string;
}> = [
  { id: 'stacks', label: 'ROUTINES & HABIT STACKS', code: 'TAB_01' },
  { id: 'ideal_week', label: '7x24 IDEAL WEEK BLUEPRINT', code: 'TAB_02' },
  { id: 'daily_pulse', label: 'DAILY PULSE CHECK-IN', code: 'TAB_03' },
  { id: 'weekly_review', label: 'WEEKLY REVIEW WIZARD', code: 'TAB_04' },
];

export function RoutinesPage() {
  const data = useRoutinesData();
  const {
    selectedDate,
    setSelectedDate,
    activeProfile,
    activeTab,
    setActiveTab,
    runnerOpen,
    setRunnerOpen,
    runnerStackId,
    setRunnerStackId,
    showNewStackForm,
    setShowNewStackForm,
    newStackName,
    setNewStackName,
    newStackSlot,
    setNewStackSlot,
    newStackProfile,
    setNewStackProfile,
    newStackStartTime,
    setNewStackStartTime,
    routines,
    analytics,
    idealWeek,
    dailyCheckin,
    weeklyReviewSummary,
    logHabitMutation,
    createStackMutation,
    saveIdealWeekMutation,
    saveCheckinMutation,
    exportWeeklyReviewMutation,
    todayLogsByItemId,
    filteredStacks,
    matrix96,
    heatmap365,
    maxCurrentStreak,
    maxLongestStreak,
    liveAdherencePct,
    totalHabitItemsCount,
    handleSelectDayProfile,
  } = data;

  return (
    <div
      data-testid="routines-page"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        borderRadius: '0px',
        maxWidth: '100%',
        boxSizing: 'border-box',
        overflowX: 'hidden',
      }}
    >
      {/* 1. Persistent Top Telemetry, Day Profile Switcher, BinaryDotMatrix8x12 & 365d Heatmap */}
      <FuiPanel
        headerTitle="ROUTINE PLANNING // DAY PROFILES, STREAK TELEMETRY & BIO ADHERENCE"
        headerProps={{
          title: 'ROUTINE PLANNING // DAY PROFILES, STREAK TELEMETRY & BIO ADHERENCE',
          code: 'MOD_08',
          accent: 'phosphor',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            borderRadius: '0px',
          }}
        >
          {/* Day Profile Switcher + Guided Runner + New Stack Action Bar */}
          <DayProfileActionBar
            activeProfile={activeProfile}
            handleSelectDayProfile={handleSelectDayProfile}
            filteredStacks={filteredStacks}
            setRunnerStackId={setRunnerStackId}
            setRunnerOpen={setRunnerOpen}
            setShowNewStackForm={setShowNewStackForm}
          />

          {/* Summary KPI Badges */}
          <RoutinesKpiBadges
            routines={routines}
            totalHabitItemsCount={totalHabitItemsCount}
            activeProfile={activeProfile}
            liveAdherencePct={liveAdherencePct}
            maxCurrentStreak={maxCurrentStreak}
            maxLongestStreak={maxLongestStreak}
          />

          {/* Inline Create Routine Stack Form */}
          {showNewStackForm && (
            <CreateRoutineStackForm
              createStackMutation={createStackMutation}
              newStackName={newStackName}
              setNewStackName={setNewStackName}
              newStackSlot={newStackSlot}
              setNewStackSlot={setNewStackSlot}
              newStackProfile={newStackProfile}
              setNewStackProfile={setNewStackProfile}
              newStackStartTime={newStackStartTime}
              setNewStackStartTime={setNewStackStartTime}
            />
          )}

          {/* Persistent Telemetry Strip: BinaryDotMatrix8x12 (96 cells) + 365d Heatmap + Streak Leaderboard */}
          <RoutinesTelemetryStrip
            matrix96={matrix96}
            liveAdherencePct={liveAdherencePct}
            maxCurrentStreak={maxCurrentStreak}
            heatmap365={heatmap365}
            analytics={analytics}
          />

          {/* Sub-View Workspace Navigation Tabs */}
          <RoutinesWorkspaceTabs
            tabs={WORKSPACE_TABS}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
          />
        </div>
      </FuiPanel>

      {/* 2. Sub-View Panels (Ideal Week Blueprint / Daily Pulse Check-In / Weekly Review Wizard) */}
      {activeTab === 'ideal_week' && (
        <IdealWeekBlueprintPanel
          idealWeek={idealWeek}
          saving={saveIdealWeekMutation.isPending}
          onSaveBlocks={async (blocks) => saveIdealWeekMutation.mutateAsync(blocks)}
        />
      )}

      {activeTab === 'daily_pulse' && (
        <DailyPulseCheckinPanel
          selectedDate={selectedDate}
          onDateChange={setSelectedDate}
          checkin={dailyCheckin}
          saving={saveCheckinMutation.isPending}
          onSaveCheckin={async (date, payload) =>
            saveCheckinMutation.mutateAsync({ date, payload })
          }
        />
      )}

      {activeTab === 'weekly_review' && (
        <WeeklyReviewWizardPanel
          summary={weeklyReviewSummary}
          todayDate={selectedDate}
          exporting={exportWeeklyReviewMutation.isPending}
          onExportReview={async (isoWeek, payload, date) =>
            exportWeeklyReviewMutation.mutateAsync({ isoWeek, payload, date })
          }
        />
      )}

      {/* 3. Routine Stacks & Sequenced Habit Checkoff Deck (Always rendered so stacks/items stay visible across views) */}
      <RoutineStacksPanel data={data} />

      {/* Guided Routine Runner Modal */}
      <GuidedRoutineRunnerModal
        open={runnerOpen}
        onClose={() => setRunnerOpen(false)}
        stacks={filteredStacks.length > 0 ? filteredStacks : routines}
        initialStackId={runnerStackId}
        todayDate={selectedDate}
        todayLogsByItemId={todayLogsByItemId}
        onLogStep={async (payload) => {
          await logHabitMutation.mutateAsync(payload);
        }}
      />
    </div>
  );
}
