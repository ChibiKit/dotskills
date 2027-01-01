//! 규칙 글의 방향(금지·허용)과 핵심어를 읽어 두 글이 어긋나는지 가린다. 모델을 부르지 않는다.
//!
//! README 와 같은 여덟 언어를 안다. 영어·스페인어·프랑스어·독일어는 낱말 경계로, 한국어·일본어·중국어는 글자 그대로 찾는다.
//! 다른 언어나 팀의 말은 `Settings` 의 `forbidWords`·`allowWords` 로 더한다.
//! shortcut: 낱말만 견주므로 모순을 놓치거나 지나치게 알릴 수 있다. 뜻까지 가려야 하면 모델 판정을 더한다.
use super::nfc::compose;
use super::settings::{Ratio, Settings};
use super::types::{Node, NodeKind};
use regex::Regex;
use std::{collections::BTreeSet, sync::LazyLock};

/// 금지나 허용으로 잘못 읽기 쉬운 말. 방향이 없다.
const NEUTRAL: &str = r"불가피[가-힣]*|不可(?:避|欠|或缺|逆|变|變|见|見|靠|信|能|分割|思|知)|不可用(?:时|時|的|性|$)|不得[不已]|要不要|是不是|不必[须須]?";
/// 금지를 부정하거나 꼭 하라는 말. 금지 낱말이 들어 있어도 허용이다.
const DOUBLE_NEGATIVE: &str = r"\bnot\W+(?:forbidden|prohibited|banned|disallowed)\b|\bno\W+est[áa]n?\W+prohibid[oa]s?\b|\bpas\W+interdit(?:e|s|es)?\b|\bnicht\W+(?:verboten|untersagt)\b|\b(?:no\s+longer|never|not\s+be)\s+(?:forbidden|prohibited|banned|disallowed)\b|\bno\s+(?:bans?|prohibitions?)(?:\s+on)?\b|\b\w+n['’]t\s+(?:be\s+)?(?:forbidden|prohibited|banned|disallowed|forbid|prohibit|ban|disallow)\b|\b(?:not|never)\s+(?:forbid|prohibit|ban|disallow)\b|\bno\s+(?:(?:se|es|son|est[áa]n?|ha\s+sido|han\s+sido)\s+)?(?:proh[íi]be[ns]?|prohibir|prohibid[oa]s?|vetad[oa]s?)\b|\bpas\s+prohib(?:é|ée|és|ées)\b|\bn['’](?:est|était)\s+plus\s+(?:interdite?|prohibée?)\b|\bne\s+sont\s+plus\s+(?:interdite?s|prohibée?s)\b|\bn['’]interdi(?:t|sent)\s+pas\b|\b(?:keineswegs|keinesfalls|nicht\s+(?:mehr|länger))\s+(?:verboten|untersagt)\b|(?:금지|제외)(?:하|되)지 ?(?:않|말)[가-힣]*|(?:금지|제외)(?:된|되는|한|하는)? ?(?:대상|사항|항목|행위|것)?(?:이|은|는|가|도)? ?아(?:니|닙|님|닌|닐)[가-힣]*|지 ?않으면 ?안 ?[된되돼됩][가-힣]*|な(?:く(?:て)?は|ければ)(?:なら|いけ)(?:ない|ません)|禁止(?:し|され)(?:ない|ません|ていない|ていません)|禁(?:止され|止し|じられ|じ)ては?い(?:ない|ません)|禁止(?:対象|事項)?(?:では|じゃ)(?:ない|なく|なかった|ありません)|(?:不|未|没有|沒有)(?:被)?禁止|(?:并非|並非|不是)(?:被)?禁止";
/// 그 자체로 금지인 말.
const FORBID: &str = r"\b(?:never|forbids?|forbidden|ban(?:s|ned)?|prohibit(?:s|ed)?|disallow(?:s|ed)?)\b|\b(?:nunca|jamás|jamas|prohibid[oa]s?|prohibir|proh[íi]be[ns]?|vetad[oa]s?)\b|\b(?:jamais|interdi(?:t|te|ts|tes|re|sent|sons|sez)|prohib(?:é|ée|és|ées|er|ent))\b|\b(?:nie|niemals|verboten\w*|verbiet\w*|untersag\w*|unzulässig\w*)\b|(?:금지|불가|제외)[가-힣]*|厳禁|禁止|禁じ|決して|严禁|嚴禁|不得|不可以?|不准|不[许許]可?|不允[许許]|切勿|[请請]勿|[绝絕决決]不";
/// 허용하거나 요구하는 말.
const ALLOW: &str = r"\b(?:allow(?:s|ed)?|permit(?:s|ted)?|requires?|required|enable[sd]?)\b|\b(?:permit(?:e|en|ir|irá|irán|id[oa]s?)|autoriza(?:n|r|d[oa]s?)?|requiere[n]?|requerid[oa]s?|obligatori[oa]s?|habilita(?:n|r|d[oa]s?)?)\b|\b(?:permet(?:s|tent|tre|tra|tez|tons)?|permis(?:e|es)?|autoris(?:e|er|ent|ez|ons|é|ée|és|ées)|requis(?:e|es)?|requi(?:ert|èrent)|obligatoires?|activer)\b|\b(?:erlaub\w*|gestatte\w*|zulässig\w*|zugelassen\w*|zulassen|erforderlich\w*|aktivier\w*)\b|(?:허용|추가|필수)[가-힣]*|[许許]可|允[许許]|准[许許]|必[须須]|可以|[启啟]用|有効|認め|許す|ても?よい";
/// 허용하는 말이나 동사를 뒤집는 구문. 사이에 대상이 끼므로 방향만 읽고 핵심어에서 지우지는 않는다.
const NEGATED: &str = r"\b(?:must|do|shall|should|may)\W+not\b|\b(?:don|mustn)['’]t\b|\bnot\W+(?:allow|permit|enable)\w*|\bno\W+(?:se\W+)?(?:debe|deben|puede|pueden|permit\w*|autoriza\w*|habilita\w*)\b|\bne\W+(?:(?:doi|dev|peu|perm|autoris)\w*\W+)?pas\b|\bn['’]autoris\w*\W+pas\b|\bpas\W+(?:autoris|permis)\w*|\b(?:darf|dürfen|soll|sollen|sollte|sollten|erlaub\w*|gestatte\w*)(?: [\w-]+){0,8}? (?:nicht|kein\w*)\b|\bnicht\W+(?:erlaubt|gestattet|zulässig|zugelassen)\b|(?:허용|허가|승인)(?:하|되)지 ?(?:않|못|마|말)|(?:서는|하면|되면) ?안 ?[된되돼됩]|지 ?(?:마라|말라|말 ?것|말아|마세요|않아야)|[てで]は(?:なら|いけ)(?:ない|ません)|しないこと|(?:許可|有効に)(?:し|され)(?:ない|ません)|許可せず|認め(?:ない|ません|られない|られません)|許さ(?:ない|れない)|不[启啟]用|不要[\u{4e00}-\u{9fff}]";

