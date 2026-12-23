//! 로그·테스트·스택트레이스 압축기.
//!
//! - 오류 앵커 줄과 인접 문맥(스택트레이스 블록 포함)을 **바이트 단위 원문 그대로** 보존.
//! - 반복 진행/성공 줄(`test ... ok`, `Compiling ...`, 타임스탬프만 다른 INFO)은
//!   정규화 후 연속 반복을 `× N similar lines omitted`로 접는다.

use super::config::CompressConfig;
use super::markers;
use super::{footer, header, truncate_bytes};
use regex::Regex;
use std::sync::OnceLock;

fn digits_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[0-9]+").expect("digits regex"))
}

fn test_ok_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^\s*test\s+.+\s+\.\.\.\s+ok\s*$").expect("test ok regex"))
}

/// 반복 접기를 위한 정규화 키. 숫자·식별자 차이를 지워 같은 패턴 줄이 같은 키가 되게 한다.
pub fn normalize_line(line: &str) -> String {
    let t = line.trim();
    if t.is_empty() {
        return String::new();
    }
    if test_ok_re().is_match(t) {
        return "::test-ok::".to_string();
    }
    // 첫 단어 기준의 흔한 진행 로그 접두는 접두만으로 묶는다.
    for prefix in ["Compiling", "Downloading", "Downloaded", "Checking", "Fresh", "Building"] {
        if t.starts_with(prefix) {
            return format!("::cargo::{prefix}");
        }
    }
    // 그 외: 숫자 런을 치환해 타임스탬프/카운터 차이를 무시한다.
    digits_re().replace_all(t, "#").into_owned()
}

#[derive(Clone, Copy)]
struct Block {
    lo: usize,
    hi: usize, // inclusive
}

fn build_blocks(lines: &[&str], cfg: &CompressConfig) -> Vec<Block> {
    let n = lines.len();
    let mut blocks: Vec<Block> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if !markers::is_error_anchor(line) {
            continue;
        }
        let lo = i.saturating_sub(cfg.err_before);
        let mut hi = (i + cfg.err_after).min(n.saturating_sub(1));
        if markers::opens_stack_block(line) {
            // 스택 프레임이 이어지는 동안 더 따라가 보존한다.
            let limit = (i + cfg.max_stack_lines).min(n.saturating_sub(1));
            let mut j = i + 1;
            while j <= limit && markers::is_stack_frame(lines[j]) {
                j += 1;
            }
            hi = hi.max(j.saturating_sub(1));
        }
        // 직전 블록과 겹치거나 인접(간격 1)하면 병합.
        if let Some(last) = blocks.last_mut() {
            if lo <= last.hi + 1 {
                last.hi = last.hi.max(hi);
                continue;
            }
        }
        blocks.push(Block { lo, hi });
    }
    blocks
}

fn in_blocks(blocks: &[Block], idx: usize) -> bool {
    blocks.iter().any(|b| idx >= b.lo && idx <= b.hi)
}

enum Flow {
    Line(usize),
    Fold { rep: usize, run: usize },
    BlockRef,
}

fn build_flow(lines: &[&str], blocks: &[Block], cfg: &CompressConfig) -> Vec<Flow> {
    let n = lines.len();
    let mut items = Vec::new();
    let mut i = 0usize;
    while i < n {
        if in_blocks(blocks, i) {
            items.push(Flow::BlockRef);
            while i < n && in_blocks(blocks, i) {
                i += 1;
            }
            continue;
        }
        let key = normalize_line(lines[i]);
        let mut j = i + 1;
        while j < n && !in_blocks(blocks, j) && normalize_line(lines[j]) == key {
            j += 1;
        }
        let run = j - i;
        if run >= cfg.min_fold_run {
            items.push(Flow::Fold { rep: i, run });
        } else {
            for k in i..j {
                items.push(Flow::Line(k));
            }
        }
        i = j;
    }
    items
}

fn render_flow(lines: &[&str], items: &[Flow], cfg: &CompressConfig, out: &mut String) {
    // 접은 뒤에도 흐름이 길면 앞/뒤만 남기고 가운데를 생략한다.
    let budget = cfg.head_lines + cfg.tail_lines;
    let render_one = |item: &Flow, out: &mut String| match item {
        Flow::Line(k) => {
            out.push_str("  ");
            out.push_str(&truncate_bytes(lines[*k].trim_end(), cfg.line_max_bytes));
            out.push('\n');
        }
        Flow::Fold { rep, run } => {
            out.push_str("  ");
            out.push_str(&truncate_bytes(lines[*rep].trim_end(), cfg.line_max_bytes));
            out.push('\n');
            out.push_str(&format!("    × {} similar lines omitted\n", run - 1));
        }
        Flow::BlockRef => {
            out.push_str("  [오류 블록 ↑ 참조]\n");
        }
    };

    if items.len() <= budget + 2 {
        for item in items {
            render_one(item, out);
        }
        return;
    }
    for item in &items[..cfg.head_lines] {
        render_one(item, out);
    }
    let omitted = items.len() - cfg.head_lines - cfg.tail_lines;
    out.push_str(&format!("  ... ({omitted}개 항목 생략) ...\n"));
    for item in &items[items.len() - cfg.tail_lines..] {
        render_one(item, out);
    }
}

pub fn compress(
    run_id: &str,
    raw: &str,
    cfg: &CompressConfig,
    orig_bytes: usize,
    orig_lines: usize,
) -> String {
    let lines: Vec<&str> = raw.lines().collect();
    let blocks = build_blocks(&lines, cfg);

    let mut out = header(run_id, orig_bytes, orig_lines, "log");

    if !blocks.is_empty() {
        let shown = blocks.len().min(cfg.max_error_blocks);
        out.push_str("핵심 오류/경고 (원문 보존):\n");
        for (bi, block) in blocks.iter().take(shown).enumerate() {
            if bi > 0 {
                out.push_str("  ──\n");
            }
            for &l in &lines[block.lo..=block.hi] {
                // 오류 블록은 원문 그대로(절삭 없이) 보존한다.
                out.push_str("  ");
                out.push_str(l);
                out.push('\n');
            }
        }
        if blocks.len() > shown {
            out.push_str(&format!(
                "  ... (외 {}개 오류 블록 생략 — context search 로 조회) ...\n",
                blocks.len() - shown
            ));
        }
    }

    let flow = build_flow(&lines, &blocks, cfg);
    if !flow.is_empty() {
        out.push_str("로그 흐름:\n");
        render_flow(&lines, &flow, cfg, &mut out);
    }

    out.push_str(&footer(run_id));
    out
}
