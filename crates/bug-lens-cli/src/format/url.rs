//! URL 格式化（超长 `data:` URI 折叠、摘要行安全截断）、`|` 多模式子串匹配与埋点域名判定。

use crate::format::budget::slice_chars;
use std::borrow::Cow;

pub const DEFAULT_URL_LINE_MAX_CHARS: usize = 320;
const DATA_URI_COLLAPSE_THRESHOLD: usize = 160;
const DATA_URI_HEAD_SCAN_BYTES: usize = 64;

pub const TELEMETRY_HOSTS: &[&str] = &[
    "rumt-zh.com",
    "aegis.qq.com",
    "google-analytics.com",
    "googletagmanager.com",
    "doubleclick.net",
    "sentry.io",
];

/// 对超长 `data:` URI（如截图/字体 base64，> 160 字符）折叠 payload，同时保持普通 HTTP URL 完整。
pub fn collapse_data_uri(raw_url: &str) -> Cow<'_, str> {
    if raw_url.len() <= DATA_URI_COLLAPSE_THRESHOLD {
        return Cow::Borrowed(raw_url);
    }
    let Some(head5) = raw_url.get(..5) else {
        return Cow::Borrowed(raw_url);
    };
    if !head5.eq_ignore_ascii_case("data:") {
        return Cow::Borrowed(raw_url);
    }

    let mut scan_end = DATA_URI_HEAD_SCAN_BYTES.min(raw_url.len());
    while scan_end > 0 && !raw_url.is_char_boundary(scan_end) {
        scan_end -= 1;
    }

    if let Some(comma_idx) = raw_url[..scan_end].find(',') {
        let prefix = &raw_url[..=comma_idx];
        let omitted = raw_url[comma_idx + 1..].chars().count();
        if omitted == 0 {
            return Cow::Borrowed(raw_url);
        }
        return Cow::Owned(format!("{prefix}<omitted {omitted} chars>"));
    }

    let total_chars = raw_url.chars().count();
    if total_chars <= 64 {
        return Cow::Borrowed(raw_url);
    }
    let prefix = slice_chars(raw_url, 64);
    let omitted = total_chars - 64;
    Cow::Owned(format!("{prefix}...<omitted {omitted} chars>"))
}

/// 面向单行文本列表格式化 URL：先折叠 `data:` URI，再按 UTF-8 字符截断普通超长 URL。
pub fn format_url_for_line(raw_url: &str, max_len: usize) -> Cow<'_, str> {
    let collapsed = collapse_data_uri(raw_url);
    let total_chars = collapsed.chars().count();
    if total_chars > max_len {
        let head = slice_chars(&collapsed, max_len);
        Cow::Owned(format!("{head}… (total {total_chars} chars)"))
    } else {
        collapsed
    }
}

/// 将 `|` 分隔的多模式参数拆分为小写去空白字面子串列表（保留 `.`、`?`、`=` 等字面匹配语义）。
pub fn split_or_patterns(raw: &str) -> Vec<String> {
    raw.split('|')
        .map(|part| part.trim().to_lowercase())
        .filter(|part| !part.is_empty())
        .collect()
}

/// 判断小写文本是否命中任意一个子串模式（空列表默认命中）。
pub fn matches_any_pattern(haystack_lower: &str, patterns: &[String]) -> bool {
    patterns.is_empty()
        || patterns
            .iter()
            .any(|pattern| haystack_lower.contains(pattern.as_str()))
}

/// 从 URL 提取小写主机名并判断是否为内置遥测/埋点域名。
pub fn is_telemetry_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return false;
    }
    let after_scheme = match trimmed.find("://") {
        Some(idx) => &trimmed[idx + 3..],
        None => {
            if let Some(rest) = trimmed.strip_prefix("//") {
                rest
            } else {
                return false;
            }
        }
    };
    let authority_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..authority_end];
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    let host = if let Some(rest) = host_port.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    if host_lower.is_empty() {
        return false;
    }
    TELEMETRY_HOSTS.iter().any(|suffix| {
        host_lower == *suffix
            || (host_lower.len() > suffix.len()
                && host_lower.ends_with(suffix)
                && host_lower.as_bytes()[host_lower.len() - suffix.len() - 1] == b'.')
    })
}
