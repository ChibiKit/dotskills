//! 압축기 임계값 설정. 모든 값은 `DOTSKILLS_CONTEXT_*` 환경변수로 주입하며,
//! 미지정 시 아래 단일 상수 기본값을 쓴다(하드코딩 금지 규칙: 환경별 값은 전부 주입 가능).

/// JSON 배열 앞/뒤 대표 샘플 개수(각 방향).
const DEFAULT_JSON_SAMPLE: usize = 2;
/// 보존할 최대 이상치 항목 수(초과분은 FTS5 검색으로 안내).
const DEFAULT_MAX_ANOMALIES: usize = 50;
/// JSON SmartCrusher를 켜는 최소 배열 길이(이보다 작으면 압축 이득이 없어 폴백).
const DEFAULT_MIN_ARRAY_LEN: usize = 8;
/// 오류 앵커 줄 앞/뒤로 보존할 문맥 줄 수.
const DEFAULT_ERR_BEFORE: usize = 2;
const DEFAULT_ERR_AFTER: usize = 5;
/// 원문 보존할 최대 오류 블록 수.
const DEFAULT_MAX_ERROR_BLOCKS: usize = 20;
/// 스택트레이스 블록 1개당 추가로 따라 보존할 최대 프레임 줄 수.
const DEFAULT_MAX_STACK_LINES: usize = 40;
/// 반복 줄 접기를 적용하는 최소 연속 반복 횟수.
const DEFAULT_MIN_FOLD_RUN: usize = 3;
/// 텍스트/로그 흐름 요약의 앞/뒤 보존 줄 수.
const DEFAULT_HEAD_LINES: usize = 5;
const DEFAULT_TAIL_LINES: usize = 8;
/// 오류가 아닌 샘플 줄의 최대 바이트(오류/이상치는 원문 그대로 보존하므로 제외).
const DEFAULT_LINE_MAX_BYTES: usize = 200;

/// 압축기 파이프라인 전역 설정.
#[derive(Debug, Clone)]
pub struct CompressConfig {
    pub json_sample: usize,
    pub max_anomalies: usize,
    pub min_array_len: usize,
    pub err_before: usize,
    pub err_after: usize,
    pub max_error_blocks: usize,
    pub max_stack_lines: usize,
    pub min_fold_run: usize,
    pub head_lines: usize,
    pub tail_lines: usize,
    pub line_max_bytes: usize,
}

impl Default for CompressConfig {
    fn default() -> Self {
        CompressConfig {
            json_sample: DEFAULT_JSON_SAMPLE,
            max_anomalies: DEFAULT_MAX_ANOMALIES,
            min_array_len: DEFAULT_MIN_ARRAY_LEN,
            err_before: DEFAULT_ERR_BEFORE,
            err_after: DEFAULT_ERR_AFTER,
            max_error_blocks: DEFAULT_MAX_ERROR_BLOCKS,
            max_stack_lines: DEFAULT_MAX_STACK_LINES,
            min_fold_run: DEFAULT_MIN_FOLD_RUN,
            head_lines: DEFAULT_HEAD_LINES,
            tail_lines: DEFAULT_TAIL_LINES,
            line_max_bytes: DEFAULT_LINE_MAX_BYTES,
        }
    }
}

fn env_usize(name: &str, default: usize, min: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .map(|n| n.max(min))
        .unwrap_or(default)
}

impl CompressConfig {
    /// 환경변수에서 설정을 읽는다. 각 값은 합리적 하한을 적용한다.
    pub fn from_env() -> Self {
        let d = CompressConfig::default();
        CompressConfig {
            json_sample: env_usize("DOTSKILLS_CONTEXT_JSON_SAMPLE", d.json_sample, 0),
            max_anomalies: env_usize("DOTSKILLS_CONTEXT_MAX_ANOMALIES", d.max_anomalies, 1),
            min_array_len: env_usize("DOTSKILLS_CONTEXT_MIN_ARRAY", d.min_array_len, 2),
            err_before: env_usize("DOTSKILLS_CONTEXT_ERR_BEFORE", d.err_before, 0),
            err_after: env_usize("DOTSKILLS_CONTEXT_ERR_AFTER", d.err_after, 0),
            max_error_blocks: env_usize("DOTSKILLS_CONTEXT_MAX_ERROR_BLOCKS", d.max_error_blocks, 1),
            max_stack_lines: env_usize("DOTSKILLS_CONTEXT_MAX_STACK_LINES", d.max_stack_lines, 0),
            min_fold_run: env_usize("DOTSKILLS_CONTEXT_MIN_FOLD_RUN", d.min_fold_run, 2),
            head_lines: env_usize("DOTSKILLS_CONTEXT_HEAD_LINES", d.head_lines, 1),
            tail_lines: env_usize("DOTSKILLS_CONTEXT_TAIL_LINES", d.tail_lines, 1),
            line_max_bytes: env_usize("DOTSKILLS_CONTEXT_LINE_MAX_BYTES", d.line_max_bytes, 16),
        }
    }
}
