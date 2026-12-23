//! 최상위 JSON 배열의 각 원소 바이트 스팬을 뽑는 경량 구조 스캐너.
//!
//! `serde_json` 재직렬화는 공백·키 순서를 바꿔 **바이트 단위 원문 보존**이 깨지므로,
//! 여기서는 원문 `&str`에 대한 바이트 오프셋 스팬만 돌려준다. 입력은 유효 UTF-8이고
//! 구조 문자(`{}[]",:` 공백)는 모두 ASCII라 스팬 경계는 항상 문자 경계에 떨어진다.
//! 잘린/깨진 JSON이면 `None`을 돌려주어 호출부가 로그/텍스트 폴백으로 안전 강등한다.

struct Scanner<'a> {
    b: &'a [u8],
    i: usize,
    depth: usize,
}

type Span = (usize, usize);

/// 재귀 깊이 상한. 초과하면 스택을 지키려 `Err`로 안전 폴백한다(호출부에서 `None`).
const MAX_DEPTH: usize = 128;

impl<'a> Scanner<'a> {
    fn skip_ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\r' | b'\n') {
            self.i += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    fn scan_string(&mut self) -> Result<(), ()> {
        // self.b[self.i] == b'"'
        self.i += 1;
        while let Some(c) = self.peek() {
            self.i += 1;
            if c == b'\\' {
                if self.peek().is_some() {
                    self.i += 1;
                } else {
                    return Err(());
                }
            } else if c == b'"' {
                return Ok(());
            }
        }
        Err(())
    }

    fn scan_primitive(&mut self) -> Result<(), ()> {
        let start = self.i;
        while let Some(c) = self.peek() {
            match c {
                b',' | b']' | b'}' | b' ' | b'\t' | b'\r' | b'\n' => break,
                _ => self.i += 1,
            }
        }
        if self.i == start {
            Err(())
        } else {
            Ok(())
        }
    }

    fn scan_value(&mut self) -> Result<(), ()> {
        // 재귀는 모두 이 함수를 거치므로(scan_object·scan_array_children → scan_value),
        // 여기서 깊이를 세면 임의로 깊은 중첩 입력의 스택 넘침을 막는다.
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(());
        }
        self.skip_ws();
        let result = match self.peek().ok_or(())? {
            b'"' => self.scan_string(),
            b'{' => self.scan_object(),
            b'[' => {
                self.scan_array_children()?;
                Ok(())
            }
            _ => self.scan_primitive(),
        };
        self.depth -= 1;
        result
    }

    fn scan_array_children(&mut self) -> Result<Vec<Span>, ()> {
        // self.b[self.i] == b'['
        self.i += 1;
        let mut spans = Vec::new();
        loop {
            self.skip_ws();
            match self.peek().ok_or(())? {
                b']' => {
                    self.i += 1;
                    break;
                }
                _ => {
                    let start = self.i;
                    self.scan_value()?;
                    let end = self.i;
                    spans.push((start, end));
                    self.skip_ws();
                    match self.peek().ok_or(())? {
                        b',' => self.i += 1,
                        b']' => {
                            self.i += 1;
                            break;
                        }
                        _ => return Err(()),
                    }
                }
            }
        }
        Ok(spans)
    }

    fn scan_object(&mut self) -> Result<(), ()> {
        // self.b[self.i] == b'{'
        self.i += 1;
        loop {
            self.skip_ws();
            match self.peek().ok_or(())? {
                b'}' => {
                    self.i += 1;
                    break;
                }
                b'"' => {
                    self.scan_string()?;
                    self.skip_ws();
                    if self.peek() != Some(b':') {
                        return Err(());
                    }
                    self.i += 1;
                    self.scan_value()?;
                    self.skip_ws();
                    match self.peek().ok_or(())? {
                        b',' => self.i += 1,
                        b'}' => {
                            self.i += 1;
                            break;
                        }
                        _ => return Err(()),
                    }
                }
                _ => return Err(()),
            }
        }
        Ok(())
    }

    /// 이 객체의 배열-값 필드들의 원소 스팬 목록을 모은다(최상위 필드만).
    fn scan_object_arrays(&mut self) -> Result<Vec<Vec<Span>>, ()> {
        // self.b[self.i] == b'{'
        self.i += 1;
        let mut arrays = Vec::new();
        loop {
            self.skip_ws();
            match self.peek().ok_or(())? {
                b'}' => {
                    self.i += 1;
                    break;
                }
                b'"' => {
                    self.scan_string()?;
                    self.skip_ws();
                    if self.peek() != Some(b':') {
                        return Err(());
                    }
                    self.i += 1;
                    self.skip_ws();
                    if self.peek() == Some(b'[') {
                        let children = self.scan_array_children()?;
                        arrays.push(children);
                    } else {
                        self.scan_value()?;
                    }
                    self.skip_ws();
                    match self.peek().ok_or(())? {
                        b',' => self.i += 1,
                        b'}' => {
                            self.i += 1;
                            break;
                        }
                        _ => return Err(()),
                    }
                }
                _ => return Err(()),
            }
        }
        Ok(arrays)
    }
}

/// 입력이 최상위 JSON 배열(또는 대형 배열 필드를 가진 객체)이면 그 원소들의
/// 바이트 스팬을 돌려준다. 그 외(스칼라·배열 없는 객체·깨진 JSON)는 `None`.
pub fn find_primary_array(raw: &str) -> Option<Vec<Span>> {
    let b = raw.as_bytes();
    let mut sc = Scanner { b, i: 0, depth: 0 };
    sc.skip_ws();
    let first = *b.get(sc.i)?;
    let result = match first {
        b'[' => {
            let children = sc.scan_array_children().ok()?;
            sc.skip_ws();
            if sc.i != b.len() {
                return None; // 뒤에 잡쓰레기가 붙으면 신뢰하지 않는다
            }
            children
        }
        b'{' => {
            let arrays = sc.scan_object_arrays().ok()?;
            sc.skip_ws();
            if sc.i != b.len() {
                return None;
            }
            arrays.into_iter().max_by_key(|v| v.len())?
        }
        _ => return None,
    };
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deep_nesting_falls_back_to_none() {
        // 상한(MAX_DEPTH)보다 깊게 중첩된 배열은 스택을 지키려 안전 폴백한다.
        let deep = format!("{}{}", "[".repeat(MAX_DEPTH + 50), "]".repeat(MAX_DEPTH + 50));
        assert_eq!(find_primary_array(&deep), None);
        // 상한 안쪽의 얕은 중첩은 정상 동작한다(폴백이 정상 입력을 깨지 않는다).
        assert!(find_primary_array("[[1,2],[3,4]]").is_some());
    }
}