const STOP_WORDS: &[&str] = &[
    "a", "an", "and", "any", "are", "as", "at", "be", "by", "do", "does", "for", "from", "in", "into", "is", "it", "its",
    "may", "must", "no", "not", "of", "on", "only", "or", "should", "shall", "that", "the", "this", "to", "use", "used",
    "uses", "using", "we", "when", "will", "with", "don", "mustn",
    "el", "la", "los", "las", "un", "una", "del", "en", "que", "con", "por", "para", "se", "su", "sus", "al", "lo", "es",
    "debe", "deben", "puede", "pueden", "está", "esta", "están",
    "le", "les", "des", "du", "une", "et", "ou", "dans", "sur", "pour", "par", "avec", "ne", "pas", "ce", "ces", "au", "aux",
    "est", "sont", "doit", "doivent", "peut", "peuvent",
    "der", "die", "das", "den", "dem", "ein", "eine", "einen", "einem", "einer", "und", "oder", "im", "am", "auf", "für",
    "mit", "von", "zu", "zum", "zur", "ist", "sind", "nicht", "kein", "keine", "keinen", "keiner", "keinem", "darf", "dürfen",
    "soll", "sollen", "sollte", "sollten", "wird", "werden",
    "및", "또는", "그리고", "한다", "있다", "없다", "사용", "사용을", "사용한다", "된다", "안된다", "해서는", "하면", "하지",
    "않는다", "말라", "마라",
];

