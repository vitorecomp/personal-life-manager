//! Service-to-service payloads: the internal event bus (`InternalEvent`, never sent to browsers)
//! and the bodies of the `/internal/*` endpoints each domain service exposes to the others.

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

/// What changed in another domain that a goal's rollup (key-result progress, `progress_pct`)
/// depends on. The goals service resolves each input to the goals it feeds (directly or through a
/// linked key result), so the emitting domain needs no knowledge of goals.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "snake_case")]
pub enum GoalInput {
    /// A goal whose own inputs changed (a task, project, course or routine item linked to it).
    Goal(Uuid),
    /// A project's tasks changed (`linked_project` key results, `projects.goal_id`).
    Project(Uuid),
    /// A routine item was logged or changed (`linked_habit` key results, `routine_items.goal_id`).
    RoutineItem(Uuid),
    /// A course's lessons or progress changed (`linked_course` key results, `courses.goal_id`).
    Course(Uuid),
    /// Portfolio values changed (`linked_finance` key results).
    Finance,
    /// Anything may have changed (mobile sync, startup): recompute every goal.
    All,
}

/// Events between services on their own Redis channel (`hermes:internal:<db>`), separate from the
/// `SystemEvent`s of the SSE stream. Delivery is at-most-once: every consumer recomputes from the
/// database (and fully at startup), so a lost event only delays a derived value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InternalEvent {
    /// Goal rollups may be stale (goals service: rollup worker).
    GoalInputsChanged { inputs: Vec<GoalInput> },
    /// Time sessions of these courses changed; `None` = every course (courses service: study-time
    /// worker recomputes `courses.logged_study_seconds`).
    StudyTimeChanged { course_ids: Option<Vec<Uuid>> },
    /// Daily check-ins of these dates changed outside the routines service (mobile sync); the
    /// routines service re-exports their vault notes.
    DailyCheckinChanged { dates: Vec<NaiveDate> },
}

impl InternalEvent {
    pub fn goal_inputs(inputs: impl IntoIterator<Item = GoalInput>) -> Option<Self> {
        let inputs: Vec<GoalInput> = inputs.into_iter().collect();
        if inputs.is_empty() {
            None
        } else {
            Some(Self::GoalInputsChanged { inputs })
        }
    }

    pub fn study_time(course_ids: impl IntoIterator<Item = Uuid>) -> Option<Self> {
        let mut ids: Vec<Uuid> = course_ids.into_iter().collect();
        ids.sort();
        ids.dedup();
        if ids.is_empty() {
            None
        } else {
            Some(Self::StudyTimeChanged {
                course_ids: Some(ids),
            })
        }
    }
}

/// How the owner runs an MCP tool: a READ tool, or a mutation that returns its undo snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpToolMode {
    Read,
    Mutate,
}

/// `POST /internal/mcp/tools`: run one MCP tool of the receiving service's domain. The autonomy
/// gate (tiers, approvals, Knight policies) already ran in the intelligence service.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpDomainToolRequest {
    pub tool_name: String,
    #[serde(default)]
    pub args: Value,
    pub mode: McpToolMode,
}

/// What a mutating MCP tool changed and how to revert it (`mcp_undo_actions` row contents).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpMutationRecord {
    pub entity_table: Option<String>,
    pub entity_id: Option<String>,
    pub undo_kind: String,
    pub undo_payload: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct McpDomainToolResponse {
    pub result: Value,
    /// Set for `McpToolMode::Mutate`.
    #[serde(default)]
    pub mutation: Option<McpMutationRecord>,
}

/// `POST /internal/undo`: revert one MCP mutation in the domain that owns `undo_kind`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UndoRequest {
    pub undo_kind: String,
    #[serde(default)]
    pub undo_payload: Value,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn internal_events_roundtrip_as_tagged_json() {
        let ev = InternalEvent::goal_inputs([GoalInput::Project(Uuid::nil()), GoalInput::Finance])
            .unwrap();
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["type"], "goal_inputs_changed");
        assert_eq!(json["inputs"][0]["kind"], "project");
        assert_eq!(json["inputs"][1], serde_json::json!({ "kind": "finance" }));
        assert_eq!(serde_json::from_value::<InternalEvent>(json).unwrap(), ev);
        assert!(InternalEvent::goal_inputs([]).is_none());
        assert!(InternalEvent::study_time([]).is_none());
        let st = InternalEvent::study_time([Uuid::nil(), Uuid::nil()]).unwrap();
        assert_eq!(
            st,
            InternalEvent::StudyTimeChanged {
                course_ids: Some(vec![Uuid::nil()])
            }
        );
    }
}
