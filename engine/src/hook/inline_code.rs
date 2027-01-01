//! node·bun·deno 의 -e·-p 와 python 의 -c 에 적은 한 줄 코드가 환경변수 값을 출력하는지 읽는다. 코드를 돌리지 않는다.
//! JS 쪽 짝은 `plugins/decision-memory/lib/env-dump.mjs` 의 `Code` 와 `inlineShows` 다. 규칙의 까닭과 한계는 거기에 적는다.
use super::env_dump::{is_secret, re};
use regex::Regex;
use std::collections::HashMap;

/// 한 줄 코드의 식이 내는 것. 뒤로 갈수록 많이 낸다. Mapping 은 환경변수 객체 자체라 이름으로 고르거나 이름만 돌 수 있다.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Exposure {
    Nothing,
    One,
    Mapping,
    Values,
}
use Exposure::{Mapping, Nothing, One, Values};

/// 한 줄 코드는 앞의 이만큼만 읽는다. 까닭은 JS 쪽에 적었다.
const MAX_TOKENS: usize = 4_000;

fn is_word(token: &str) -> bool {
    token.starts_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '$'))
}
/// 괄호 앞에서 함수 이름이 될 수 있는 낱말.
fn callable(token: &str) -> bool {
    is_word(token) && !matches!(token, "return" | "in" | "of" | "and" | "or" | "not" | "else" | "yield" | "await" | "case" | "is")
}
fn is_target(token: &str) -> bool {
    callable(token) || matches!(token, ")" | "]")
}
/// 받은 값을 담아 돌려주는 함수. 여기에 없는 함수의 결과는 값으로 보지 않는다.
fn carries(name: &str) -> bool {
    re!(r"^(?:stringify|inspect|entries|values|fromEntries|from|assign|freeze|structuredClone|String|Map|concat|btoa|map|flatMap|reduce|dict|list|sorted|set|tuple|reversed|enumerate|str|repr|format|pformat|dumps|join|b64encode)$").is_match(name)
}

/// 여러 값을 개수·자리·이름·참거짓으로 바꾸는 멤버.
fn counts(member: &str) -> bool {
    matches!(member, "length" | "size" | "some" | "every" | "includes" | "has" | "keys" | "indexOf" | "lastIndexOf" | "findIndex" | "findLastIndex" | "__len__")
}
fn is_callback(token: &str) -> bool {
    matches!(token, "=>" | "function")
}