/// 낱말 끝에 붙는 조사. 긴 것부터 견준다. `이`·`가`·`도` 처럼 낱말의 끝이기도 한 것이 섞여 있어 비슷한 명세를 찾을 때만 쓴다.
const KO_PARTICLES: &[&str] = &[
    "에서는", "에서도", "에서의", "으로는", "으로도", "으로의", "으로써", "으로서", "에게는", "에게도", "까지는", "까지도", "부터는",
    "에서", "으로", "까지", "부터", "처럼", "보다", "마저", "조차", "밖에", "에는", "에도", "에게", "한테", "이나", "과는", "와는",
    "이라", "로서", "로써", "은", "는", "이", "가", "을", "를", "의", "에", "로", "와", "과", "도", "만",
];

/// 한글 조사를 한 번만 뗀다. 어간이 두 글자보다 짧아지면 낱말의 일부로 보고 그대로 둔다(`결과`, `평가`).
/// shortcut: 사전이 없어 `고양이` 도 `고양` 이 된다. 찾기에서는 후보가 늘 뿐이지만 승인을 막는 판정에는 쓸 수 없다. 뜻을 가려야 하면 형태소 분석기를 쓴다.
fn strip_ko_particle(word: &str) -> &str {
    let stem = KO_PARTICLES.iter().find_map(|particle| word.strip_suffix(particle));
    stem.filter(|stem| stem.chars().count() >= 2).unwrap_or(word)
}

/// 두 글자 이상인 명사의 끝으로는 거의 쓰이지 않는 조사. 규칙 충돌은 승인을 막으므로 이것만 조사로 본다.
/// shortcut: `이`·`가` 가 붙은 말끼리는 견주지 못해 `네트워크가` 와 `네트워크를` 은 다른 낱말이다. 놓치면 안 되면 형태소 분석기를 쓴다.
const KO_CLEAR_PARTICLES: &[&str] = &[
    "에서는", "에서도", "으로는", "으로도", "에게는", "에게도", "까지는", "까지도", "부터는", "에서", "으로", "에게", "까지", "부터", "에는",
    "에도", "은", "는", "을", "를",
];

fn strip_clear_particle(word: &str) -> &str {
    let mut stems = KO_CLEAR_PARTICLES.iter().filter_map(|particle| word.strip_suffix(particle));
    stems.find(|stem| stem.chars().count() >= 2).unwrap_or(word)
}

/// `재시도` 와 `재시도를` 은 `재시` 와 `재시도` 가 된다. 한 낱말을 둘로 세면 겹친 비율이 떨어지므로 짧은 쪽만 남긴다.
fn distinct(found: BTreeSet<String>) -> BTreeSet<String> {
    let twice = |w: &str| {
        let stem = strip_ko_particle(w);
        stem != w && found.contains(stem)
    };
    found.iter().filter(|w| !twice(w)).cloned().collect()
}

/// 뜻이 분명한 조사만 다른 낱말은 하나로 센다. 조사가 없는 쪽이 먼저 온다.
fn one_per_noun(found: BTreeSet<String>) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    found.into_iter().filter(|w| seen.insert(strip_clear_particle(w).to_owned())).collect()
}

struct Patterns {
    neutral: Regex,
    double_negative: Regex,
    forbid: Regex,
    allow: Regex,
    negated: Regex,
}

static BUILT_IN: LazyLock<Patterns> = LazyLock::new(|| {
    let pattern = |source: &str| Regex::new(source).expect("tests compile every built-in pattern");
    Patterns {
        neutral: pattern(NEUTRAL),
        double_negative: pattern(DOUBLE_NEGATIVE),
        forbid: pattern(FORBID),
        allow: pattern(ALLOW),
        negated: pattern(NEGATED),
    }
});

