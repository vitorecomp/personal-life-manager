//! The council: 2-4 knights deliberate on a topic, then the operator turns what they agreed on into
//! quests.
//!
//! `POST /api/guild/council {agent_ids, topic, rounds?}` creates it and starts deliberating: in each
//! round every knight speaks once, in order, each turn a gateway run of that knight (a quest with
//! source `council`, so it goes through the board, the knight's own profile and budget) whose
//! input is the topic and the transcript so far. After the planned rounds the council waits
//! (`open`): `POST …/round` runs one more, `POST …/conclude` drafts the deliverables with one
//! chat-completions call on the main profile (JSON `[{agent_id, title, input}]`, validated), and
//! `POST …/approve {deliverables}` queues them as quests (`create_quest_and_try_start`, source
//! `council`) and writes the minutes to the vault (`Reviews/Council/<date>-<slug>.md`).
//!
//! The rounds run in a background task of the process serving the request (the intelligence
//! service, which also runs the quest dispatcher and the run followers); a council left
//! `deliberating` by a restart is picked up again at startup ([`IntelligenceService::resume_councils`])
//! or by `POST …/round`.

use std::{collections::HashMap, time::Duration};

use chrono::Utc;
use hermes_domain::{
    ApiError, ApproveCouncilRequest, ApproveCouncilResponse, Council, CouncilDeliverable,
    CouncilDetail, CouncilMember, CouncilStatus, CouncilTurn, CouncilTurnStatus,
    CreateCouncilRequest, CreateQuestRequest, QuestSource, QuestStatus, SystemEvent, new_uuid_v7,
};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::gateway_client::GatewayTarget;
use crate::quests::{QUEST_INPUT_MAX_CHARS, QUEST_TITLE_MAX_CHARS, truncate_chars};
use crate::service::IntelligenceService;
use crate::vault::slugify_vault_title;

/// Knights on a council.
pub const COUNCIL_MIN_MEMBERS: usize = 2;
pub const COUNCIL_MAX_MEMBERS: usize = 4;
/// Rounds of a council (planned at creation, plus the ones added with `POST …/round`).
pub const COUNCIL_DEFAULT_ROUNDS: i32 = 2;
pub const COUNCIL_MAX_ROUNDS: i32 = 6;
pub const COUNCIL_TOPIC_MAX_CHARS: usize = 4_000;
/// Longest stored turn.
pub const COUNCIL_TURN_MAX_CHARS: usize = 12_000;
/// Longest transcript handed to a knight or the scribe (the most recent turns are kept).
pub const COUNCIL_TRANSCRIPT_MAX_CHARS: usize = 20_000;
/// Most deliverables of one council.
pub const COUNCIL_MAX_DELIVERABLES: usize = 8;
/// How long a turn may wait for its knight (on the board, then on the gateway).
pub const COUNCIL_TURN_TIMEOUT: Duration = Duration::from_secs(45 * 60);

const COUNCIL_SELECT: &str = "SELECT * FROM guild_councils";

/// The transcript of the turns that have content, oldest first; the most recent part when it is
/// longer than `max_chars`.
pub fn council_transcript(turns: &[CouncilTurn], max_chars: usize) -> String {
    let mut parts: Vec<String> = Vec::new();
    for t in turns {
        if let Some(content) = t
            .content
            .as_deref()
            .map(str::trim)
            .filter(|c| !c.is_empty())
        {
            parts.push(format!("[Round {}] {}: {}", t.round, t.agent_name, content));
        }
    }
    let full = parts.join("\n\n");
    if full.chars().count() <= max_chars {
        return full;
    }
    let tail: String = {
        let chars: Vec<char> = full.chars().collect();
        chars[chars.len() - max_chars..].iter().collect()
    };
    format!("[… earlier turns omitted …]\n{tail}")
}

/// What one knight is asked in a round.
pub fn council_turn_input(
    topic: &str,
    speaker: &str,
    others: &[String],
    round: i32,
    rounds_planned: i32,
    transcript: &str,
) -> String {
    let others = if others.is_empty() {
        "the other knights".to_string()
    } else {
        others.join(", ")
    };
    let so_far = if transcript.trim().is_empty() {
        "You speak first.".to_string()
    } else {
        format!("The council so far:\n\n{transcript}")
    };
    let text = format!(
        "You are {speaker}, sitting on a council of the guild with {others}.\n\
         Topic: {topic}\n\n\
         {so_far}\n\n\
         Round {round} of {rounds_planned}. Speak as {speaker}: give your view in at most 200 words, \
         answer the others where you disagree, and end with the concrete next steps you would take. \
         Answer in plain text; call tools only when the topic needs facts you lack."
    );
    truncate_chars(&text, QUEST_INPUT_MAX_CHARS)
}

/// The JSON value inside a model answer: the answer itself, or the part between the first `open`
/// and the last `close` bracket (code fences and prose around it are ignored).
pub fn extract_json(text: &str, open: char, close: char) -> Option<Value> {
    let t = text.trim();
    if let Ok(v) = serde_json::from_str::<Value>(t) {
        return Some(v);
    }
    let start = t.find(open)?;
    let end = t.rfind(close)?;
    if end <= start {
        return None;
    }
    serde_json::from_str(&t[start..=end]).ok()
}

