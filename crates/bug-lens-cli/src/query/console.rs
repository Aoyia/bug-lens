//! 控制台日志检索、SourceMap 位置解析与堆栈格式化引擎。

use crate::error::{CliError, CliResult};
use crate::format::budget::slice_chars;
use crate::format::element::squash_whitespace;
use crate::format::time::format_relative_time;
use crate::pack::session_pack::LoadedSessionPack;
use crate::pack::types::{js_num, StackTraceField};
use indexmap::IndexMap;
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Debug, Default, Clone)]
pub struct ConsoleQueryOptions {
    pub levels: Option<Vec<String>>,
    pub search: Option<String>,
    pub regex: Option<String>,
    pub from_ms: Option<f64>,
    pub to_ms: Option<f64>,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
    pub unfold: bool,
    pub include_pre_recording: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleQueryItem {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(
        skip_serializing_if = "Option::is_none",
        serialize_with = "js_num::serialize_opt"
    )]
    pub relative_ms: Option<f64>,
    pub level: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_mapped: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stack: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat_count: Option<usize>,
    #[serde(
        skip_serializing_if = "Option::is_none",
        serialize_with = "js_num::serialize_opt"
    )]
    pub last_relative_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleQueryResult {
    pub total_entries: usize,
    pub matched_count: usize,
    pub offset: usize,
    pub limit: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_matched_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pre_recording_skipped: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pre_recording_error_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folded: Option<bool>,
    pub items: Vec<ConsoleQueryItem>,
}

fn uuid_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
            .expect("valid uuid regex")
    })
}

fn epoch_ms_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b1[678]\d{11}\b").expect("valid epoch regex"))
}

fn duration_ms_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b\d+(?:\.\d+)?ms\b").expect("valid ms regex"))
}

/// 生成控制台去重折叠签名：归一化动态 UUID、13 位毫秒时间戳与毫秒耗时。
pub fn console_fold_signature(level: &str, location: Option<&str>, text: &str) -> String {
    let r1 = uuid_regex().replace_all(text, "<UUID>");
    let r2 = epoch_ms_regex().replace_all(&r1, "<TS>");
    let r3 = duration_ms_regex().replace_all(&r2, "<MS>");
    let squashed = squash_whitespace(&r3);
    let prefix = slice_chars(&squashed, 240);
    format!("{}|{}|{prefix}", level.to_lowercase(), location.unwrap_or(""))
}

pub fn normalize_stack_trace(
    stack_trace: Option<&StackTraceField>,
    fallback_stack: Option<&str>,
) -> Option<String> {
    match stack_trace {
        Some(StackTraceField::Text(s)) if !s.trim().is_empty() => Some(s.clone()),
        Some(StackTraceField::Frames(frames)) if !frames.is_empty() => {
            let joined = frames
                .iter()
                .map(|f| {
                    let fn_name = f
                        .function_name
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("<anonymous>");
                    let loc = match f.source_mapped_location.as_ref() {
                        Some(sm)
                            if sm.resolved == Some(true)
                                && sm.original_file.as_deref().is_some_and(|s| !s.is_empty()) =>
                        {
                            format!(
                                "{}:{}",
                                sm.original_file.as_deref().unwrap_or("?"),
                                sm.original_line.unwrap_or(0)
                            )
                        }
                        _ => format!(
                            "{}:{}",
                            f.url.as_deref().unwrap_or("?"),
                            f.line_number.unwrap_or(0)
                        ),
                    };
                    format!("at {fn_name} ({loc})")
                })
                .collect::<Vec<_>>()
                .join("\n");
            Some(joined)
        }
        _ => fallback_stack.map(|s| s.to_string()),
    }
}

