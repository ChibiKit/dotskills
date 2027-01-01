//! 같은 글자의 다른 표기(NFC·NFD)를 견주기 전에 하나로 모은다. macOS 의 파일 이름이나 일부 앱에서 복사한 글은 `결` 을 `ㄱㅕㄹ` 로 나누어 온다.
//! 저장한 글은 바꾸지 않는다. 비교하고 찾을 때만 쓴다.
//! shortcut: 한글·가나와 화면의 여덟 언어가 쓰는 라틴 글자만 모은다. 다른 글자의 결합 부호도 견줘야 하면 유니코드 표 전체를 쓰는 라이브러리로 바꾼다.
use std::borrow::Cow;

/// 결합 부호와, 그 부호가 붙는 글자들과 붙은 뒤의 글자들.
const LATIN: &[(char, &str, &str)] = &[
    ('\u{300}', "aeiouAEIOU", "àèìòùÀÈÌÒÙ"),
    ('\u{301}', "aeiouyAEIOUY", "áéíóúýÁÉÍÓÚÝ"),
    ('\u{302}', "aeiouAEIOU", "âêîôûÂÊÎÔÛ"),
    ('\u{303}', "anoANO", "ãñõÃÑÕ"),
    ('\u{308}', "aeiouyAEIOUY", "äëïöüÿÄËÏÖÜŸ"),
    ('\u{327}', "cC", "çÇ"),
];

/// 앞 글자에 붙을 수 있는 글자인지.
fn joins(c: char) -> bool {
    matches!(c, '\u{1161}'..='\u{1175}' | '\u{11a8}'..='\u{11c2}' | '\u{3099}' | '\u{309a}' | '\u{300}'..='\u{327}')
}

/// 이어진 두 글자를 한 글자로 모은 것. 모을 수 없으면 `None`.
fn pair(first: char, second: char) -> Option<char> {
    let (a, b) = (u32::from(first), u32::from(second));
    match (first, second) {
        ('\u{1100}'..='\u{1112}', '\u{1161}'..='\u{1175}') => char::from_u32(0xac00 + ((a - 0x1100) * 21 + (b - 0x1161)) * 28),
        ('\u{ac00}'..='\u{d7a3}', '\u{11a8}'..='\u{11c2}') if (a - 0xac00).is_multiple_of(28) => char::from_u32(a + b - 0x11a7),
        (_, '\u{3099}' | '\u{309a}') => kana(a, second == '\u{309a}'),
        _ => {
            let (_, bases, composed) = LATIN.iter().find(|(mark, _, _)| *mark == second)?;
            composed.chars().nth(bases.chars().position(|base| base == first)?)
        }
    }
}

/// 탁점이나 반탁점이 붙은 가나. 가타카나는 히라가나에서 0x60 떨어져 있다.
fn kana(code: u32, half: bool) -> Option<char> {
    let hiragana = if code >= 0x30a1 { code - 0x60 } else { code };
    match (hiragana, half) {
        (0x3046, false) => char::from_u32(code + 0x4e),
        (0x304b..=0x3061, false) if hiragana % 2 == 1 => char::from_u32(code + 1),
        (0x3064 | 0x3066 | 0x3068 | 0x306f | 0x3072 | 0x3075 | 0x3078 | 0x307b, false) => char::from_u32(code + 1),
        (0x306f | 0x3072 | 0x3075 | 0x3078 | 0x307b, true) => char::from_u32(code + 2),
        _ => None,
    }
}

pub(super) fn compose(text: &str) -> Cow<'_, str> {
    if !text.contains(joins) {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match out.chars().next_back().and_then(|last| pair(last, c)) {
            Some(joined) => {
                out.pop();
                out.push(joined);
            }
            None => out.push(c),
        }
    }
    Cow::Owned(out)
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
}
