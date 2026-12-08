//! 跨维度统一时间轴合并引擎（用户交互、控制台异常、API/失败请求、问题现场）。

use crate::format::budget::slice_chars;
use crate::format::element::{format_interaction_line, squash_whitespace};
use crate::format::time::{format_duration, format_relative_time};
use crate::format::url::{
    format_url_for_line, is_telemetry_url, matches_any_pattern, split_or_patterns,
    DEFAULT_URL_LINE_MAX_CHARS,
};
use crate::pack::session_pack::{LoadedSessionPack, NormalizedIssueScene};
use crate::pack::types::js_num;
use crate::query::console::console_fold_signature;
use indexmap::IndexMap;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

#[derive(Debug, Default, Clone)]
pub struct TimelineQueryOptions {
    pub around_scene_id: Option<String>,
    pub from_ms: Option<f64>,
    pub to_ms: Option<f64>,
    pub window_ms: Option<f64>,
    pub kinds: Option<Vec<String>>,
    pub include_all_console: bool,
    pub include_all_network: bool,
    pub limit: Option<usize>,
    pub include_pre_recording: bool,
    pub exclude_url: Option<String>,
    pub include_telemetry: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEventItem {
    pub kind: String,
    #[serde(serialize_with = "js_num::serialize")]
    pub epoch_ms: f64,
    #[serde(serialize_with = "js_num::serialize")]
    pub relative_ms: f64,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineQueryResult {
    pub window_description: String,
    pub total_matched: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor_warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pre_recording_omitted: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub telemetry_skipped: Option<usize>,
    pub events: Vec<TimelineEventItem>,
}

fn scene_anchor_rel(pack: &LoadedSessionPack, s: &NormalizedIssueScene) -> Option<f64> {
    let anchor_epoch = s
        .scene
        .selection_started_at_epoch_ms
        .or(s.scene.observed_at_epoch_ms)
        .or_else(|| {
            s.scene
                .sequence_context
                .as_ref()
                .and_then(|sc| sc.anchor_epoch_ms)
        });
    pack.to_relative_ms(anchor_epoch)
}

fn parse_relative_ms_literal(trimmed: &str) -> Option<f64> {
    if trimmed.len() >= 3 && trimmed[trimmed.len() - 2..].eq_ignore_ascii_case("ms") {
        let num = trimmed[..trimmed.len() - 2].trim().parse::<f64>().ok()?;
        return num.is_finite().then_some(num);
    }
    if trimmed.len() >= 2 && trimmed[trimmed.len() - 1..].eq_ignore_ascii_case("s") {
        let num = trimmed[..trimmed.len() - 1].trim().parse::<f64>().ok()?;
        return (num * 1000.0).is_finite().then_some(num * 1000.0);
    }
    None
}

fn resolve_timeline_anchor(pack: &LoadedSessionPack, raw: &str) -> Option<(String, f64)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let scenes = pack.get_issue_scenes();

    // 1. 显式 `scene:N` 语法（1-based），仅查 scenes，绝不跨查网络/交互或回退到 scenes[0]
    if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("scene:") {
        let num_str = trimmed[6..].trim();
        let n = num_str.parse::<isize>().ok()?;
        if n < 1 {
            return None;
        }
        let target_idx = (n - 1) as usize;
        let scene = scenes
            .iter()
            .find(|s| s.index == target_idx || s.id == trimmed)?;
        let rel = scene_anchor_rel(pack, scene)?;
        return Some((format!("scene \"{}\"", scene.id), rel));
    }

    // 2. 精确匹配 scene ID 或 0-based index
    if let Some(scene) = scenes
        .iter()
        .find(|s| s.id == trimmed || s.index.to_string() == trimmed)
    {
        if let Some(rel) = scene_anchor_rel(pack, scene) {
            return Some((format!("scene \"{}\"", scene.id), rel));
        }
    }

    // 3. 匹配 interaction#<idx> 或 interaction.id
    let interactions = pack.get_interactions();
    if trimmed.len() > 12 && trimmed[..12].eq_ignore_ascii_case("interaction#") {
        if let Ok(idx) = trimmed[12..].trim().parse::<usize>() {
            if let Some(item) = interactions.get(idx) {
                if let Some(rel) = pack.to_relative_ms(item.created_at).or(item.elapsed_ms) {
                    return Some((format!("interaction #{idx}"), rel));
                }
            }
        }
    } else if let Some((idx, item)) = interactions
        .iter()
        .enumerate()
        .find(|(_, item)| item.id.as_deref() == Some(trimmed))
    {
        if let Some(rel) = pack.to_relative_ms(item.created_at).or(item.elapsed_ms) {
            return Some((format!("interaction #{idx}"), rel));
        }
    }

    // 4. 匹配网络请求 ID（精确匹配，或 >=4 字符非纯短数字的后缀匹配）
    let net_entries = pack.get_network_entries();
    let allow_suffix = trimmed.len() >= 4 && !trimmed.chars().all(|c| c.is_ascii_digit());
    let matched_net = net_entries.iter().find(|e| e.id == trimmed).or_else(|| {
        if allow_suffix {
            net_entries.iter().find(|e| e.id.ends_with(trimmed))
        } else {
            None
        }
    });
    if let Some(net) = matched_net {
        if let Some(rel) = pack.to_relative_ms(net.created_at) {
            return Some((format!("request \"{}\"", net.id), rel));
        }
    }

    // 5. 相对时间戳字面量（如 +12000ms、-500ms、12.5s）
    if let Some(rel) = parse_relative_ms_literal(trimmed) {
        return Some((trimmed.to_string(), rel));
    }

    None
}

pub fn query_timeline(
    pack: &LoadedSessionPack,
    options: &TimelineQueryOptions,
) -> TimelineQueryResult {
    let allowed_kinds: HashSet<String> = match options.kinds.as_ref() {
        Some(k) if !k.is_empty() => k.iter().map(|s| s.to_lowercase()).collect(),
        _ => ["interaction", "console", "network", "scene"]
            .into_iter()
            .map(String::from)
            .collect(),
    };

    let mut from_rel_ms = options.from_ms;
    let mut to_rel_ms = options.to_ms;
    let mut window_description = "Full session timeline".to_string();
    let mut anchor_warning: Option<String> = None;
    let mut anchor_rel_ms: Option<f64> = None;

    if let Some(raw_around) = options
        .around_scene_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some((label, rel)) = resolve_timeline_anchor(pack, raw_around) {
            anchor_rel_ms = Some(rel);
            let win = options.window_ms.unwrap_or(15000.0);
            from_rel_ms = Some(rel - win);
            to_rel_ms = Some(rel + (win / 3.0).floor().min(5000.0));
            window_description = format!(
                "Around {label} ({} .. {})",
                format_relative_time(from_rel_ms),
                format_relative_time(to_rel_ms)
            );
        } else {
            anchor_warning = Some(format!(
                "Anchor \"{raw_around}\" not found in scenes, interactions, network entries, or timestamps; showing full timeline instead."
            ));
            window_description =
                format!("Full session timeline (WARNING: anchor \"{raw_around}\" not found)");
        }
    } else if from_rel_ms.is_none() && to_rel_ms.is_none() && options.window_ms.is_some() {
        if let Some(first_scene) = pack.get_issue_scenes().first() {
            if let Some(rel) = scene_anchor_rel(pack, first_scene) {
                anchor_rel_ms = Some(rel);
                let win = options.window_ms.unwrap_or(15000.0);
                from_rel_ms = Some(rel - win);
                to_rel_ms = Some(rel + (win / 3.0).floor().min(5000.0));
                window_description = format!(
                    "Around scene \"{}\" ({} .. {})",
                    first_scene.id,
                    format_relative_time(from_rel_ms),
                    format_relative_time(to_rel_ms)
                );
            }
        }
    } else if from_rel_ms.is_some() || to_rel_ms.is_some() {
        window_description = format!(
            "Range {} .. {}",
            format_relative_time(Some(from_rel_ms.unwrap_or(0.0))),
            format_relative_time(to_rel_ms)
        );
    }

