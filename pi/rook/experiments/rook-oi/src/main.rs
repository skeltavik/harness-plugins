//! Isolated, offline OI Kit evaluation. No credentials, subprocesses or scheduler.
use async_trait::async_trait;
use oi_kit_context_management::{
    CompactionModel, StructuredSummary, Templates, summarize, summary_message,
};
use oi_kit_provider_types::{
    conversation::{
        message::Message,
        token_usage::{ProviderUsage, Usage},
    },
    errors::ProviderError,
};
use rmcp::model::{CallToolResult, ContentBlock};
use std::io::{self, Read};
use std::sync::atomic::{AtomicUsize, Ordering};

const LIMIT: u64 = 128 * 1024;
const REPLY: &str = r#"{"user_intent":["Repair context recovery"],"files":[{"path":"src/kernel/run.ts","summary":"Stop after failure"}],"pending_tasks":["Verify restart"],"next_step":"Run the incident regression"}"#;

fn render(raw: &str) -> Result<String, &'static str> {
    if raw.len() > LIMIT as usize {
        return Err("handoff exceeds 128 KiB");
    }
    let parsed: StructuredSummary =
        serde_json::from_str(raw).map_err(|_| "invalid structured handoff")?;
    if parsed.user_intent.iter().all(|s| s.trim().is_empty())
        || parsed
            .next_step
            .as_deref()
            .is_none_or(|s| s.trim().is_empty())
    {
        return Err("missing goal or next step");
    }
    let text = summary_message(raw, &Templates::default().summary).as_concat_text();
    if text.trim().is_empty() || text.len() > LIMIT as usize {
        return Err("unusable rendered handoff");
    }
    Ok(text)
}

struct Fixture {
    calls: AtomicUsize,
    overflow: bool,
}
#[async_trait]
impl CompactionModel for Fixture {
    async fn complete(
        &self,
        system: &str,
        _messages: &[Message],
    ) -> Result<(Message, ProviderUsage), ProviderError> {
        self.calls.fetch_add(1, Ordering::Relaxed);
        if self.overflow || system.contains("LARGE_TOOL_RESULT") {
            return Err(ProviderError::ContextLengthExceeded(
                "synthetic overflow".into(),
            ));
        }
        Ok((
            Message::assistant().with_text(REPLY),
            ProviderUsage::new("offline".into(), Usage::new(Some(10), Some(10), None)),
        ))
    }
}
async fn exercise(overflow: bool, with_tools: bool) -> (usize, Option<String>) {
    let model = Fixture {
        calls: AtomicUsize::new(0),
        overflow,
    };
    let mut messages = vec![Message::user().with_text("Repair context recovery")];
    if with_tools {
        for i in 0..10 {
            messages.push(Message::user().with_tool_response(
                format!("read_{i}"),
                Ok(CallToolResult::success(vec![ContentBlock::text(
                    "LARGE_TOOL_RESULT",
                )])),
            ));
        }
    }
    let result = summarize(&model, None, &Templates::default(), &messages).await;
    (
        model.calls.load(Ordering::Relaxed),
        result.ok().map(|s| s.message.as_concat_text()),
    )
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), String> {
    match std::env::args().nth(1).as_deref() {
        Some("render") => {
            let mut input = String::new();
            io::stdin()
                .take(LIMIT + 1)
                .read_to_string(&mut input)
                .map_err(|_| "invalid input")?;
            println!("{}", render(&input)?);
        }
        Some("demo") => {
            for (overflow, tools) in [(false, false), (false, true), (true, false), (true, true)] {
                let (calls, text) = exercise(overflow, tools).await;
                println!(
                    "persistent_overflow={overflow} tool_history={tools} requests={calls} summary={}",
                    text.is_some()
                );
            }
        }
        _ => return Err("usage: rook-oi demo | render < handoff.json".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handoff_keeps_file_and_next_step() {
        let text = render(REPLY).unwrap();
        assert!(text.contains("src/kernel/run.ts"));
        assert!(text.contains("Run the incident regression"));
    }
    #[test]
    fn reject_empty_malformed_or_oversized_handoff() {
        for raw in ["", "{}", "not JSON", &"x".repeat(LIMIT as usize + 1)] {
            assert!(render(raw).is_err());
        }
    }
    #[tokio::test]
    async fn no_tools_means_no_overflow_retry() {
        assert_eq!(exercise(true, false).await, (1, None))
    }
    #[tokio::test]
    async fn tool_pruning_is_bounded() {
        assert_eq!(exercise(true, true).await, (5, None));
        let (calls, summary) = exercise(false, true).await;
        assert!((2..=5).contains(&calls));
        assert!(summary.unwrap().contains("Verify restart"));
    }
}