/// The scribe's deliverables, validated: each for a member (by id, slug or name), with a title and
/// an input; at most [`COUNCIL_MAX_DELIVERABLES`]. `Err` when the answer holds no JSON list.
pub fn parse_deliverables(
    text: &str,
    members: &[CouncilMember],
) -> Result<Vec<CouncilDeliverable>, String> {
    let value = extract_json(text, '[', ']')
        .or_else(|| extract_json(text, '{', '}'))
        .ok_or_else(|| "the answer holds no JSON".to_string())?;
    let items = match value {
        Value::Array(items) => items,
        Value::Object(ref o) => o
            .get("deliverables")
            .or_else(|| o.get("quests"))
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| "the answer holds no list of deliverables".to_string())?,
        _ => return Err("the answer holds no list of deliverables".to_string()),
    };
    let find_member = |raw: &str| -> Option<Uuid> {
        let raw = raw.trim();
        if let Ok(id) = Uuid::parse_str(raw) {
            return members.iter().find(|m| m.id == id).map(|m| m.id);
        }
        members
            .iter()
            .find(|m| m.slug.eq_ignore_ascii_case(raw) || m.name.eq_ignore_ascii_case(raw))
            .map(|m| m.id)
    };
    let mut out = Vec::new();
    for item in items {
        let text_of = |k: &str| {
            item.get(k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        };
        let Some(agent_id) = text_of("agent_id")
            .or_else(|| text_of("agent"))
            .or_else(|| text_of("knight"))
            .and_then(find_member)
        else {
            continue;
        };
        let (Some(title), Some(input)) = (
            text_of("title"),
            text_of("input").or_else(|| text_of("instructions")),
        ) else {
            continue;
        };
        out.push(CouncilDeliverable {
            agent_id,
            title: truncate_chars(title, QUEST_TITLE_MAX_CHARS),
            input: truncate_chars(input, QUEST_INPUT_MAX_CHARS),
        });
        if out.len() >= COUNCIL_MAX_DELIVERABLES {
            break;
        }
    }
    Ok(out)
}

/// The minutes of an approved council (Markdown with front matter).
pub fn render_council_minutes(
    detail: &CouncilDetail,
    approved: &[(CouncilDeliverable, Option<Uuid>)],
    now: chrono::DateTime<Utc>,
) -> String {
    let c = &detail.council;
    let names: Vec<String> = detail.members.iter().map(|m| m.name.clone()).collect();
    let name_of = |id: Uuid| {
        detail
            .members
            .iter()
            .find(|m| m.id == id)
            .map(|m| m.name.clone())
            .unwrap_or_else(|| id.to_string())
    };
    let title = format!(
        "Council: {}",
        truncate_chars(c.topic.lines().next().unwrap_or("").trim(), 80)
    );
    let mut md = format!(
        "---\ntitle: {}\ncreated_at: \"{}\"\ncouncil_id: \"{}\"\nparticipants: {}\ntags: [\"council\", \"guild\"]\n---\n\n# {}\n\n",
        serde_json::to_string(&title).unwrap_or_default(),
        now.to_rfc3339(),
        c.id,
        serde_json::to_string(&names).unwrap_or_else(|_| "[]".to_string()),
        title,
    );
    md.push_str(&format!(
        "**Date:** {} · **Participants:** {} · **Rounds:** {}\n\n## Topic\n\n{}\n",
        now.format("%Y-%m-%d"),
        names.join(", "),
        c.rounds_done,
        c.topic.trim()
    ));
    for round in 1..=c.rounds_done.max(1) {
        let turns: Vec<&CouncilTurn> = detail.turns.iter().filter(|t| t.round == round).collect();
        if turns.is_empty() {
            continue;
        }
        md.push_str(&format!("\n## Round {round}\n"));
        for t in turns {
            let body = match (t.status, t.content.as_deref()) {
                (_, Some(c)) if !c.trim().is_empty() => c.trim().to_string(),
                (CouncilTurnStatus::Skipped, _) | (CouncilTurnStatus::Failed, _) => {
                    format!("_({})_", t.error.as_deref().unwrap_or("did not speak"))
                }
                _ => "_(no answer)_".to_string(),
            };
            md.push_str(&format!("\n### {}\n\n{}\n", t.agent_name, body));
        }
    }
    md.push_str("\n## Decisions\n\n");
    if approved.is_empty() {
        md.push_str("No quests were approved.\n");
    }
    for (i, (d, quest_id)) in approved.iter().enumerate() {
        let quest = quest_id
            .map(|q| format!(" (quest `{q}`)"))
            .unwrap_or_else(|| " (not queued)".to_string());
        md.push_str(&format!(
            "{}. **{}** → {}{}\n\n   > {}\n\n",
            i + 1,
            d.title,
            name_of(d.agent_id),
            quest,
            truncate_chars(&d.input.replace('\n', " "), 600)
        ));
    }
    md
}