/// 한글·한자·가나. 조사나 다음 낱말이 붙어 쓰이므로 낱말 경계로 찾을 수 없다.
fn is_cjk(c: char) -> bool {
    is_ideograph(c) || is_kana(c) || is_hangul(c)
}

fn is_hangul(c: char) -> bool {
    matches!(c, '\u{ac00}'..='\u{d7a3}')
}

/// 중국어·일본어에서 낱말 사이를 잇는 글자.
fn is_joiner(c: char) -> bool {
    matches!(c, '的' | '了' | '在' | '和' | '与' | '與' | '及' | '或' | '将' | '將' | '被' | '把' | '不' | '要' | '\u{3040}'..='\u{309f}')
}

fn is_ideograph(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}')
}

fn is_kana(c: char) -> bool {
    is_hiragana(c) || matches!(c, '\u{30a0}'..='\u{30ff}')
}

fn is_hiragana(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{309f}')
}

/// 견주기 전의 글. 조합 방식과 대소문자가 다른 것을 하나로 모은다.
fn normal(text: &str) -> String {
    compose(text).to_lowercase()
}

/// 사용자가 더한 말은 낱말이 통째로 맞을 때만 센다(`off` 는 `offline` 이 아니다).
fn custom(words: &[String]) -> Option<Regex> {
    let words: Vec<String> = words.iter().map(|word| compose(word).into_owned()).collect();
    let word = |w: &String| {
        let edge = |c: Option<char>| if c.is_some_and(|c| c.is_alphanumeric() && !is_cjk(c)) { r"\b" } else { "" };
        format!("{}{}{}", edge(w.chars().next()), regex::escape(w), edge(w.chars().last()))
    };
    // 앞에 적힌 짧은 말이 그것으로 시작하는 긴 말을 가리지 않게 긴 것부터 견준다.
    let mut words: Vec<&String> = words.iter().collect();
    words.sort_by_key(|word| std::cmp::Reverse(word.len()));
    // 너무 많이 적어 식이 커지면 더한 말 없이 판정한다.
    (!words.is_empty()).then(|| Regex::new(&words.into_iter().map(word).collect::<Vec<_>>().join("|")).ok()).flatten()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Polarity {
    Forbids,
    Allows,
}

/// 기본 어휘에 사용자의 말을 더한 것.
pub(super) struct Lexicon {
    forbid: Option<Regex>,
    allow: Option<Regex>,
    least: Ratio,
}

impl Lexicon {
    pub(super) fn new(settings: &Settings) -> Self {
        let least = settings.min_overlap();
        Self { forbid: custom(&settings.forbid_words()), allow: custom(&settings.allow_words()), least }
    }

    /// 금지 신호가 하나라도 있으면 금지다(`추가 금지`, `must not allow`).
    fn polarity(&self, text: &str) -> Option<Polarity> {
        let lower = normal(text);
        let known = BUILT_IN.neutral.replace_all(&lower, " ");
        let plain = BUILT_IN.double_negative.replace_all(&known, " ");
        let has = |built_in: &Regex, custom: &Option<Regex>| {
            built_in.is_match(&plain) || custom.as_ref().is_some_and(|words| words.is_match(&plain))
        };
        if BUILT_IN.negated.is_match(&plain) || has(&BUILT_IN.forbid, &self.forbid) {
            Some(Polarity::Forbids)
        } else if plain != known || has(&BUILT_IN.allow, &self.allow) {
            Some(Polarity::Allows)
        } else {
            None
        }
    }

    /// 방향을 나타내는 말과 흔한 낱말을 지운 글의 낱말. 조사가 붙은 그대로다.
    fn content_words(&self, text: &str) -> Vec<String> {
        let mut plain = normal(text);
        let built_in = [&BUILT_IN.neutral, &BUILT_IN.double_negative, &BUILT_IN.forbid, &BUILT_IN.allow];
        for signal in built_in.into_iter().chain(&self.forbid).chain(&self.allow) {
            plain = signal.replace_all(&plain, " ").into_owned();
        }
        words(&plain).into_iter().filter(|w| !STOP_WORDS.contains(&w.as_str())).collect()
    }

    /// 찾기에 쓰는 낱말. 조사는 뗀다.
    fn stems(&self, text: &str) -> Vec<String> {
        let stems = self.content_words(text).into_iter().map(|w| strip_ko_particle(&w).to_owned());
        stems.filter(|w| !STOP_WORDS.contains(&w.as_str())).collect()
    }

    /// 비슷한 명세를 찾을 때의 핵심어.
    pub(super) fn keywords(&self, text: &str) -> BTreeSet<String> {
        let pieces = self.stems(text).into_iter().flat_map(|w| {
            let mut pieces = segments(&w);
            pieces.retain(|piece| piece.chars().count() > 1);
            // `お知らせ`·`摘要` 는 잇는 글자에서 나누면 남는 것이 없다. 그때는 나누지 않은 말이 핵심어다.
            if pieces.is_empty() && is_phrase(&w) { vec![w] } else { pieces }
        });
        distinct(pieces.filter(|w| w.chars().count() > 1).collect())
    }

    /// 규칙 충돌을 가릴 때의 핵심어. 조사를 떼지 않아 `고양이` 와 `고양시` 가 섞이지 않는다.
    fn rule_words(&self, text: &str) -> BTreeSet<String> {
        let pieces = self.content_words(text).into_iter().flat_map(|w| segments(&w));
        pieces.filter(|w| w.chars().count() > 1 && !STOP_WORDS.contains(&strip_clear_particle(w))).collect()
    }

    /// 핵심어로 나누기 전의 이어진 한글·한자·가나. 붙여 쓴 복합어의 가운데를 찾는 데 쓴다.
    pub(super) fn cjk_runs(&self, text: &str) -> BTreeSet<String> {
        let stems = self.stems(text);
        let runs = stems.iter().flat_map(|w| w.split(|c| !is_cjk(c) || is_joiner(c)));
        runs.filter(|run| run.chars().count() > 1).map(str::to_owned).collect()
    }

    /// 핵심어 둘 이상이 겹치고 짧은 쪽에서 겹친 몫이 `least` 이상이면 그 비율. 핵심어가 하나뿐인 글은 그 하나만 맞으면 된다.
    fn overlap(&self, a: &BTreeSet<String>, b: &BTreeSet<String>) -> Option<f64> {
        self.share(a, b, same_rule_word, |_| 1)
    }

    /// 비슷한 명세를 찾을 때의 겹침. 복합어 속의 낱말(`결제인증모듈` 과 `인증모듈`)도 같다고 보고, 네 글자 이상인 한글은 두 낱말로 센다.
    /// 규칙 충돌은 승인을 막으므로 이 너그러운 비교를 쓰지 않는다.
    pub(super) fn similarity(&self, a: &BTreeSet<String>, b: &BTreeSet<String>) -> Option<f64> {
        self.share(a, b, related, |word| if word.chars().count() >= 4 && word.chars().all(is_hangul) { 2 } else { 1 })
    }

    fn share(&self, a: &BTreeSet<String>, b: &BTreeSet<String>, same: fn(&str, &str) -> bool, size: fn(&str) -> usize) -> Option<f64> {
        let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
        let common: Vec<&String> = short.iter().filter(|word| long.iter().any(|other| same(word, other))).collect();
        let score = common.len() as f64 / short.len().max(1) as f64;
        let evidence: usize = common.iter().map(|word| size(word)).sum();
        (evidence >= short.len().clamp(1, 2) && score >= self.least.get()).then_some(score)
    }

    pub(super) fn of_node(&self, node: &Node) -> Statement {
        self.rule(node.kind, &node.title, &node.body)
    }

    pub(super) fn of_spec(&self, title: &str, north_star: &str) -> Statement {
        self.statement(None, title, north_star)
    }

    /// 낱말로 방향을 알 수 없을 때, 하지 않기로 한 일은 금지이고 요구사항은 허용이다.
    pub(super) fn rule(&self, kind: NodeKind, title: &str, body: &str) -> Statement {
        let fallback = match kind {
            NodeKind::NonGoal => Some(Polarity::Forbids),
            NodeKind::Requirement => Some(Polarity::Allows),
            NodeKind::Goal
            | NodeKind::Invariant
            | NodeKind::AcceptanceCheck
            | NodeKind::Constraint
            | NodeKind::Decision => None,
        };
        self.statement(fallback, title, body)
    }

    /// 소문자로 바꾼 글의 문장들. 사용자가 더한 말에 든 문장 부호에서는 나누지 않는다.
    fn sentences<'a>(&self, lower: &'a str) -> Vec<&'a str> {
        let own: Vec<_> = [&self.forbid, &self.allow].into_iter().flatten().flat_map(|words| words.find_iter(lower)).map(|found| found.range()).collect();
        let (mut out, mut start) = (Vec::new(), 0);
        for (at, mark) in lower.char_indices() {
            let ends = match mark {
                '\n' | ';' | '!' | '?' | '。' | '；' | '！' | '？' => true,
                '.' => lower[at..].starts_with(". "),
                _ => false,
            };
            if ends && !own.iter().any(|word| word.contains(&at)) {
                out.push(&lower[start..at]);
                start = at + mark.len_utf8();
            }
        }
        out.push(&lower[start..]);
        out.retain(|s| !s.trim().is_empty());
        out
    }

    fn statement(&self, fallback: Option<Polarity>, title: &str, body: &str) -> Statement {
        let text = if body.trim().is_empty() { title.to_owned() } else { format!("{title}: {body}") };
        let title_words = self.rule_words(title);
        // 낱말의 자리를 소문자에서 찾으므로 나누는 것도 소문자에서 한다.
        let lower = normal(body);
        let mut sentences = self.sentences(&lower);
        if sentences.is_empty() {
            sentences.push(title);
        }
        let inherited = self.polarity(title).or(fallback);
        let clauses = sentences
            .into_iter()
            .filter_map(|s| Some((self.polarity(s).or(inherited)?, one_per_noun(&self.rule_words(s) | &title_words))))
            .collect();
        Statement { text, clauses }
    }

    /// 같은 대상을 두고 한쪽은 금지하고 한쪽은 허용하면 겹친 정도를 돌려준다.
    pub(super) fn contradiction(&self, one: &Statement, other: &Statement) -> Option<f64> {
        let pairs = one.clauses.iter().flat_map(|a| other.clauses.iter().map(move |b| (a, b)));
        pairs.filter(|(a, b)| a.0 != b.0).filter_map(|(a, b)| self.overlap(&a.1, &b.1)).max_by(f64::total_cmp)
    }
}