pub fn query_console(
    pack: &LoadedSessionPack,
    options: &ConsoleQueryOptions,
) -> CliResult<ConsoleQueryResult> {
    let entries = pack.get_console_entries();
    let level_set: Option<HashSet<String>> = options.levels.as_ref().and_then(|lvls| {
        if lvls.is_empty() {
            return None;
        }
        let mut set = HashSet::new();
        for l in lvls {
            let lower = l.to_lowercase();
            if lower == "warn" || lower == "warning" {
                set.insert("warn".to_string());
                set.insert("warning".to_string());
            } else {
                set.insert(lower);
            }
        }
        Some(set)
    });

    let search_lower = options.search.as_ref().map(|s| s.to_lowercase());
    let regex_obj = match options.regex.as_deref() {
        Some(pat) => Some(
            RegexBuilder::new(pat)
                .case_insensitive(true)
                .build()
                .map_err(|err| CliError::new(format!("INVALID_REGEX: {err}")))?,
        ),
        None => None,
    };

    let include_pre = options.include_pre_recording
        || options.from_ms.is_some_and(|v| v < 0.0)
        || options.to_ms.is_some_and(|v| v < 0.0);

    let mut matched = Vec::new();
    let mut pre_recording_skipped = 0usize;
    let mut pre_recording_error_count = 0usize;

    for (index, entry) in entries.iter().enumerate() {
        let level = entry.level.as_deref().unwrap_or("log").to_lowercase();
        if let Some(ref set) = level_set {
            if !set.contains(&level) {
                continue;
            }
        }

        let text = entry.text.as_deref().unwrap_or("").to_string();
        let url = entry
            .url
            .as_deref()
            .or(entry.source.as_deref())
            .unwrap_or("");
        let stack_str = normalize_stack_trace(entry.stack_trace.as_ref(), entry.stack.as_deref());
        let haystack = format!("{text}\n{url}\n{}", stack_str.as_deref().unwrap_or(""));

        if let Some(ref needle) = search_lower {
            if !haystack.to_lowercase().contains(needle) {
                continue;
            }
        }
        if let Some(ref re) = regex_obj {
            if !re.is_match(&haystack) {
                continue;
            }
        }

        let rel_ms = pack.to_relative_ms(entry.created_at);
        if !include_pre && rel_ms.is_some_and(|r| r < 0.0) {
            pre_recording_skipped += 1;
            if level == "error" {
                pre_recording_error_count += 1;
            }
            continue;
        }
        if let (Some(from_ms), Some(r)) = (options.from_ms, rel_ms) {
            if r < from_ms {
                continue;
            }
        }
        if let (Some(to_ms), Some(r)) = (options.to_ms, rel_ms) {
            if r > to_ms {
                continue;
            }
        }

        let location = if !url.is_empty() {
            Some(match entry.line_number {
                Some(ln) => format!("{url}:{ln}"),
                None => url.to_string(),
            })
        } else {
            None
        };

        let source_mapped = entry.source_mapped_location.as_ref().and_then(|sm| {
            if sm.resolved == Some(true) {
                if let Some(orig_file) = sm.original_file.as_deref().filter(|s| !s.is_empty()) {
                    let line = sm.original_line.unwrap_or(0);
                    let col_part = match sm.original_column {
                        Some(c) => format!(":{c}"),
                        None => String::new(),
                    };
                    let fn_part = sm
                        .original_function_name
                        .as_deref()
                        .or(sm.original_name.as_deref())
                        .filter(|s| !s.is_empty())
                        .map(|f| format!(" ({f})"))
                        .unwrap_or_default();
                    return Some(format!("{orig_file}:{line}{col_part}{fn_part}"));
                }
            }
            None
        });

        matched.push(ConsoleQueryItem {
            index,
            id: entry.id.clone(),
            relative_ms: rel_ms,
            level,
            text,
            location,
            source_mapped,
            stack: stack_str,
            repeat_count: None,
            last_relative_ms: None,
        });
    }

    let raw_count = matched.len();
    let final_matched = if !options.unfold {
        let mut by_sig: IndexMap<String, usize> = IndexMap::new();
        let mut folded_items: Vec<ConsoleQueryItem> = Vec::with_capacity(matched.len());
        for item in matched {
            let sig = console_fold_signature(&item.level, item.location.as_deref(), &item.text);
            if let Some(&pos) = by_sig.get(&sig) {
                let target = &mut folded_items[pos];
                target.repeat_count = Some(target.repeat_count.unwrap_or(1) + 1);
                if item.relative_ms.is_some() {
                    target.last_relative_ms = item.relative_ms;
                }
                if target.stack.is_none() && item.stack.is_some() {
                    target.stack = item.stack;
                }
            } else {
                by_sig.insert(sig, folded_items.len());
                folded_items.push(item);
            }
        }
        folded_items
    } else {
        matched
    };

    let offset = options.offset.unwrap_or(0);
    let limit = options.limit.unwrap_or(50).max(1);
    let matched_count = final_matched.len();
    let did_fold = !options.unfold && raw_count > matched_count;
    let items = final_matched.into_iter().skip(offset).take(limit).collect();

    Ok(ConsoleQueryResult {
        total_entries: entries.len(),
        matched_count,
        offset,
        limit,
        raw_matched_count: did_fold.then_some(raw_count),
        pre_recording_skipped: (pre_recording_skipped > 0).then_some(pre_recording_skipped),
        pre_recording_error_count: (pre_recording_skipped > 0)
            .then_some(pre_recording_error_count),
        folded: did_fold.then_some(true),
        items,
    })
}