    let include_pre = options.include_pre_recording
        || options.from_ms.is_some_and(|v| v < 0.0)
        || options.to_ms.is_some_and(|v| v < 0.0)
        || anchor_rel_ms.is_some_and(|v| v < 0.0);
    let exclude_patterns = options
        .exclude_url
        .as_deref()
        .map(split_or_patterns)
        .unwrap_or_default();

    let mut pre_recording_omitted = 0usize;
    let mut telemetry_skipped = 0usize;
    let mut events = Vec::new();

    let mut in_window = |rel: f64| -> bool {
        if let Some(from) = from_rel_ms {
            if rel < from {
                return false;
            }
        }
        if let Some(to) = to_rel_ms {
            if rel > to {
                return false;
            }
        }
        if !include_pre && rel < 0.0 {
            pre_recording_omitted += 1;
            return false;
        }
        true
    };

    if allowed_kinds.contains("interaction") {
        for (idx, item) in pack.get_interactions().iter().enumerate() {
            let rel = pack
                .to_relative_ms(item.created_at)
                .or(item.elapsed_ms)
                .unwrap_or(0.0);
            if !in_window(rel) {
                continue;
            }
            let epoch = item.created_at.unwrap_or_else(|| pack.to_epoch_ms(rel));
            events.push(TimelineEventItem {
                kind: "interaction".to_string(),
                epoch_ms: epoch,
                relative_ms: rel,
                ref_id: Some(Value::from(idx)),
                summary: format_interaction_line(item, idx, Some(rel)),
            });
        }
    }

    if allowed_kinds.contains("console") {
        struct FoldedConsole<'a> {
            epoch: f64,
            rel: f64,
            ref_id: Value,
            level: String,
            text: String,
            count: usize,
            _phantom: std::marker::PhantomData<&'a ()>,
        }
        let mut folded_console: IndexMap<String, FoldedConsole<'_>> = IndexMap::new();