/// 코드를 조각으로 나눈다. 문자열은 앞에 `"` 를 붙여 적고, 글 안에 끼운 식은 괄호로 편다. `a['b']` 는 `a.b` 로 적는다.
fn tokenize(source: &str, python: bool) -> Vec<String> {
    let (js, mut out) = (!python, Vec::<String>::new());
    let pattern = if js {
        re!(r#"(//[^\n]*|/\*[\s\S]*?\*/)|("(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|`(?:[^`\\]|\\[\s\S])*`?)|[A-Za-z0-9_$]+|\.\.\.|[=!]==?|=>|&&|\|\||\?\?|\?\.|\+=|[^ \t\r]"#)
    } else {
        re!(r##"(#[^\n]*)|([rRbBuUfF]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?))|[A-Za-z0-9_$]+|[=!]=|\+=|\*\*|[^ \t\r]"##)
    };
    for found in pattern.captures_iter(source).filter(|found| found.get(1).is_none()) {
        let token = &found[0];
        if out.last().is_some_and(|last| last == "?.") {
            out.pop();
            if !matches!(token, "[" | "(") {
                out.push(".".to_owned());
            }
        }
        let n = out.len();
        if found.get(2).is_some() {
            let filled = if js { token.starts_with('`') } else { re!(r"^[A-Za-z]*[fF]").is_match(token) };
            let part = if js { re!(r"\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}") } else { re!(r"\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}") };
            for inner in part.captures_iter(&token.replace("{{", "")).filter(|_| filled) {
                out.extend(["+", "("].map(str::to_owned));
                out.extend(tokenize(&inner[1], python));
                out.push(")".to_owned());
            }
            if out.len() > n {
                out.insert(n, "(".to_owned());
                out.push(")".to_owned());
            } else {
                out.push(format!("\"{}", re!(r#"^[A-Za-z]*["'`]+|["'`]+$"#).replace_all(token, "")));
            }
        } else if token == "]" && n > 2 && out[n - 1].starts_with('"') && out[n - 2] == "[" && is_target(&out[n - 3]) {
            out[n - 2] = ".".to_owned();
            out[n - 1].remove(0);
        } else {
            out.push(token.to_owned());
        }
    }
    out
}

/// 한 줄 코드 하나. 괄호의 짝과 바깥 괄호, 환경변수가 담긴 변수의 이름을 안다.
struct Code {
    python: bool,
    tokens: Vec<String>,
    parent: Vec<Option<usize>>,
    pair: Vec<Option<usize>>,
    names: HashMap<String, Exposure>,
}

impl Code {
    fn new(source: &str, python: bool) -> Self {
        let mut code = Self { python, tokens: Vec::new(), parent: Vec::new(), pair: Vec::new(), names: HashMap::new() };
        let mut open = Vec::<usize>::new();
        for token in tokenize(source, python).into_iter().take(MAX_TOKENS) {
            let at = code.tokens.len();
            if token == "\n" && open.last().is_some_and(|&top| code.tokens[top] != "{") {
                continue;
            }
            let opened = if matches!(token.as_str(), ")" | "]" | "}") { open.pop() } else { None };
            if let Some(top) = opened {
                code.pair[top] = Some(at);
            }
            code.pair.push(opened);
            code.parent.push(open.last().copied());
            if matches!(token.as_str(), "(" | "[" | "{") {
                open.push(at);
            }
            code.tokens.push(if token == "\n" { ";".to_owned() } else { token });
        }
        for top in open {
            code.pair[top] = Some(code.tokens.len());
        }
        (1..code.tokens.len()).for_each(|at| code.remember(at));
        code
    }

    /// at 의 조각. 없으면 빈 글.
    fn at(&self, at: usize) -> &str {
        self.tokens.get(at).map_or("", String::as_str)
    }
    fn back(&self, at: usize, by: usize) -> &str {
        at.checked_sub(by).map_or("", |at| self.at(at))
    }
    fn owner(&self, at: usize) -> &str {
        if self.back(at, 1) == "." { self.back(at, 2) } else { "" }
    }
    fn after(&self, open: usize) -> usize {
        self.tokens.len().min(self.pair[open].unwrap_or(open) + 1)
    }

    /// at 에서 끝나는 `a.b(c).d` 꼴의 첫 자리.
    fn begin(&self, mut at: usize) -> usize {
        loop {
            if matches!(self.at(at), ")" | "]" | "}") {
                at = self.pair[at].unwrap_or(at);
            }
            if matches!(self.at(at), "(" | "[") && is_target(self.back(at, 1)) {
                at -= 1;
            } else if at > 1 && self.back(at, 1) == "." {
                at -= 2;
            } else {
                return at;
            }
        }
    }

    /// from 부터 같은 깊이에서 stop 에 있는 첫 자리. 없으면 to.
    fn until(&self, mut from: usize, to: usize, stop: &[&str]) -> usize {
        while from < to && !stop.contains(&self.at(from)) {
            from = if matches!(self.at(from), "(" | "[" | "{") { self.after(from) } else { from + 1 };
        }
        from.min(to)
    }

    /// 이름으로 값 하나를 고를 때. 변수로 고르면 코드가 이름을 모두 도는지, 비밀 이름을 적었는지로 짐작한다.
    fn chosen(&self, key: &str) -> Exposure {
        let secret = |token: &str| token.strip_prefix('"').is_some_and(is_secret);
        let one = |found: bool| if found { One } else { Nothing };
        if key.starts_with('"') {
            return one(secret(key));
        }
        let loops = (0..self.tokens.len()).filter(|&at| self.mapping(at) == Mapping).any(|at| {
            let start = self.begin(at);
            let before = self.back(start, 1);
            (matches!(before, "in" | "of") && self.tokens[start.saturating_sub(5)..start].iter().any(|token| token == "for"))
                || (self.at(at + 1) == "." && self.at(at + 2) == "keys")
                || (before == "(" && matches!(self.back(start, 2), "keys" | "ownKeys" | "getOwnPropertyNames" | "list" | "sorted" | "set"))
        });
        if loops { Values } else { one(self.tokens.iter().any(|token| secret(token))) }
    }

    /// at 의 낱말이 환경변수 객체이거나 거기서 온 변수일 때 내는 것.
    fn mapping(&self, at: usize) -> Exposure {
        let (token, owner) = (self.at(at), self.owner(at));
        let whole = if self.python {
            matches!(token, "environ" | "environb")
        } else {
            token == "env"
                && (matches!(owner, "process" | "Bun")
                    || (owner == ")" && matches!(self.back(at, 3), "\"process" | "\"node:process"))
                    || (owner == "Deno" && matches!(self.at(at + 2), "toObject" | "get")))
        };
        let known = || if owner.is_empty() { self.names.get(token).copied() } else { None };
        if whole { Mapping } else { known().unwrap_or(Nothing) }
    }

    /// to 앞까지 붙은 `.이름`·`.메서드()`·`[자리]` 를 지난 뒤에 남는 것과 그 다음 자리.
    fn follow(&self, mut kind: Exposure, mut at: usize, to: usize) -> (Exposure, usize) {
        while kind != Nothing && at < to && (self.at(at) == "[" || (self.at(at) == "." && at + 1 < self.tokens.len())) {
            let index = self.at(at) == "[";
            let (member, call) = if index { ("", false) } else { (self.at(at + 1), self.at(at + 2) == "(") };
            let end = if index { self.after(at) } else if call { self.after(at + 2) } else { at + 2 };
            kind = match (kind, member) {
                (Mapping, _) if index => self.chosen(self.at(at + 1)),
                (Mapping, _) if !call => if is_secret(member) { One } else { Nothing },
                (Mapping, "get" | "pop" | "setdefault" | "__getitem__") => self.chosen(self.at(at + 3)),
                (Mapping, "toObject" | "copy") => Mapping,
                (Mapping, "items" | "values") if self.python => Values,
                (One, "toString" | "valueOf" | "trim" | "strip" | "split" | "encode" | "decode" | "concat" | "upper" | "lower" | "toUpperCase" | "toLowerCase") => One,
                (Nothing | One | Mapping, _) => Nothing,
                (Values, _) if index => if self.at(at + 1) == "0" && self.at(at + 2) == "]" { Nothing } else { Values },
                (Values, _) if counts(member) => Nothing,
                // 콜백이 무엇을 내는지는 그 안에서 따로 본다.
                (Values, "map" | "flatMap" | "forEach" | "reduce") if (at + 3..end).any(|at| is_callback(self.at(at))) => Nothing,
                (Values, "map") if self.at(at + 3) == "Boolean" && self.at(at + 4) == ")" => Nothing,
                (Values, _) => Values,
            };
            at = end;
        }
        (kind, at)
    }

    /// 참·거짓이나 비교로만 쓰는 자리, 또는 반복 변수를 적은 자리인지.
    fn tested(&self, start: usize, end: usize, from: usize, to: usize) -> bool {
        let compares = |token: &str| matches!(token, "==" | "===" | "!=" | "!==" | "is" | "not" | "in" | "of");
        if (start > from && (compares(self.back(start, 1)) || matches!(self.back(start, 1), "!" | "typeof" | "if" | "elif" | "while")))
            || (end < to && (compares(self.at(end)) || matches!(self.at(end), "&&" | "=>" | "and" | "instanceof")))
        {
            return true;
        }
        if !self.python {
            let next = self.until(end, to, &["?", ",", ";", ":", ")", "]", "}", "=>"]);
            return next < to && self.at(next) == "?";
        }
        let listed = (0..start).rev().map(|at| self.at(at)).take_while(|token| is_word(token) || *token == ",");
        if listed.into_iter().any(|token| token == "lambda") {
            return true;
        }
        let mut at = start;
        while at > from {
            at -= 1;
            match self.at(at) {
                ")" | "]" | "}" => at = self.pair[at].unwrap_or(at),
                "if" | "elif" | "while" => return true,
                "," | ";" | ":" | "(" | "[" | "{" | "else" | "for" | "in" => return false,
                _ => {}
            }
        }
        false
    }

    /// from 부터 to 앞까지의 식을 출력하면 나오는 것.
    fn leak(&self, from: usize, to: usize) -> Exposure {
        let (mut most, mut at) = (Nothing, from);
        while at < to && most < Values {
            most = most.max(self.reaches(at, from, to));
            // 모르는 함수의 괄호 안에서는 나오는 것이 없다.
            let unknown = at > from && self.at(at) == "(" && callable(self.back(at, 1)) && !carries(self.back(at, 1));
            at = if unknown { self.after(at) } else { at + 1 };
        }
        most
    }

    /// at 의 낱말에서 나온 값이 바깥 함수들을 지나 식 끝까지 남는지.
    fn reaches(&self, at: usize, from: usize, to: usize) -> Exposure {
        let getenv = self.python && matches!(self.at(at), "getenv" | "getenvb") && self.at(at + 1) == "(";
        let (kind, next) = if getenv { (self.chosen(self.at(at + 2)), self.after(at + 1)) } else { (self.mapping(at), at + 1) };
        let (mut kind, mut end) = self.follow(kind, next, to);
        let mut start = if kind == Nothing { at } else { self.begin(at) };
        while kind != Nothing {
            let (before, names) = (if start > from { self.back(start, 1) } else { "" }, self.python && kind == Mapping);
            if self.tested(start, end, from, to) || (names && before == "*") {
                return Nothing;
            }
            let Some(open) = self.parent[start].filter(|&open| open >= from) else { return kind };
            let bracket = self.at(open);
            let callee = if bracket == "{" { "" } else { self.back(open, 1) };
            let called = bracket == "(" && callable(callee);
            // 파이썬에서 객체를 그대로 받으면 이름만 도는 함수가 있다.
            let iterates = names && matches!(callee, "list" | "sorted" | "set" | "tuple" | "reversed" | "enumerate" | "join" | "map");
            if (bracket == "[" && is_target(callee)) || (called && (!carries(callee) || iterates || self.converts(open, start))) {
                return Nothing;
            }
            let whole = if called { matches!(callee, "dict" | "assign" | "freeze" | "structuredClone") } else { bracket == "(" || (bracket == "{" && matches!(before, "..." | "**")) };
            start = self.begin(open);
            (kind, end) = self.follow(if kind == Mapping && !whole { Values } else { kind }, self.after(open), to);
        }
        Nothing
    }

    /// open 의 함수가 start 의 값들을 콜백에 넘기거나 길이·이름으로만 바꾸는지. 콜백이 무엇을 내는지는 그 안에서 따로 본다.
    fn converts(&self, open: usize, start: usize) -> bool {
        let (callee, end) = (self.back(open, 1), self.pair[open].unwrap_or(open));
        let lambda = self.python && self.at(open + 1) == "lambda";
        let comma = self.until(if lambda { self.until(open + 1, end, &[":"]) + 1 } else { open + 1 }, end, &[","]);
        if !self.python {
            return callee == "from" && start < comma && (comma..end).any(|at| is_callback(self.at(at)));
        }
        let first = || self.tokens.get(open + 1..comma).unwrap_or_default().concat();
        // 길이·자료형·참거짓이나 짝의 이름만 남기는 함수.
        let measures = || matches!(first().as_str(), "len" | "type" | "bool" | "itemgetter(0)" | "operator.itemgetter(0)");
        start > comma && ((lambda && matches!(callee, "map" | "reduce")) || (callee == "map" && measures()))
    }

    /// from 부터 to 앞까지에 값이 그대로 쓰인 자리가 있는지. 모르는 함수에 넘긴 것도 센다.
    fn uses(&self, from: usize, to: usize) -> bool {
        (from..to).any(|at| {
            let (kind, end) = self.follow(self.mapping(at), at + 1, to);
            kind != Nothing && !self.tested(self.begin(at), end, from, to)
        })
    }

    /// at 에서 시작하는 콜백이 환경변수 값을 받으면 그 매개변수(from 부터 to 앞까지)의 이름을 적는다. body 는 본문의 첫 자리다.
    fn callback(&mut self, at: usize, (from, to): (usize, usize), body: usize) {
        let Some(open) = self.parent[at].filter(|&open| open > 0 && self.at(open) == "(") else { return };
        let (end, reduces) = (self.pair[open].unwrap_or(open), self.back(open, 1) == "reduce");
        let (next, mut last) = (self.until(body, end, &[","]), 0);
        let source = if self.python {
            if !matches!(self.back(open, 1), "map" | "reduce") {
                return;
            }
            last = if reduces { self.until(next + 1, end, &[","]) } else { end };
            next + 1..last
        } else if open < 3 || self.back(open, 2) != "." {
            return;
        } else if self.back(open, 1) == "from" {
            open + 1..self.until(open + 1, end, &[","])
        } else {
            self.begin(open)..open - 2
        };
        if self.leak(source.start, source.end) != Values {
            return;
        }
        if !reduces {
            return self.receives(from, to);
        }
        // 모으는 변수는 첫 값 없이 시작하거나 본문이 값을 그대로 쓸 때만 값을 담는다.
        let comma = self.until(from, to, &[","]);
        if comma < to {
            self.receives(comma + 1, self.until(comma + 1, to, &[","]));
        }
        if (if self.python { last } else { next }) >= end || self.uses(body, next) {
            self.receives(from, comma);
        }
    }

    /// from 부터 to 앞까지 적은 변수 가운데 값을 받는 것. 환경변수 짝을 받는 `[k, v]` 는 뒤의 것이고 `[k]` 에는 없다.
    fn receives(&mut self, from: usize, to: usize) {
        let open = (from..to).find(|&at| !self.python && self.at(at) == "[");
        let range = open.map_or(from..to, |open| open + 1..self.pair[open].unwrap_or(to).min(self.tokens.len()));
        let list = self.tokens.get(range).unwrap_or_default();
        let mut words = list.iter().filter(|token| is_word(token) && !matches!(token.as_str(), "const" | "let" | "var"));
        let name = if self.python || open.is_some() { words.next_back() } else { words.next() }.cloned();
        if let Some(name) = name.filter(|_| open.is_none() || list.iter().any(|token| token == ",")) {
            self.names.insert(name, Values);
        }
    }

    /// at 의 대입·반복·콜백이 환경변수를 변수에 담으면 그 이름을 적는다.
    fn remember(&mut self, at: usize) {
        let (size, before) = (self.tokens.len(), self.back(at, 1).to_owned());
        match self.at(at) {
            sign @ ("=" | "+=") => {
                let (fresh, end) = (sign == "=", self.until(at + 1, size, &[",", ";", ")", "]", "}"]));
                let kind = self.leak(at + 1, end);
                if is_word(&before) && self.back(at, 2) != "." {
                    if kind != Nothing {
                        self.names.insert(before, kind);
                    } else if fresh && end > at + 1 {
                        self.names.remove(&before);
                    }
                } else if before == "}" && !self.python {
                    for i in self.pair[at - 1].unwrap_or(at) + 1..at - 1 {
                        if kind == Mapping && is_word(self.at(i)) && is_secret(self.at(i)) {
                            let name = self.at(if self.at(i + 1) == ":" { i + 2 } else { i }).to_owned();
                            self.names.insert(name, One);
                        }
                        if self.at(i) == "env" && self.at(at + 1) == "process" && end == at + 2 {
                            self.names.insert("env".to_owned(), Mapping);
                        }
                    }
                }
            }
            "in" | "of" => {
                let from = (0..at).rev().find(|&from| matches!(self.at(from), "for" | "in" | "of" | "if" | ";")).filter(|&from| self.at(from) == "for");
                let Some(from) = from else { return };
                if self.leak(at + 1, self.until(at + 1, size, &[":", ";", ")", "]", "}", "if", "for", "else"])) == Values {
                    self.receives(from + 1, at);
                }
            }
            "=>" => {
                let from = if before == ")" { self.pair[at - 1].unwrap_or(at - 1) } else { at - 1 };
                let params = if from < at - 1 { (from + 1, at - 1) } else { (from, at) };
                self.callback(from, params, at + 1);
            }
            "lambda" if self.python => {
                let to = self.until(at + 1, size, &[":", ";"]);
                self.callback(at, (at + 1, to), to + 1);
            }
            "function" if !self.python => {
                let open = self.until(at + 1, size, &["(", ";"]);
                if let Some(to) = self.pair.get(open).copied().flatten() {
                    self.callback(at, (open + 1, to), to + 1);
                }
            }
            _ => {}
        }
    }

    /// at 의 낱말이 출력 함수면 그것이 내는 것.
    fn prints(&self, at: usize) -> Exposure {
        let (token, owner) = (self.at(at), self.owner(at));
        let prints = if self.python {
            matches!(token, "print" | "pprint" | "pp") || (matches!(token, "write" | "writelines") && matches!(owner, "stdout" | "stderr" | "buffer"))
        } else {
            owner == "console" || (matches!(token, "write" | "end") && matches!(owner, "stdout" | "stderr"))
        };
        if prints && self.at(at + 1) == "(" {
            return self.leak(at + 2, self.pair[at + 1].unwrap_or(at));
        }
        // 출력 함수 자체를 넘기는 `map(print, 값들)` 과 `값들.forEach(console.log)`.
        let Some(open) = self.parent[at].filter(|&open| prints && open > 2) else { return Nothing };
        let passed = match self.python {
            true if self.at(at + 1) == "," => self.leak(at + 2, self.pair[open].unwrap_or(at)),
            false if self.back(open, 2) == "." => self.leak(self.begin(open), open - 2),
            true | false => Nothing,
        };
        if passed == Values { Values } else { Nothing }
    }

    /// 코드를 돌리면 화면에 나오는 것. evaluated 는 마지막 식의 값도 찍는 -p 다.
    fn shows(&self, evaluated: bool) -> Exposure {
        let most = (0..self.tokens.len()).map(|at| self.prints(at)).max().unwrap_or(Nothing);
        let to = self.tokens.iter().rposition(|token| token != ";").map_or(0, |last| last + 1);
        let from = (0..to).rev().find(|&at| self.at(at) == ";" && self.parent[at].is_none()).map_or(0, |at| at + 1);
        if evaluated { most.max(self.leak(from, to)) } else { most }
    }
}

/// 인터프리터의 인자로 준 한 줄 코드가 내는 것. 한 줄 코드가 아니면 Nothing.
pub(super) fn inline_shows(name: &str, args: &[String]) -> Exposure {
    let python = re!(r"^(?:python|py)[0-9.]*$").is_match(name);
    if !python && !matches!(name, "node" | "nodejs" | "bun" | "deno") {
        return Nothing;
    }
    let (mut evaluates, mut prints, mut i) = (false, false, 0);
    while let Some(arg) = args.get(i) {
        let given = if python { re!(r"^-[bBdEhiIOPqRsSuvVx]*c([\s\S]*)$") } else { re!(r"^--(?:eval|print)=([\s\S]*)$") };
        if let Some(given) = given.captures(arg) {
            let next = args.get(i + 1).filter(|_| python && given[1].is_empty());
            return Code::new(next.map_or(&given[1], |next| next.as_str()), python).shows(prints || arg.starts_with("--print"));
        }
        let valued = if python { re!(r"^-[XW]$") } else { re!(r"^(?:-r|-C|--(?:require|import|loader|experimental-loader|conditions|input-type|env-file|ext|config))$") };
        if !python && matches!(arg.as_str(), "-e" | "-p" | "-pe" | "--eval" | "--print") {
            evaluates = true;
            prints |= arg.contains('p');
        } else if name == "deno" && arg == "eval" && !evaluates {
            evaluates = true;
        } else if valued.is_match(arg) {
            i += 1;
        } else if !arg.starts_with('-') || arg == "-" || (python && arg == "-m") {
            return if evaluates { Code::new(arg, false).shows(prints) } else { Nothing };
        }
        i += 1;
    }
    Nothing
}