/// 按可选续行上限格式化单条控制台日志：
/// - 将 `[xN]` 置首行 `[LEVEL]` 后，并在起止展示文本相同时省略重复范围（只显示 `[xN]`）；
/// - 将 `item.text` 拆分为首行 `headline` 与续行，当 `max_text_extra_lines` 为 `Some(limit)` 时仅输出前 `limit` 行续行。
pub fn format_console_item_with_limit(
    item: &ConsoleQueryItem,
    max_text_extra_lines: Option<usize>,
) -> (String, bool) {
    let time_str = format_relative_time(item.relative_ms);
    let loc_part = if let Some(ref sm) = item.source_mapped {
        format!(
            " ({} -> {sm})",
            item.location.as_deref().unwrap_or("?")
        )
    } else if let Some(ref loc) = item.location {
        format!(" ({loc})")
    } else {
        String::new()
    };
    let repeat_part = match item.repeat_count {
        Some(n) if n > 1 => {
            let end_str = item
                .last_relative_ms
                .map(|v| format_relative_time(Some(v)));
            match end_str {
                Some(ref end) if end != &time_str => format!(" [x{n} | {time_str}..{end}]"),
                _ => format!(" [x{n}]"),
            }
        }
        _ => String::new(),
    };

    let mut raw_lines = item.text.split('\n').map(|l| l.trim_end_matches('\r'));
    let headline = raw_lines.next().unwrap_or("");
    let mut extra_lines: Vec<&str> = raw_lines.collect();
    while extra_lines.last().is_some_and(|l| l.trim().is_empty()) {
        extra_lines.pop();
    }

    let mut out = format!(
        "[#{}] {time_str} [{}]{repeat_part} {headline}{loc_part}",
        item.index,
        item.level.to_uppercase(),
    );
    let mut truncated = false;

    if !extra_lines.is_empty() {
        let total_extra = extra_lines.len();
        let show_count = match max_text_extra_lines {
            Some(limit) if total_extra > limit => {
                truncated = true;
                limit
            }
            _ => total_extra,
        };
        for l in extra_lines.into_iter().take(show_count) {
            out.push_str("\n    ");
            out.push_str(l.trim());
        }
        if total_extra > show_count {
            let omitted = total_extra - show_count;
            out.push_str(&format!(
                "\n    … (+{omitted} more lines; run query_console for full trace)"
            ));
        }
    }

    if let Some(ref stack) = item.stack {
        let all_frames: Vec<&str> = stack
            .split('\n')
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .collect();
        if !all_frames.is_empty() {
            let total_frames = all_frames.len();
            let take_frames = total_frames.min(5);
            for l in all_frames.into_iter().take(take_frames) {
                out.push_str("\n    ");
                out.push_str(l);
            }
            if total_frames > take_frames {
                if max_text_extra_lines.is_some() {
                    truncated = true;
                }
                let omitted = total_frames - take_frames;
                out.push_str(&format!("\n    … (+{omitted} more frames)"));
            }
        }
    }

    (out, truncated)
}

pub fn format_console_item(item: &ConsoleQueryItem) -> String {
    format_console_item_with_limit(item, None).0
}