/// 규칙 한 건을 문장별 방향과 핵심어로 나눈 것.
pub(super) struct Statement {
    pub(super) text: String,
    clauses: Vec<(Polarity, BTreeSet<String>)>,
}

pub(super) fn words(text: &str) -> Vec<String> {
    let lower = normal(text);
    lower.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_owned).collect()
}

/// 홀로 뜻이 있는 한글·한자·가나 말. 두 글자뿐인 히라가나는 거의 조사나 어미다.
fn is_phrase(text: &str) -> bool {
    let least = if text.chars().all(is_hiragana) { 3 } else { 2 };
    text.chars().count() >= least && text.chars().all(is_cjk) && !STOP_WORDS.contains(&text)
}

/// 한 제목 전체가 다른 제목의 낱말 속에 그대로 있으면 그 말과, 긴 제목에서 차지하는 몫. 핵심어로 나누면서 잃은 말도 찾는다.
/// 규칙 충돌은 승인을 막으므로 이 비교를 쓰지 않는다.
pub(super) fn title_phrase(a: &str, b: &str) -> Option<(String, f64)> {
    let (one, other) = (words(a), words(b));
    let within = |short: &[String], long: &[String]| {
        let (phrase, whole) = (short.concat(), long.concat());
        let found = is_phrase(&phrase) && (phrase == whole || long.iter().any(|word| word.contains(&phrase)));
        let share = phrase.chars().count() as f64 / whole.chars().count().max(1) as f64;
        found.then_some((phrase, share))
    };
    within(&one, &other).or_else(|| within(&other, &one))
}

