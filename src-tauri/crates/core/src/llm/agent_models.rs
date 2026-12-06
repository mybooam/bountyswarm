//! Prioritas provider per agen — port `src/llm/agentModels.ts`.
//!
//! Dibaca dari `TEAM.modelPriority` (mis. Planner: `gemini:free`,
//! `ollama:local`). Entri bukan-LLM (mis. `codex:cli`) dilewati.
//! Ollama SELALU jadi cadangan terakhir bila belum tercantum.

use super::ProviderId;
use crate::agents::team::{AgentId, TEAM};

fn known_provider(name: &str) -> Option<ProviderId> {
    match name.to_ascii_lowercase().as_str() {
        "gemini" => Some(ProviderId::Gemini),
        "deepseek" => Some(ProviderId::Deepseek),
        "ollama" => Some(ProviderId::Ollama),
        "claude" => Some(ProviderId::Claude),
        _ => None,
    }
}

pub fn priority_for(agent_id: AgentId) -> Vec<ProviderId> {
    let mut out: Vec<ProviderId> = Vec::new();
    if let Some(agent) = TEAM.iter().find(|a| a.id == agent_id) {
        for entry in agent.model_priority {
            let name = entry.split(':').next().unwrap_or("");
            if let Some(provider) = known_provider(name) {
                if !out.contains(&provider) {
                    out.push(provider);
                }
            }
        }
    }
    if !out.contains(&ProviderId::Ollama) {
        out.push(ProviderId::Ollama);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::team::AgentId;

    #[test]
    fn planner_priority_is_verbatim() {
        assert_eq!(
            priority_for(AgentId::Planner),
            vec![ProviderId::Gemini, ProviderId::Ollama]
        );
    }

    #[test]
    fn executor_skips_non_llm_entry_and_appends_ollama() {
        // TEAM executor: ['deepseek:cheap', 'codex:cli'] → codex dilewati,
        // ollama ditambahkan terakhir.
        assert_eq!(
            priority_for(AgentId::Executor),
            vec![ProviderId::Deepseek, ProviderId::Ollama]
        );
    }

    #[test]
    fn analyst_priority_is_verbatim() {
        assert_eq!(
            priority_for(AgentId::Analyst),
            vec![ProviderId::Deepseek, ProviderId::Ollama]
        );
    }

    #[test]
    fn reporter_priority_is_verbatim() {
        assert_eq!(
            priority_for(AgentId::Reporter),
            vec![ProviderId::Claude, ProviderId::Gemini, ProviderId::Ollama]
        );
    }
}
