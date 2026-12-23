//! 일반 텍스트/문서 폴백: 기존 앞/뒤 스니펫 + 핵심 오류 줄 + FTS5 안내(하위 호환).

use super::config::CompressConfig;
use super::markers;
use super::{footer, header, truncate_bytes};

pub fn compress(
    run_id: &str,
    raw: &str,
    cfg: &CompressConfig,
    orig_bytes: usize,
    orig_lines: usize,
) -> String {
    let lines: Vec<&str> = raw.lines().collect();
    let mut out = header(run_id, orig_bytes, orig_lines, "text");

    // 폴백에서도 눈에 띄는 오류 줄은 먼저 노출한다(상한 5줄).
    let error_lines: Vec<String> = lines
        .iter()
        .enumerate()
        .filter(|(_, l)| markers::is_error_anchor(l))
        .take(5)
        .map(|(i, l)| format!("  L{}: {}", i + 1, truncate_bytes(l.trim_end(), cfg.line_max_bytes)))
        .collect();
    if !error_lines.is_empty() {
        out.push_str("핵심 오류/경고:\n");
        for el in error_lines {
            out.push_str(&el);
            out.push('\n');
        }
    }

    let head = lines.len().min(cfg.head_lines);
    if head > 0 {
        out.push_str("앞부분:\n");
        for l in &lines[..head] {
            out.push_str("  ");
            out.push_str(&truncate_bytes(l.trim_end(), cfg.line_max_bytes));
            out.push('\n');
        }
    }

    if lines.len() > head {
        let tail_start = lines.len().saturating_sub(cfg.tail_lines).max(head);
        if tail_start > head {
            out.push_str(&format!("  ... ({}줄 생략) ...\n", tail_start - head));
        }
        out.push_str("끝부분:\n");
        for l in &lines[tail_start..] {
            out.push_str("  ");
            out.push_str(&truncate_bytes(l.trim_end(), cfg.line_max_bytes));
            out.push('\n');
        }
    }

    out.push_str(&footer(run_id));
    out
}