        for (idx, log) in pack.get_console_entries().iter().enumerate() {
            let level = log.level.as_deref().unwrap_or("log").to_lowercase();
            if !options.include_all_console
                && level != "error"
                && level != "warning"
                && level != "warn"
            {
                continue;
            }
            let rel = pack.to_relative_ms(log.created_at).unwrap_or(0.0);
            if !in_window(rel) {
                continue;
            }
            let epoch = log.created_at.unwrap_or_else(|| pack.to_epoch_ms(rel));
            let text_clean = squash_whitespace(log.text.as_deref().unwrap_or(""));
            let url = log.url.as_deref().or(log.source.as_deref());
            let sig = console_fold_signature(&level, url, &text_clean);
            if let Some(ex) = folded_console.get_mut(&sig) {
                ex.count += 1;
            } else {
                let text = slice_chars(&text_clean, 140).to_string();
                let ref_id = match log.id.as_ref() {
                    Some(id) => Value::String(id.clone()),
                    None => Value::from(idx),
                };
                folded_console.insert(
                    sig,
                    FoldedConsole {
                        epoch,
                        rel,
                        ref_id,
                        level,
                        text,
                        count: 1,
                        _phantom: std::marker::PhantomData,
                    },
                );
            }
        }

        for fc in folded_console.into_values() {
            let repeat_suffix = if fc.count > 1 {
                format!(" [x{}]", fc.count)
            } else {
                String::new()
            };
            events.push(TimelineEventItem {
                kind: "console".to_string(),
                epoch_ms: fc.epoch,
                relative_ms: fc.rel,
                ref_id: Some(fc.ref_id),
                summary: format!(
                    "{} [console.{}] {}{repeat_suffix}",
                    format_relative_time(Some(fc.rel)),
                    fc.level,
                    fc.text
                ),
            });
        }
    }

    if allowed_kinds.contains("network") {
        for entry in pack.get_network_entries() {
            if !options.include_telemetry && is_telemetry_url(&entry.url) {
                telemetry_skipped += 1;
                continue;
            }
            if !exclude_patterns.is_empty()
                && matches_any_pattern(&entry.url.to_lowercase(), &exclude_patterns)
            {
                continue;
            }
            let status = entry.status.unwrap_or(0);
            let is_failure = entry.is_failure();
            let rtype = entry.r#type.as_deref().unwrap_or("").to_lowercase();
            let is_api_call = matches!(rtype.as_str(), "xhr" | "fetch" | "document");
            if !options.include_all_network && !is_failure && !is_api_call {
                continue;
            }
            let rel = pack.to_relative_ms(entry.created_at).unwrap_or(0.0);
            if !in_window(rel) {
                continue;
            }
            let epoch = entry.created_at.unwrap_or_else(|| pack.to_epoch_ms(rel));
            let method = entry.method.as_deref().unwrap_or("GET");
            let dur = format_duration(entry.duration_ms);
            let status_tag = if is_failure {
                if status == 0 {
                    "!ERR".to_string()
                } else {
                    format!("!{status}")
                }
            } else {
                status.to_string()
            };
            events.push(TimelineEventItem {
                kind: "network".to_string(),
                epoch_ms: epoch,
                relative_ms: rel,
                ref_id: Some(Value::String(entry.id.clone())),
                summary: format!(
                    "{} [net {method} {status_tag} {dur}] {} (id={})",
                    format_relative_time(Some(rel)),
                    format_url_for_line(&entry.url, DEFAULT_URL_LINE_MAX_CHARS),
                    entry.id
                ),
            });
        }
    }

    if allowed_kinds.contains("scene") {
        for s in pack.get_issue_scenes() {
            let epoch_opt = s
                .scene
                .selection_started_at_epoch_ms
                .or(s.scene.observed_at_epoch_ms);
            let rel = pack.to_relative_ms(epoch_opt).unwrap_or(0.0);
            if !in_window(rel) {
                continue;
            }
            let epoch = epoch_opt.unwrap_or_else(|| pack.to_epoch_ms(rel));
            let actual = s
                .scene
                .narrative
                .as_ref()
                .and_then(|n| n.actual.as_deref())
                .unwrap_or("(no narrative)");
            events.push(TimelineEventItem {
                kind: "scene".to_string(),
                epoch_ms: epoch,
                relative_ms: rel,
                ref_id: Some(Value::String(s.id.clone())),
                summary: format!(
                    "{} [ISSUE SCENE {}] actual=\"{actual}\"",
                    format_relative_time(Some(rel)),
                    s.id
                ),
            });
        }
    }

    events.sort_by(|a, b| {
        a.relative_ms
            .partial_cmp(&b.relative_ms)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let limit = options.limit.unwrap_or(80);
    let total_matched = events.len();
    events.truncate(limit);

    TimelineQueryResult {
        window_description,
        total_matched,
        anchor_warning,
        pre_recording_omitted: (pre_recording_omitted > 0).then_some(pre_recording_omitted),
        telemetry_skipped: (telemetry_skipped > 0).then_some(telemetry_skipped),
        events,
    }
}