/// 띄어 쓰지 않는 중국어·일본어 글을 견줄 수 있게 나눈다. 한자는 두 글자씩, 가타카나는 이어진 만큼 묶고 히라가나는 버린다.
fn segments(word: &str) -> Vec<String> {
    if !word.chars().any(|c| is_ideograph(c) || is_kana(c)) {
        return vec![word.to_owned()];
    }
    let class = |c: char| match c {
        c if is_joiner(c) => 0,
        c if is_ideograph(c) => 1,
        c if is_kana(c) => 2,
        _ => 3,
    };
    let chars: Vec<char> = word.chars().collect();
    let runs = chars.chunk_by(|a, b| class(*a) == class(*b));
    runs.flat_map(|run| match class(run[0]) {
        0 => Vec::new(),
        1 => run.windows(2).map(String::from_iter).collect(),
        _ => vec![String::from_iter(run)],
    })
    .collect()
}

/// 같은 낱말이거나, 붙여 쓴 한글·한자·가나 복합어가 다른 쪽을 품고 있다.
pub(super) fn related(a: &str, b: &str) -> bool {
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    same_word(a, b) || (short.chars().count() >= 2 && short.chars().all(is_cjk) && long.contains(short))
}

/// 규칙 충돌에서 같은 낱말. 뜻이 분명한 조사만 다르면(`네트워크를`·`네트워크에서`) 같다고 본다.
/// 뗀 말은 통째로 같아야 한다. 끝 두 글자를 봐주는 `same_word` 에 넘기면 `고양에서` 가 `고양이` 와 같아진다.
fn same_rule_word(a: &str, b: &str) -> bool {
    same_word(a, b) || strip_clear_particle(a) == strip_clear_particle(b)
}

