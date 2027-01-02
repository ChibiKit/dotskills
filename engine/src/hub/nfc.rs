//! 같은 글자의 다른 표기(NFC·NFD)를 견주기 전에 하나로 모은다. macOS 의 파일 이름이나 일부 앱에서 복사한 글은 `결` 을 `ㄱㅕㄹ` 로 나누어 온다.
//! 저장한 글은 바꾸지 않는다. 비교하고 찾을 때만 쓴다.
//!
//! 유니코드의 NFC 그대로다. 글자를 끝까지 나누고, 결합 부호를 급의 순서로 놓고, 다시 합친다. 표는 `nfc_tables` 에 있고 한글은 계산한다.
use super::nfc_tables::{CLASSES, COMPOSED, DECOMPOSED};
use std::borrow::Cow;

const SYLLABLES: u32 = 0xac00;
const LEADS: u32 = 0x1100;
const VOWELS: u32 = 0x1161;
/// 받침이 없는 것을 0 으로 치므로 첫 받침보다 하나 앞이다.
const TAILS: u32 = 0x11a7;
const LAST_SYLLABLE: u32 = SYLLABLES + 19 * 21 * 28 - 1;

/// 나누어도 그대로이고 앞 글자에 붙지도 않는 흔한 글자. 이런 글자뿐이면 이미 NFC 다.
fn is_settled(c: char) -> bool {
    matches!(c, '\0'..='\u{2ff}' | '\u{ac00}'..='\u{d7a3}' | '\u{4e00}'..='\u{9fff}')
}

/// 결합 급. 0 이면 다른 글자에 붙는 부호가 아니다.
fn class(code: u32) -> u8 {
    let at = CLASSES.partition_point(|(_, last, _)| *last < code);
    CLASSES.get(at).filter(|(first, ..)| *first <= code).map_or(0, |(.., class)| *class)
}

/// 끝까지 나눈 글자를 `out` 에 급과 함께 더한다.
fn decompose(code: u32, out: &mut Vec<(u8, u32)>) {
    if let SYLLABLES..=LAST_SYLLABLE = code {
        let at = code - SYLLABLES;
        out.extend([(0, LEADS + at / 588), (0, VOWELS + at % 588 / 28)]);
        if !at.is_multiple_of(28) {
            out.push((0, TAILS + at % 28));
        }
        return;
    }
    match DECOMPOSED.binary_search_by_key(&code, |(whole, ..)| *whole) {
        Ok(at) => {
            let (_, first, second) = DECOMPOSED[at];
            decompose(first, out);
            if second != 0 {
                decompose(second, out);
            }
        }
        Err(_) => out.push((class(code), code)),
    }
}

/// 이어진 두 글자를 합친 글자. 합칠 수 없으면 `None`.
fn pair(first: u32, second: u32) -> Option<u32> {
    match (first, second) {
        (0x1100..=0x1112, 0x1161..=0x1175) => Some(SYLLABLES + ((first - LEADS) * 21 + (second - VOWELS)) * 28),
        (SYLLABLES..=LAST_SYLLABLE, 0x11a8..=0x11c2) if (first - SYLLABLES).is_multiple_of(28) => Some(first + second - TAILS),
        _ => COMPOSED.binary_search_by_key(&(first, second), |(a, b, _)| (*a, *b)).ok().map(|at| COMPOSED[at].2),
    }
}

pub(super) fn compose(text: &str) -> Cow<'_, str> {
    if text.chars().all(is_settled) {
        return Cow::Borrowed(text);
    }
    let mut parts = Vec::with_capacity(text.len());
    text.chars().for_each(|c| decompose(c.into(), &mut parts));
    // 부호가 이어진 곳마다 급의 순서로 놓는다. 급이 같으면 적힌 순서를 지킨다.
    for marks in parts.chunk_by_mut(|a, b| a.0 != 0 && b.0 != 0) {
        marks.sort_by_key(|(class, _)| *class);
    }
    let mut out: Vec<(u8, u32)> = Vec::with_capacity(parts.len());
    // 부호가 붙을 글자의 자리.
    let mut starter: Option<usize> = None;
    for (class, code) in parts {
        if let Some(at) = starter {
            // 사이에 남은 부호가 급이 같거나 크면 그 너머로는 붙지 못한다. 바로 이어졌으면 막는 것이 없다.
            let blocked = at + 1 < out.len() && out.last().is_some_and(|(between, _)| *between >= class);
            if let Some(joined) = pair(out[at].1, code).filter(|_| !blocked) {
                out[at].1 = joined;
                continue;
            }
        }
        if class == 0 {
            starter = Some(out.len());
        }
        out.push((class, code));
    }
    Cow::Owned(out.into_iter().filter_map(|(_, code)| char::from_u32(code)).collect())
}

#[cfg(test)]
mod tests {
    use super::compose;

    #[test]
    fn decomposed_text_becomes_the_composed_text() {
        for (apart, whole) in [
            ("\u{1100}\u{1167}\u{11af}\u{110c}\u{1166}", "결제"),
            ("\u{1112}\u{1175}\u{11c2}", "힣"),
            ("\u{304b}\u{3099}\u{30cf}\u{309a}\u{30a6}\u{3099}\u{3061}\u{3099}\u{30c8}\u{3099}", "がパヴぢド"),
            ("A\u{30a}sa \u{212b}ngstro\u{308}m", "Åsa Ångström"),
            ("Dvor\u{30c}a\u{301}k", "Dvořák"),
            ("Vie\u{323}\u{302}t Vie\u{302}\u{323}t Vi\u{ea}\u{323}t", "Việt Việt Việt"),
            ("Αθη\u{301}να", "Αθήνα"),
            ("И\u{306}од", "Йод"),
            ("a\u{301}n\u{303}o c\u{327}a u\u{308}ber E\u{302}", "áño ça über Ê"),
        ] {
            assert_eq!(compose(apart), whole);
            assert_eq!(compose(whole), whole);
        }
    }

    #[test]
    fn what_does_not_combine_stays() {
        for text in ["", "plain", "결제", "\u{11af}", "\u{301}x", "가\u{1161}", "각\u{11a8}", "あ\u{3099}", "x\u{301}", "か\u{309a}"] {
            assert_eq!(compose(text), text);
        }
    }

    /// 글자마다 혼자, 부호를 어긋난 순서로 붙여서, 끝까지 나누어서 합쳐 본다. 값은 유니코드 15.1 을 쓰는 다른 구현(파이썬 `unicodedata`)으로 셈했다.
    #[test]
    fn every_character_agrees_with_another_implementation() {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        // 나누어지거나 붙는 글자가 없는 한자와 빈 자리는 건너뛴다.
        for c in ('\0'..'\u{4e00}').chain('\u{a000}'..'\u{20000}').chain('\u{2f800}'..'\u{2fa20}') {
            let mut apart = Vec::new();
            super::decompose(c.into(), &mut apart);
            let apart: String = apart.into_iter().filter_map(|(_, code)| char::from_u32(code)).collect();
            for text in [c.to_string(), format!("{c}\u{323}\u{302}"), format!("a{c}\u{301}\u{323}\u{304}"), apart] {
                hash.update(compose(&text).as_bytes());
                hash.update(b"\n");
            }
        }
        assert_eq!(format!("{:x}", hash.finalize()), "e68dc87f570cd6b884fa9ae3cab21915912968180bd8cfdef14155b2d2f03da9");
    }
}
