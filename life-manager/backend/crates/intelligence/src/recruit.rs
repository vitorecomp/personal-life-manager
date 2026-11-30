//! Recruit: a gateway session (a visitor) becomes a knight, or a knight takes it over.
//!
//! `POST /api/hermes/gateway/sessions/{id}/recruit`:
//! - `{mode: "new_knight"}`: one chat-completions call on the main profile reads the session's
//!   messages and drafts a knight `{name, archetype, gender, instructions}`; nothing is saved (the
//!   forge shows the draft and saves it).
//! - `{mode: "hand_to", agent_id, input?}`: the knight owns the session from now on
//!   (`session_meta.owner_agent_id`, so it leaves the tavern) and a quest (source `recruit`)
//!   continues it. A champion's runs live in its own profile's store, where the session does not
//!   exist: its quest carries a copy of the transcript instead, and the session stays a visitor.

use hermes_domain::{
    ApiError, CreateQuestRequest, KnightArchetype, KnightGender, QuestSource, RecruitDraft,
    RecruitMode, RecruitRequest, RecruitResponse,
};
use serde_json::{Value, json};

use crate::council::extract_json;
use crate::gateway_client::GatewayTarget;
use crate::knights::KNIGHT_BRIEFING_MAX_CHARS;
use crate::quests::{QUEST_INPUT_MAX_CHARS, truncate_chars};
use crate::service::IntelligenceService;

/// Longest transcript read from a session (its most recent part).
pub const RECRUIT_TRANSCRIPT_MAX_CHARS: usize = 16_000;
/// Longest drafted knight name.
pub const RECRUIT_NAME_MAX_CHARS: usize = 60;
/// Input of a hand-over quest when none is given.
pub const DEFAULT_HAND_OVER_INPUT: &str = "You are taking over this conversation. Review what was said so far and continue helping with what was asked.";

/// The user / assistant messages of a gateway messages page as a transcript (most recent part when
/// longer than `max_chars`).
pub fn session_transcript(page: &Value, max_chars: usize) -> String {
    let rows = page
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| page.get("messages").and_then(Value::as_array))
        .or_else(|| page.as_array())
        .cloned()
        .unwrap_or_default();
    let mut lines = Vec::new();
    for m in rows {
        let role = m.get("role").and_then(Value::as_str).unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let content = match m.get("content") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(parts)) => parts
                .iter()
                .filter_map(|p| p.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join(""),
            _ => String::new(),
        };
        let content = content.trim();
        if content.is_empty() {
            continue;
        }
        let who = if role == "user" { "User" } else { "Hermes" };
        lines.push(format!("{who}: {content}"));
    }
    let full = lines.join("\n\n");
    let count = full.chars().count();
    if count <= max_chars {
        return full;
    }
    let tail: String = full.chars().skip(count - max_chars).collect();
    format!("[… earlier messages omitted …]\n{tail}")
}

fn parse_archetype(raw: &str) -> Option<KnightArchetype> {
    let t = raw.trim();
    serde_json::from_value(json!(t)).ok().or_else(|| {
        serde_json::from_value(json!(t.to_ascii_lowercase().replace([' ', '-'], "_"))).ok()
    })
}

fn parse_gender(raw: &str) -> Option<KnightGender> {
    serde_json::from_value(json!(raw.trim().to_ascii_lowercase())).ok()
}