/// 조사(`네트워크를`)와 복수형(`tokens`)만큼의 차이는 같은 낱말로 본다.
fn same_word(a: &str, b: &str) -> bool {
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let least = if short.is_ascii() { 3 } else { 2 };
    short == long
        || (short.chars().count() >= least
            && long.strip_prefix(short).is_some_and(|rest| match short.is_ascii() {
                true => matches!(rest, "s" | "es"),
                false => rest.chars().count() <= 2,
            }))
}

#[cfg(test)]
mod tests {
    use super::{same_rule_word, strip_ko_particle, KO_CLEAR_PARTICLES, KO_PARTICLES};

    #[test]
    fn particles_are_stripped_once_and_short_nouns_survive() {
        for (word, stem) in [
            ("인증기능에서", "인증기능"), ("인증기능으로", "인증기능"), ("모드에서는", "모드"), ("서버까지", "서버"), ("보안을", "보안"), ("api에서", "api"),
            ("결제", "결제"), ("로고", "로고"), ("결과", "결과"), ("평가", "평가"), ("회의에", "회의"), ("차에서", "차에서"), ("tokens", "tokens"),
        ] {
            assert_eq!(strip_ko_particle(word), stem, "{word}");
        }
    }

    #[test]
    fn rule_words_are_the_same_only_for_the_same_noun() {
        for (a, b) in [("네트워크를", "네트워크에서"), ("네트워크는", "네트워크"), ("고양이는", "고양이를"), ("tokens", "token")] {
            assert!(same_rule_word(a, b) && same_rule_word(b, a), "{a} / {b}");
        }
        for (a, b) in [("고양이", "고양시"), ("고양에서", "고양이"), ("고양이는", "고양시는"), ("전문가", "전문을"), ("만화가", "만화를")] {
            assert!(!same_rule_word(a, b) && !same_rule_word(b, a), "{a} / {b}");
        }
    }

    #[test]
    fn longer_particles_come_first() {
        for particles in [KO_PARTICLES, KO_CLEAR_PARTICLES] {
            for (at, long) in particles.iter().enumerate() {
                assert!(!particles[..at].iter().any(|earlier| long.ends_with(earlier)), "{long}");
            }
        }
    }
}