impl IntelligenceService {
    async fn fetch_council(&self, id: Uuid) -> Result<Council, ApiError> {
        sqlx::query_as::<_, Council>(&format!("{COUNCIL_SELECT} WHERE id = $1"))
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| ApiError::not_found(format!("Council '{id}' not found")))
    }

    async fn council_turns(&self, id: Uuid) -> Result<Vec<CouncilTurn>, ApiError> {
        Ok(sqlx::query_as::<_, CouncilTurn>(
            "SELECT * FROM guild_council_turns WHERE council_id = $1 ORDER BY round, position",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?)
    }

    async fn council_members(&self, council: &Council) -> Result<Vec<CouncilMember>, ApiError> {
        let rows: Vec<(Uuid, String, String)> =
            sqlx::query_as("SELECT id, slug, name FROM agents WHERE id = ANY($1)")
                .bind(&council.agent_ids)
                .fetch_all(&self.pool)
                .await?;
        let by_id: HashMap<Uuid, (String, String)> =
            rows.into_iter().map(|(id, s, n)| (id, (s, n))).collect();
        Ok(council
            .agent_ids
            .iter()
            .filter_map(|id| {
                by_id.get(id).map(|(slug, name)| CouncilMember {
                    id: *id,
                    slug: slug.clone(),
                    name: name.clone(),
                })
            })
            .collect())
    }

    fn council_running(&self, id: Uuid) -> bool {
        self.council_tasks
            .lock()
            .map(|s| s.contains(&id))
            .unwrap_or(false)
    }

    /// `GET /api/guild/council/{id}`.
    pub async fn get_council(&self, id: Uuid) -> Result<CouncilDetail, ApiError> {
        let council = self.fetch_council(id).await?;
        let members = self.council_members(&council).await?;
        let turns = self.council_turns(id).await?;
        Ok(CouncilDetail {
            running: self.council_running(id),
            council,
            members,
            turns,
        })
    }

    /// `GET /api/guild/council`: the most recent councils.
    pub async fn list_councils(&self, limit: Option<i64>) -> Result<Vec<Council>, ApiError> {
        Ok(sqlx::query_as::<_, Council>(&format!(
            "{COUNCIL_SELECT} ORDER BY created_at DESC LIMIT $1"
        ))
        .bind(limit.unwrap_or(20).clamp(1, 100))
        .fetch_all(&self.pool)
        .await?)
    }

    fn emit_council(&self, council: &Council) {
        self.emit_event(SystemEvent::CouncilUpdated {
            council_id: council.id,
            status: serde_json::to_value(council.status)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_default(),
            rounds_done: council.rounds_done,
            timestamp: Utc::now(),
        });
    }

    async fn set_council_status(
        &self,
        id: Uuid,
        status: CouncilStatus,
        last_error: Option<&str>,
    ) -> Result<Council, ApiError> {
        let council: Council = sqlx::query_as(
            "UPDATE guild_councils SET status = $2, last_error = $3, updated_at = NOW() \
             WHERE id = $1 RETURNING *",
        )
        .bind(id)
        .bind(status)
        .bind(last_error)
        .fetch_one(&self.pool)
        .await?;
        self.emit_council(&council);
        Ok(council)
    }

    /// `POST /api/guild/council`: creates the council and starts its rounds.
    pub async fn create_council(
        &self,
        req: CreateCouncilRequest,
    ) -> Result<CouncilDetail, ApiError> {
        let topic = req.topic.trim();
        if topic.is_empty() {
            return Err(ApiError::bad_request("The council needs a topic"));
        }
        if topic.chars().count() > COUNCIL_TOPIC_MAX_CHARS {
            return Err(ApiError::bad_request(format!(
                "The topic is longer than {COUNCIL_TOPIC_MAX_CHARS} characters"
            )));
        }
        let mut ids: Vec<Uuid> = Vec::new();
        for id in req.agent_ids {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        if !(COUNCIL_MIN_MEMBERS..=COUNCIL_MAX_MEMBERS).contains(&ids.len()) {
            return Err(ApiError::bad_request(format!(
                "A council seats {COUNCIL_MIN_MEMBERS} to {COUNCIL_MAX_MEMBERS} different knights"
            )));
        }
        for id in &ids {
            let telemetry = self.get_agent(*id).await?;
            if telemetry.is_paused {
                return Err(ApiError::conflict(format!(
                    "Knight '{}' is paused (disabled, in the barracks or out of budget)",
                    telemetry.agent.slug
                )));
            }
        }
        let rounds = req.rounds.unwrap_or(COUNCIL_DEFAULT_ROUNDS);
        if !(1..=COUNCIL_MAX_ROUNDS).contains(&rounds) {
            return Err(ApiError::bad_request(format!(
                "rounds must be between 1 and {COUNCIL_MAX_ROUNDS}"
            )));
        }
        let council: Council = sqlx::query_as(
            "INSERT INTO guild_councils (id, topic, agent_ids, rounds_planned, rounds_done, status, \
             created_at, updated_at) \
             VALUES ($1, $2, $3, $4, 0, 'deliberating', NOW(), NOW()) RETURNING *",
        )
        .bind(new_uuid_v7())
        .bind(topic)
        .bind(&ids)
        .bind(rounds)
        .fetch_one(&self.pool)
        .await?;
        self.emit_council(&council);
        self.spawn_council_rounds(council.id);
        self.get_council(council.id).await
    }

    /// `POST /api/guild/council/{id}/round`: one more round (when the council waits), or picks up a
    /// council a restart left deliberating.
    pub async fn council_next_round(&self, id: Uuid) -> Result<CouncilDetail, ApiError> {
        let council = self.fetch_council(id).await?;
        match council.status {
            CouncilStatus::Deliberating => {
                if !self.council_running(id) {
                    self.spawn_council_rounds(id);
                }
                return self.get_council(id).await;
            }
            CouncilStatus::Open | CouncilStatus::Concluded => {}
            CouncilStatus::Concluding => {
                return Err(ApiError::conflict(
                    "The council is drafting its deliverables",
                ));
            }
            CouncilStatus::Approved => {
                return Err(ApiError::conflict("The council is closed (approved)"));
            }
        }
        if council.rounds_done >= COUNCIL_MAX_ROUNDS {
            return Err(ApiError::conflict(format!(
                "A council sits at most {COUNCIL_MAX_ROUNDS} rounds"
            )));
        }
        let updated: Option<Council> = sqlx::query_as(
            "UPDATE guild_councils SET rounds_planned = rounds_done + 1, status = 'deliberating', \
             last_error = NULL, updated_at = NOW() \
             WHERE id = $1 AND status IN ('open', 'concluded') RETURNING *",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(updated) = updated else {
            return Err(ApiError::conflict(
                "The council changed meanwhile; try again",
            ));
        };
        self.emit_council(&updated);
        self.spawn_council_rounds(id);
        self.get_council(id).await
    }

    /// Picks up the councils a restart left deliberating (knight scheduler start).
    pub async fn resume_councils(&self) -> Result<usize, ApiError> {
        let ids: Vec<Uuid> =
            sqlx::query_scalar("SELECT id FROM guild_councils WHERE status = 'deliberating'")
                .fetch_all(&self.pool)
                .await?;
        Ok(ids
            .into_iter()
            .filter(|id| self.spawn_council_rounds(*id))
            .count())
    }

    /// Runs the council's remaining rounds in the background unless this process already does.
    pub fn spawn_council_rounds(&self, id: Uuid) -> bool {
        {
            let Ok(mut set) = self.council_tasks.lock() else {
                return false;
            };
            if !set.insert(id) {
                return false;
            }
        }
        let svc = self.clone();
        tokio::spawn(async move {
            let res = svc.run_council_rounds(id).await;
            if let Err(e) = &res {
                tracing::warn!(council_id = %id, error = %e, "council rounds stopped");
            }
            if let Ok(mut set) = svc.council_tasks.lock() {
                set.remove(&id);
            }
            // Whatever happened, the council waits for the operator now.
            let _ = sqlx::query(
                "UPDATE guild_councils SET status = 'open', last_error = COALESCE($2, last_error), \
                 updated_at = NOW() WHERE id = $1 AND status = 'deliberating'",
            )
            .bind(id)
            .bind(res.err().map(|e| e.message().to_string()))
            .execute(&svc.pool)
            .await;
            if let Ok(council) = svc.fetch_council(id).await {
                svc.emit_council(&council);
            }
        });
        true
    }

    async fn run_council_rounds(&self, id: Uuid) -> Result<(), ApiError> {
        loop {
            let council = self.fetch_council(id).await?;
            if council.status != CouncilStatus::Deliberating
                || council.rounds_done >= council.rounds_planned
            {
                return Ok(());
            }
            let round = council.rounds_done + 1;
            let members = self.council_members(&council).await?;
            for (position, agent_id) in council.agent_ids.iter().enumerate() {
                let member = members.iter().find(|m| m.id == *agent_id);
                let turn = self
                    .ensure_council_turn(&council, round, position as i32, member)
                    .await?;
                if matches!(
                    turn.status,
                    CouncilTurnStatus::Completed
                        | CouncilTurnStatus::Failed
                        | CouncilTurnStatus::Skipped
                ) {
                    continue;
                }
                self.run_council_turn(&council, &members, turn).await?;
            }
            let council: Council = sqlx::query_as(
                "UPDATE guild_councils SET rounds_done = GREATEST(rounds_done, $2), updated_at = NOW() \
                 WHERE id = $1 RETURNING *",
            )
            .bind(id)
            .bind(round)
            .fetch_one(&self.pool)
            .await?;
            self.emit_council(&council);
        }
    }

    async fn ensure_council_turn(
        &self,
        council: &Council,
        round: i32,
        position: i32,
        member: Option<&CouncilMember>,
    ) -> Result<CouncilTurn, ApiError> {
        let (slug, name, status, error) = match member {
            Some(m) => (m.slug.clone(), m.name.clone(), "queued", None),
            None => (
                "unknown".to_string(),
                "A departed knight".to_string(),
                "skipped",
                Some("the knight no longer exists"),
            ),
        };
        sqlx::query(
            "INSERT INTO guild_council_turns (id, council_id, round, position, agent_id, agent_slug, \
             agent_name, status, error, created_at, updated_at, finished_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW(), \
                     CASE WHEN $8 = 'skipped' THEN NOW() END) \
             ON CONFLICT (council_id, round, position) DO NOTHING",
        )
        .bind(new_uuid_v7())
        .bind(council.id)
        .bind(round)
        .bind(position)
        .bind(member.map(|m| m.id))
        .bind(&slug)
        .bind(&name)
        .bind(status)
        .bind(error)
        .execute(&self.pool)
        .await?;
        Ok(sqlx::query_as::<_, CouncilTurn>(
            "SELECT * FROM guild_council_turns WHERE council_id = $1 AND round = $2 AND position = $3",
        )
        .bind(council.id)
        .bind(round)
        .bind(position)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn update_turn(
        &self,
        turn_id: Uuid,
        status: CouncilTurnStatus,
        quest_id: Option<Uuid>,
        run_id: Option<Uuid>,
        content: Option<&str>,
        error: Option<&str>,
    ) -> Result<(), ApiError> {
        let finished = matches!(
            status,
            CouncilTurnStatus::Completed | CouncilTurnStatus::Failed | CouncilTurnStatus::Skipped
        );
        sqlx::query(
            "UPDATE guild_council_turns \
             SET status = $2, quest_id = COALESCE($3, quest_id), run_id = COALESCE($4, run_id), \
                 content = COALESCE($5, content), error = COALESCE($6, error), updated_at = NOW(), \
                 finished_at = CASE WHEN $7 THEN NOW() ELSE finished_at END \
             WHERE id = $1",
        )
        .bind(turn_id)
        .bind(status)
        .bind(quest_id)
        .bind(run_id)
        .bind(content)
        .bind(error)
        .bind(finished)
        .execute(&self.pool)
        .await?;
        if let Ok(council_id) = sqlx::query_scalar::<_, Uuid>(
            "SELECT council_id FROM guild_council_turns WHERE id = $1",
        )
        .bind(turn_id)
        .fetch_one(&self.pool)
        .await
            && let Ok(council) = self.fetch_council(council_id).await
        {
            self.emit_council(&council);
        }
        Ok(())
    }

    /// One knight's turn: queue its quest (unless a previous attempt did), then wait for the run.
    async fn run_council_turn(
        &self,
        council: &Council,
        members: &[CouncilMember],
        turn: CouncilTurn,
    ) -> Result<(), ApiError> {
        let Some(agent_id) = turn.agent_id else {
            return self
                .update_turn(
                    turn.id,
                    CouncilTurnStatus::Skipped,
                    None,
                    None,
                    None,
                    Some("the knight no longer exists"),
                )
                .await;
        };
        let mut rx = self.subscribe_events();
        let quest_id = match turn.quest_id {
            Some(q) => q,
            None => {
                let transcript = council_transcript(
                    &self.council_turns(council.id).await?,
                    COUNCIL_TRANSCRIPT_MAX_CHARS,
                );
                let others: Vec<String> = members
                    .iter()
                    .filter(|m| m.id != agent_id)
                    .map(|m| m.name.clone())
                    .collect();
                let input = council_turn_input(
                    &council.topic,
                    &turn.agent_name,
                    &others,
                    turn.round,
                    council.rounds_planned,
                    &transcript,
                );
                let title = format!(
                    "Council: {} (round {})",
                    truncate_chars(council.topic.lines().next().unwrap_or("").trim(), 60),
                    turn.round
                );
                match self
                    .create_quest_and_try_start(
                        agent_id,
                        CreateQuestRequest {
                            input,
                            session_id: None,
                            title: Some(title),
                        },
                        QuestSource::Council,
                        None,
                    )
                    .await
                {
                    Ok(res) => {
                        let status = if res.run.is_some() {
                            CouncilTurnStatus::Running
                        } else {
                            CouncilTurnStatus::Queued
                        };
                        self.update_turn(
                            turn.id,
                            status,
                            Some(res.quest.id),
                            res.run.as_ref().map(|r| r.id),
                            None,
                            None,
                        )
                        .await?;
                        res.quest.id
                    }
                    Err(e) => {
                        return self
                            .update_turn(
                                turn.id,
                                CouncilTurnStatus::Skipped,
                                None,
                                None,
                                None,
                                Some(e.message()),
                            )
                            .await;
                    }
                }
            }
        };

        let deadline = tokio::time::Instant::now() + COUNCIL_TURN_TIMEOUT;
        let mut marked_running = turn.status == CouncilTurnStatus::Running;
        loop {
            let quest = match self.get_quest(quest_id).await {
                Ok(q) => q,
                Err(_) => {
                    return self
                        .update_turn(
                            turn.id,
                            CouncilTurnStatus::Failed,
                            None,
                            None,
                            None,
                            Some("the quest is gone"),
                        )
                        .await;
                }
            };
            match quest.status {
                QuestStatus::Cancelled => {
                    return self
                        .update_turn(
                            turn.id,
                            CouncilTurnStatus::Skipped,
                            None,
                            None,
                            None,
                            Some("the quest was cancelled"),
                        )
                        .await;
                }
                QuestStatus::Queued => {}
                QuestStatus::Dispatched => {
                    if let Some(run_id) = quest.run_id {
                        let run = self.get_agent_run(run_id).await?;
                        if run.status.is_final() {
                            return if run.status == hermes_domain::AgentRunStatus::Completed {
                                let answer = run
                                    .output_text
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|o| !o.is_empty())
                                    .map(|o| truncate_chars(o, COUNCIL_TURN_MAX_CHARS))
                                    .unwrap_or_else(|| "(no answer)".to_string());
                                self.update_turn(
                                    turn.id,
                                    CouncilTurnStatus::Completed,
                                    None,
                                    Some(run_id),
                                    Some(&answer),
                                    None,
                                )
                                .await
                            } else {
                                let why = run
                                    .error_message
                                    .clone()
                                    .unwrap_or_else(|| format!("the run ended {}", run.status));
                                self.update_turn(
                                    turn.id,
                                    CouncilTurnStatus::Failed,
                                    None,
                                    Some(run_id),
                                    None,
                                    Some(&why),
                                )
                                .await
                            };
                        }
                        if !marked_running {
                            marked_running = true;
                            self.update_turn(
                                turn.id,
                                CouncilTurnStatus::Running,
                                None,
                                Some(run_id),
                                None,
                                None,
                            )
                            .await?;
                        }
                    }
                }
            }
            if tokio::time::Instant::now() >= deadline {
                return self
                    .update_turn(
                        turn.id,
                        CouncilTurnStatus::Failed,
                        None,
                        None,
                        None,
                        Some("timed out waiting for the knight"),
                    )
                    .await;
            }
            tokio::select! {
                _ = rx.recv() => {}
                _ = tokio::time::sleep(Duration::from_millis(1500)) => {}
            }
        }
    }

    /// `POST /api/guild/council/{id}/conclude`: the scribe (one chat completion on the main profile)
    /// drafts the deliverables from the transcript.
    pub async fn conclude_council(&self, id: Uuid) -> Result<CouncilDetail, ApiError> {
        let council = self.fetch_council(id).await?;
        let previous = match council.status {
            CouncilStatus::Open | CouncilStatus::Concluded | CouncilStatus::Concluding => {
                if council.status == CouncilStatus::Concluding {
                    CouncilStatus::Open
                } else {
                    council.status
                }
            }
            CouncilStatus::Deliberating => {
                return Err(ApiError::conflict("The council is still deliberating"));
            }
            CouncilStatus::Approved => {
                return Err(ApiError::conflict("The council is closed (approved)"));
            }
        };
        let turns = self.council_turns(id).await?;
        if !turns
            .iter()
            .any(|t| t.content.as_deref().is_some_and(|c| !c.trim().is_empty()))
        {
            return Err(ApiError::conflict(
                "No knight has spoken yet: nothing to conclude",
            ));
        }
        let members = self.council_members(&council).await?;
        self.set_council_status(id, CouncilStatus::Concluding, None)
            .await?;

        let roster: Vec<String> = members
            .iter()
            .map(|m| format!("- {}: {} ({})", m.id, m.name, m.slug))
            .collect();
        let messages = [
            json!({
                "role": "system",
                "content": format!(
                    "You are the scribe of a council of AI knights. Turn what the council agreed on into quests \
                     (concrete tasks) for its knights. Reply with ONLY a JSON array, no prose and no code fences, \
                     of at most {COUNCIL_MAX_DELIVERABLES} objects {{\"agent_id\": one of the knight ids listed, \
                     \"title\": a short imperative title (max 80 characters), \"input\": the full instructions for \
                     that knight (what to do and when it is done)}}. Reply [] when nothing actionable came out."
                ),
            }),
            json!({
                "role": "user",
                "content": format!(
                    "Topic: {}\n\nKnights:\n{}\n\nDeliberation:\n\n{}",
                    council.topic,
                    roster.join("\n"),
                    council_transcript(&turns, COUNCIL_TRANSCRIPT_MAX_CHARS)
                ),
            }),
        ];
        let answer = self
            .gateway
            .chat_completion(&GatewayTarget::main(), &messages, Some("guild-scribe"))
            .await;
        let parsed = match answer {
            Ok(text) => parse_deliverables(&text, &members).map_err(|e| {
                ApiError::bad_gateway(format!("The scribe's answer is not usable: {e}"))
            }),
            Err(e) => Err(ApiError::bad_gateway(format!(
                "The scribe could not be asked: {e}"
            ))),
        };
        let deliverables = match parsed {
            Ok(d) => d,
            Err(e) => {
                self.set_council_status(id, previous, Some(e.message()))
                    .await?;
                return Err(e);
            }
        };
        let council: Council = sqlx::query_as(
            "UPDATE guild_councils SET status = 'concluded', deliverables = $2, last_error = NULL, \
             concluded_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *",
        )
        .bind(id)
        .bind(serde_json::to_value(&deliverables).unwrap_or_else(|_| json!([])))
        .fetch_one(&self.pool)
        .await?;
        self.emit_council(&council);
        self.get_council(id).await
    }

    /// `POST /api/guild/council/{id}/approve`: queues the approved deliverables as quests (source
    /// `council`) and writes the minutes to the vault.
    pub async fn approve_council(
        &self,
        id: Uuid,
        req: ApproveCouncilRequest,
    ) -> Result<ApproveCouncilResponse, ApiError> {
        let council = self.fetch_council(id).await?;
        if !matches!(
            council.status,
            CouncilStatus::Open | CouncilStatus::Concluded
        ) {
            return Err(ApiError::conflict(match council.status {
                CouncilStatus::Approved => "The council is already approved",
                CouncilStatus::Deliberating => "The council is still deliberating",
                _ => "The council is drafting its deliverables",
            }));
        }
        if req.deliverables.len() > COUNCIL_MAX_DELIVERABLES * 2 {
            return Err(ApiError::bad_request("Too many deliverables"));
        }
        let mut deliverables = Vec::new();
        for d in req.deliverables {
            let title = d.title.trim();
            let input = d.input.trim();
            if title.is_empty() || input.is_empty() {
                return Err(ApiError::bad_request(
                    "Every deliverable needs a title and an input",
                ));
            }
            if input.chars().count() > QUEST_INPUT_MAX_CHARS {
                return Err(ApiError::bad_request(format!(
                    "A deliverable's input is longer than {QUEST_INPUT_MAX_CHARS} characters"
                )));
            }
            // Any knight may take a deliverable (the operator can reassign one).
            self.fetch_raw_agent(d.agent_id).await?;
            deliverables.push(CouncilDeliverable {
                agent_id: d.agent_id,
                title: truncate_chars(title, QUEST_TITLE_MAX_CHARS),
                input: input.to_string(),
            });
        }
        let claimed: Option<Council> = sqlx::query_as(
            "UPDATE guild_councils SET status = 'approved', approved_at = NOW(), deliverables = $2, \
             updated_at = NOW() WHERE id = $1 AND status IN ('open', 'concluded') RETURNING *",
        )
        .bind(id)
        .bind(serde_json::to_value(&deliverables).unwrap_or_else(|_| json!([])))
        .fetch_optional(&self.pool)
        .await?;
        if claimed.is_none() {
            return Err(ApiError::conflict(
                "The council changed meanwhile; try again",
            ));
        }

        let mut quests = Vec::new();
        let mut errors = Vec::new();
        let mut approved: Vec<(CouncilDeliverable, Option<Uuid>)> = Vec::new();
        for d in deliverables {
            match self
                .create_quest_and_try_start(
                    d.agent_id,
                    CreateQuestRequest {
                        input: d.input.clone(),
                        session_id: None,
                        title: Some(d.title.clone()),
                    },
                    QuestSource::Council,
                    None,
                )
                .await
            {
                Ok(res) => {
                    approved.push((d, Some(res.quest.id)));
                    quests.push(res);
                }
                Err(e) => {
                    errors.push(format!("{}: {}", d.title, e.message()));
                    approved.push((d, None));
                }
            }
        }
        let quest_ids: Vec<Uuid> = quests.iter().map(|q| q.quest.id).collect();

        let now = Utc::now();
        let detail = self.get_council(id).await?;
        let minutes = render_council_minutes(&detail, &approved, now);
        let minutes_path = match self.write_council_minutes(&council, &minutes, now).await {
            Ok(path) => Some(path),
            Err(e) => {
                errors.push(format!("minutes: {}", e.message()));
                None
            }
        };
        let council: Council = sqlx::query_as(
            "UPDATE guild_councils SET quest_ids = $2, minutes_path = $3, \
             last_error = $4, updated_at = NOW() WHERE id = $1 RETURNING *",
        )
        .bind(id)
        .bind(&quest_ids)
        .bind(&minutes_path)
        .bind((!errors.is_empty()).then(|| errors.join("; ")))
        .fetch_one(&self.pool)
        .await?;
        self.emit_council(&council);
        Ok(ApproveCouncilResponse {
            council: self.get_council(id).await?,
            quests,
            errors,
            minutes_path,
        })
    }

    /// Writes the minutes to `Reviews/Council/<date>-<slug>.md` (a free name; temporary file +
    /// rename) and indexes them. Returns the vault path.
    async fn write_council_minutes(
        &self,
        council: &Council,
        minutes: &str,
        now: chrono::DateTime<Utc>,
    ) -> Result<String, ApiError> {
        let slug = slugify_vault_title(council.topic.lines().next().unwrap_or("council"));
        let date = now.format("%Y-%m-%d");
        let mut chosen = None;
        for n in 1..=50 {
            let rel = if n == 1 {
                format!("Reviews/Council/{date}-{slug}.md")
            } else {
                format!("Reviews/Council/{date}-{slug}-{n}.md")
            };
            let (path, normalized) = self.resolve_safe_vault_path(&rel, false)?;
            if tokio::fs::symlink_metadata(&path).await.is_err() {
                chosen = Some((path, normalized));
                break;
            }
        }
        let (path, normalized) =
            chosen.ok_or_else(|| ApiError::conflict("No free name for the council minutes"))?;
        let dir = path
            .parent()
            .ok_or_else(|| ApiError::internal("Invalid minutes folder"))?
            .to_path_buf();
        let tmp = dir.join(format!(".tmp-{}.md", new_uuid_v7().simple()));
        {
            use tokio::io::AsyncWriteExt;
            let mut file = tokio::fs::File::create(&tmp)
                .await
                .map_err(|e| ApiError::internal(format!("Cannot write the minutes: {e}")))?;
            file.write_all(minutes.as_bytes())
                .await
                .map_err(|e| ApiError::internal(format!("Cannot write the minutes: {e}")))?;
            file.sync_all()
                .await
                .map_err(|e| ApiError::internal(format!("Cannot write the minutes: {e}")))?;
        }
        if let Err(e) = tokio::fs::rename(&tmp, &path).await {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(ApiError::internal(format!("Cannot write the minutes: {e}")));
        }
        let _ = self.index_vault_note(&normalized, minutes).await;
        Ok(normalized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(n: u128, slug: &str, name: &str) -> CouncilMember {
        CouncilMember {
            id: Uuid::from_u128(n),
            slug: slug.into(),
            name: name.into(),
        }
    }

    fn turn(round: i32, name: &str, content: Option<&str>) -> CouncilTurn {
        let now = Utc::now();
        CouncilTurn {
            id: Uuid::nil(),
            council_id: Uuid::nil(),
            round,
            position: 0,
            agent_id: None,
            agent_slug: String::new(),
            agent_name: name.into(),
            status: CouncilTurnStatus::Completed,
            quest_id: None,
            run_id: None,
            content: content.map(str::to_string),
            error: None,
            created_at: now,
            updated_at: now,
            finished_at: None,
        }
    }

    #[test]
    fn deliverables_are_parsed_and_validated() {
        let members = [
            member(1, "sir-chronos", "Sir Chronos"),
            member(2, "lore-warden-lyra", "Lyra"),
        ];
        let text = format!(
            "Here you go:\n```json\n[{{\"agent_id\":\"{}\",\"title\":\"Plan the week\",\"input\":\"Draft the plan\"}},\
             {{\"agent_id\":\"lore-warden-lyra\",\"title\":\"Summarise notes\",\"input\":\"Read the vault\"}},\
             {{\"agent_id\":\"{}\",\"title\":\"Stranger\",\"input\":\"x\"}},\
             {{\"agent_id\":\"{}\",\"title\":\"\",\"input\":\"no title\"}}]\n```",
            Uuid::from_u128(1),
            Uuid::from_u128(9),
            Uuid::from_u128(1)
        );
        let d = parse_deliverables(&text, &members).unwrap();
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].agent_id, Uuid::from_u128(1));
        assert_eq!(d[1].agent_id, Uuid::from_u128(2));
        assert_eq!(d[1].title, "Summarise notes");
        assert_eq!(parse_deliverables("[]", &members).unwrap(), vec![]);
        assert!(parse_deliverables("no json at all", &members).is_err());
        let wrapped =
            r#"{"deliverables":[{"agent":"Sir Chronos","title":"T","instructions":"I"}]}"#;
        assert_eq!(parse_deliverables(wrapped, &members).unwrap().len(), 1);
    }

    #[test]
    fn transcript_and_turn_input() {
        let turns = [
            turn(1, "Sir Chronos", Some("Ship on Friday.")),
            turn(1, "Lyra", None),
            turn(2, "Lyra", Some("Friday is too soon.")),
        ];
        let t = council_transcript(&turns, 10_000);
        assert_eq!(
            t,
            "[Round 1] Sir Chronos: Ship on Friday.\n\n[Round 2] Lyra: Friday is too soon."
        );
        let short = council_transcript(&turns, 20);
        assert!(short.starts_with("[… earlier turns omitted …]\n"));
        assert!(short.ends_with("Friday is too soon."));

        let first = council_turn_input("Release plan", "Lyra", &["Sir Chronos".into()], 1, 2, "");
        assert!(
            first.contains("You are Lyra, sitting on a council of the guild with Sir Chronos.")
        );
        assert!(first.contains("You speak first."));
        assert!(first.contains("Round 1 of 2."));
        let later = council_turn_input("Release plan", "Lyra", &[], 2, 2, &t);
        assert!(later.contains("The council so far:\n\n[Round 1] Sir Chronos"));
    }
}