/// The drafted knight in a model answer, normalized: a name (default "Recruit"), a known archetype
/// (default lore warden), a gender (default male) and the instructions (required).
pub fn parse_recruit_draft(text: &str, session_id: &str) -> Result<RecruitDraft, String> {
    let value = extract_json(text, '{', '}')
        .ok_or_else(|| "the answer holds no JSON object".to_string())?;
    let field = |k: &str| {
        value
            .get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let instructions = field("instructions")
        .or_else(|| field("system_prompt"))
        .or_else(|| field("soul"))
        .ok_or_else(|| "the draft has no instructions".to_string())?;
    Ok(RecruitDraft {
        name: truncate_chars(field("name").unwrap_or("Recruit"), RECRUIT_NAME_MAX_CHARS),
        archetype: field("archetype")
            .and_then(parse_archetype)
            .unwrap_or(KnightArchetype::LoreWarden),
        gender: field("gender").and_then(parse_gender).unwrap_or_default(),
        instructions: truncate_chars(instructions, KNIGHT_BRIEFING_MAX_CHARS),
        source_session_id: session_id.to_string(),
    })
}

impl IntelligenceService {
    /// `POST /api/hermes/gateway/sessions/{id}/recruit`.
    pub async fn recruit_from_session(
        &self,
        session_id: &str,
        req: RecruitRequest,
    ) -> Result<RecruitResponse, ApiError> {
        let session_id = session_id.trim();
        if session_id.is_empty() || session_id.len() > 256 {
            return Err(ApiError::bad_request("Invalid session id"));
        }
        match req.mode {
            RecruitMode::NewKnight => {
                let draft = self.draft_knight_from_session(session_id).await?;
                Ok(RecruitResponse {
                    mode: RecruitMode::NewKnight,
                    draft: Some(draft),
                    quest: None,
                    transcript_copied: false,
                })
            }
            RecruitMode::HandTo => {
                let lookup = req
                    .agent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|a| !a.is_empty())
                    .ok_or_else(|| ApiError::bad_request("hand_to needs agent_id"))?;
                let agent = self.fetch_raw_agent(lookup).await?;
                let input = req
                    .input
                    .as_deref()
                    .map(str::trim)
                    .filter(|i| !i.is_empty())
                    .unwrap_or(DEFAULT_HAND_OVER_INPUT)
                    .to_string();
                let session = self.get_gateway_session(session_id).await?;
                let title = format!(
                    "Take over: {}",
                    session.title.as_deref().unwrap_or(session_id)
                );
                if agent.is_champion {
                    let page = self
                        .gateway_session_messages(session_id, Some(200), None, Some("oldest"))
                        .await?;
                    let transcript = session_transcript(&page, RECRUIT_TRANSCRIPT_MAX_CHARS);
                    let input = truncate_chars(
                        &format!(
                            "{input}\n\nThe conversation so far (gateway session {session_id}):\n\n{transcript}"
                        ),
                        QUEST_INPUT_MAX_CHARS,
                    );
                    let quest = self
                        .create_quest_and_try_start(
                            agent.id,
                            CreateQuestRequest {
                                input,
                                session_id: None,
                                title: Some(title),
                            },
                            QuestSource::Recruit,
                            None,
                        )
                        .await?;
                    return Ok(RecruitResponse {
                        mode: RecruitMode::HandTo,
                        draft: None,
                        quest: Some(quest),
                        transcript_copied: true,
                    });
                }
                // Checked before the owner changes (a paused knight refuses quests).
                let telemetry = self.get_agent(agent.id).await?;
                if telemetry.is_paused {
                    return Err(ApiError::conflict(format!(
                        "Knight '{}' is paused (disabled, in the barracks or out of budget)",
                        agent.slug
                    )));
                }
                sqlx::query(
                    "INSERT INTO session_meta (gateway_session_id, owner_agent_id, origin, created_at, updated_at) \
                     VALUES ($1, $2, 'recruit', NOW(), NOW()) \
                     ON CONFLICT (gateway_session_id) DO UPDATE \
                     SET owner_agent_id = EXCLUDED.owner_agent_id, updated_at = NOW()",
                )
                .bind(session_id)
                .bind(agent.id)
                .execute(&self.pool)
                .await?;
                let quest = self
                    .create_quest_and_try_start(
                        agent.id,
                        CreateQuestRequest {
                            input,
                            session_id: Some(session_id.to_string()),
                            title: Some(title),
                        },
                        QuestSource::Recruit,
                        None,
                    )
                    .await?;
                Ok(RecruitResponse {
                    mode: RecruitMode::HandTo,
                    draft: None,
                    quest: Some(quest),
                    transcript_copied: false,
                })
            }
        }
    }

    async fn draft_knight_from_session(&self, session_id: &str) -> Result<RecruitDraft, ApiError> {
        let page = self
            .gateway_session_messages(session_id, Some(200), None, Some("oldest"))
            .await?;
        let transcript = session_transcript(&page, RECRUIT_TRANSCRIPT_MAX_CHARS);
        if transcript.trim().is_empty() {
            return Err(ApiError::conflict(
                "The session has no messages to draft a knight from",
            ));
        }
        let messages = [
            json!({
                "role": "system",
                "content": "You design knights (AI agents) for the guild of a personal life manager. From the \
                            conversation, draft a knight that would do this kind of work from now on. Reply with ONLY \
                            a JSON object, no prose and no code fences: {\"name\": a short knight name, \
                            \"archetype\": one of paladin | vanguard | lore_warden | inquisitor | artificer, \
                            \"gender\": male | female, \"instructions\": the knight's standing system prompt in the \
                            second person (80-250 words): its job, how it works, what it reports}."
            }),
            json!({ "role": "user", "content": format!("Conversation:\n\n{transcript}") }),
        ];
        let text = self
            .gateway
            .chat_completion(&GatewayTarget::main(), &messages, Some("guild-recruiter"))
            .await
            .map_err(|e| ApiError::bad_gateway(format!("The recruiter could not be asked: {e}")))?;
        parse_recruit_draft(&text, session_id).map_err(|e| {
            ApiError::bad_gateway(format!("The recruiter's answer is not usable: {e}"))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drafts_are_parsed_and_normalized() {
        let d = parse_recruit_draft(
            "```json\n{\"name\":\"Quartermaster Bram\",\"archetype\":\"Lore Warden\",\"gender\":\"Female\",\"instructions\":\"You keep the pantry list.\"}\n```",
            "s1",
        )
        .unwrap();
        assert_eq!(d.name, "Quartermaster Bram");
        assert_eq!(d.archetype, KnightArchetype::LoreWarden);
        assert_eq!(d.gender, KnightGender::Female);
        assert_eq!(d.instructions, "You keep the pantry list.");
        assert_eq!(d.source_session_id, "s1");

        let d =
            parse_recruit_draft(r#"{"archetype":"wizard","instructions":"Do it."}"#, "s2").unwrap();
        assert_eq!(d.name, "Recruit");
        assert_eq!(d.archetype, KnightArchetype::LoreWarden);
        assert_eq!(d.gender, KnightGender::Male);
        assert_eq!(
            parse_recruit_draft(r#"{"archetype":"ranger","instructions":"x"}"#, "s")
                .unwrap()
                .archetype,
            KnightArchetype::Vanguard
        );
        assert!(parse_recruit_draft(r#"{"name":"No soul"}"#, "s").is_err());
        assert!(parse_recruit_draft("nothing", "s").is_err());
    }

    #[test]
    fn transcripts_keep_user_and_assistant_text() {
        let page = json!({ "data": [
            { "role": "system", "content": "secret system prompt" },
            { "role": "user", "content": "Plan my groceries" },
            { "role": "tool", "content": "{...}" },
            { "role": "assistant", "content": [{ "type": "text", "text": "Here is a list." }] },
            { "role": "assistant", "content": null },
        ]});
        assert_eq!(
            session_transcript(&page, 1000),
            "User: Plan my groceries\n\nHermes: Here is a list."
        );
        let short = session_transcript(&page, 10);
        assert!(short.starts_with("[… earlier messages omitted …]\n"));
    }
}
