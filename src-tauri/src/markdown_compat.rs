//! Export-copy conversions only. No changes to stored Markdown or backup data.
use std::collections::HashMap;

fn escaped(text: &str, at: usize) -> bool {
    text[..at].bytes().rev().take_while(|c| *c == b'\\').count() % 2 == 1
}

fn marker(text: &str, from: usize) -> Option<usize> {
    text[from..]
        .match_indices("```")
        .map(|(at, _)| at + from)
        .find(|at| !escaped(text, *at))
}

fn prose_underscores(text: &str) -> String {
    let mut replacements: Vec<(usize, usize, &str)> = Vec::new();
    let mut opened: HashMap<usize, usize> = HashMap::new();
    let bytes = text.as_bytes();
    let mut at = 0;
    let word =
        |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '/' | '\\'));
    while at < bytes.len() {
        // Protected code, HTML tags and link destinations are copied verbatim.
        let tail = &text[at..];
        let protected_end = if (at == 0 || bytes[at - 1] == b'\n')
            && tail.trim_start().starts_with('[')
            && tail.lines().next().unwrap_or("").contains("]: ")
        {
            Some(at + tail.find('\n').unwrap_or(tail.len()))
        } else if bytes[at] == b'`' && !escaped(text, at) {
            let count = tail.bytes().take_while(|c| *c == b'`').count();
            let delimiter = "`".repeat(count);
            text[at + count..]
                .find(&delimiter)
                .map(|end| at + count + end + count)
        } else if bytes[at] == b'<' {
            tail.find('>').map(|end| at + end + 1)
        } else if tail.starts_with("](") {
            let mut depth = 1;
            let mut end = None;
            for (offset, ch) in text[at + 2..].char_indices() {
                if escaped(text, at + 2 + offset) {
                    continue;
                }
                if ch == '(' {
                    depth += 1;
                }
                if ch == ')' {
                    depth -= 1;
                }
                if depth == 0 {
                    end = Some(at + 2 + offset + 1);
                    break;
                }
            }
            end
        } else if tail.starts_with("http://")
            || tail.starts_with("https://")
            || (bytes[at].is_ascii_alphabetic()
                && bytes.get(at + 1) == Some(&b':')
                && matches!(bytes.get(at + 2), Some(b'\\' | b'/')))
        {
            Some(at + tail.find(char::is_whitespace).unwrap_or(tail.len()))
        } else {
            None
        };
        if let Some(end) = protected_end {
            at = end;
            continue;
        }
        if bytes[at] != b'_' || escaped(text, at) {
            at += text[at..].chars().next().unwrap().len_utf8();
            continue;
        }
        let size = tail.bytes().take_while(|c| *c == b'_').count();
        let before = text[..at].chars().next_back();
        let after = text[at + size..].chars().next();
        if size <= 2 {
            if before.is_some_and(|c| !c.is_whitespace())
                && !word(after)
                && opened.contains_key(&size)
            {
                let from = opened.remove(&size).unwrap();
                replacements.push((from, from + size, "<u>"));
                replacements.push((at, at + size, "</u>"));
                for (offset, _) in text[from + size..at].match_indices("\n\n") {
                    replacements.push((
                        from + size + offset,
                        from + size + offset + 2,
                        "</u>\n\n<u>",
                    ));
                }
            } else if !word(before) && after.is_some_and(|c| !c.is_whitespace()) {
                opened.insert(size, at);
            }
        }
        at += size;
    }
    replacements.sort_by_key(|r| r.0);
    let mut out = text.to_string();
    for (from, to, value) in replacements.into_iter().rev() {
        out.replace_range(from..to, value);
    }
    out
}

fn prose_block_formats(text: &str) -> String {
    let pairs = [
        ("/**", "**/", "strong"),
        ("/*", "*/", "em"),
        ("/~~", "~~/", "del"),
        ("/_", "_/", "u"),
    ];
    let mut stack: Vec<(usize, usize)> = Vec::new();
    let mut ranges: Vec<(usize, usize, usize)> = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let tail = &text[at..];
        if !escaped(text, at) {
            if tail.starts_with('`') {
                let size = tail.bytes().take_while(|c| *c == b'`').count();
                if let Some(end) = text[at + size..].find(&"`".repeat(size)) {
                    at += size + end + size;
                    continue;
                }
            }
            if tail.starts_with("](") {
                if let Some(end) = tail.find(')') {
                    at += end + 1;
                    continue;
                }
            }
            if tail.starts_with("http://")
                || tail.starts_with("https://")
                || (tail.as_bytes()[0].is_ascii_alphabetic()
                    && tail.as_bytes().get(1) == Some(&b':')
                    && matches!(tail.as_bytes().get(2), Some(b'/' | b'\\')))
            {
                at += tail.find(char::is_whitespace).unwrap_or(tail.len());
                continue;
            }
            let token = pairs
                .iter()
                .enumerate()
                .find_map(|(kind, (open, close, _))| {
                    if tail.starts_with(open) {
                        Some((kind, true, open.len()))
                    } else if tail.starts_with(close) {
                        Some((kind, false, close.len()))
                    } else {
                        None
                    }
                });
            if let Some((kind, opening, size)) = token {
                if opening {
                    stack.push((kind, at));
                } else if let Some(&(opened_kind, from)) = stack.last() {
                    if opened_kind == kind {
                        stack.pop();
                        if !text[from + pairs[kind].0.len()..at].trim().is_empty() {
                            ranges.push((from, at, kind));
                        }
                    } else {
                        stack.clear();
                    }
                }
                at += size;
                continue;
            }
        }
        at += tail.chars().next().unwrap().len_utf8();
    }
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();
    ranges.sort_by_key(|&(from, _, _)| from);
    for &(from, to, kind) in &ranges {
        let (open, close, tag) = pairs[kind];
        replacements.push((from, from + open.len(), format!("<{tag}>")));
        replacements.push((to, to + close.len(), format!("</{tag}>")));
    }
    for (at, _) in text.match_indices("\n\n") {
        let active: Vec<_> = ranges
            .iter()
            .filter(|&&(from, to, kind)| from + pairs[kind].0.len() <= at && at + 2 <= to)
            .collect();
        if !active.is_empty() {
            let closing: String = active
                .iter()
                .rev()
                .map(|&&(_, _, kind)| format!("</{}>", pairs[kind].2))
                .collect();
            let opening: String = active
                .iter()
                .map(|&&(_, _, kind)| format!("<{}>", pairs[kind].2))
                .collect();
            replacements.push((at, at + 2, format!("{closing}\n\n{opening}")));
        }
    }
    replacements.sort_by_key(|r| r.0);
    let mut result = text.to_string();
    for (from, to, replacement) in replacements.into_iter().rev() {
        result.replace_range(from..to, &replacement);
    }
    result
}

fn paragraph_prefix_len(line: &str) -> usize {
    let Some(tail) = line.strip_prefix('U') else {
        return 0;
    };
    if tail.starts_with(": ") {
        return 3;
    }
    let spaced = tail.starts_with(' ');
    let format = tail.strip_prefix(' ').unwrap_or(tail);
    let block = format.strip_prefix('/');
    let mark = block.unwrap_or(format);
    if mark.starts_with(['*', '~']) || ((spaced || block.is_some()) && mark.starts_with('_')) {
        return 1 + usize::from(spaced);
    }
    0
}

// Only a triple-backtick comment may run to the end without a closing marker.
fn opens_code_span(source: &str, from: usize, size: usize) -> bool {
    if size == 3 {
        return true;
    }
    let rest = &source[from + size..];
    rest.match_indices(&source[from..from + size])
        .any(|(end, _)| {
            !rest[..end].ends_with('`')
                && !rest[end + size..].starts_with('`')
                && !escaped(source, from + size + end)
        })
}

fn export_local_syntax(source: &str) -> String {
    let mut lines: Vec<String> = source.split('\n').map(str::to_owned).collect();
    let mut starts = Vec::new();
    let mut code = 0;
    let mut next_line_from = 0;
    for i in 0..lines.len() {
        let line = lines[i].clone();
        let line_from = next_line_from;
        next_line_from += line.len() + 1;
        let clean = line.trim();
        if code == 0
            && (clean == ":::fold"
                || clean.starts_with(":::fold ")
                || clean.starts_with(":::fold\t"))
        {
            starts.push(i);
        } else if code == 0 && clean == ":::" {
            if let Some(start) = starts.pop() {
                let title = lines[start].trim().trim_start_matches(":::fold").trim();
                let title = if title.is_empty() {
                    crate::language::pick("折叠块", "Details").into()
                } else {
                    title
                        .replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;")
                };
                lines[start] = format!("<details>\n<summary>{title}</summary>");
                lines[i] = "</details>".to_string();
            }
        } else {
            let mut result = String::new();
            // A paragraph opt-in affects the editor presentation only. Preserve
            // any additional spaces and the ordinary Markdown inside the paragraph.
            let mut at = if code == 0 {
                paragraph_prefix_len(&line)
            } else {
                0
            };
            while at < line.len() {
                let tail = &line[at..];
                if tail.starts_with('`') && !escaped(&line, at) {
                    let n = tail.bytes().take_while(|c| *c == 96).count();
                    if code == 0 && opens_code_span(source, line_from + at, n) {
                        code = n;
                    } else if code == n {
                        code = 0;
                    }
                    result.push_str(&tail[..n]);
                    at += n;
                    continue;
                }
                if code == 0 && tail.starts_with("~{") && !escaped(&line, at) {
                    if let Some(end) = tail.find('}') {
                        let inside = &tail[2..end];
                        if !inside.contains('{')
                            && ["***", "**", "*", "__", "_", "~~"].iter().any(|m| {
                                inside.len() > 2 * m.len()
                                    && inside.starts_with(m)
                                    && inside.ends_with(m)
                            })
                        {
                            result.push_str(inside);
                            at += end + 1;
                            continue;
                        }
                    }
                }
                let c = tail.chars().next().unwrap();
                result.push(c);
                at += c.len_utf8();
            }
            lines[i] = result;
        }
    }
    lines.join("\n")
}

pub fn convert(source: &str) -> (String, Vec<String>) {
    let prepared = export_local_syntax(source);
    let text = prepared.as_str();
    let mut notes = Vec::new();
    let mut comments = String::new();
    let mut position = 0;
    while let Some(from) = marker(text, position) {
        comments.push_str(&text[position..from]);
        let close = marker(text, from + 3);
        let end = close.unwrap_or(text.len());
        let after = close.map_or(end, |at| at + 3);
        let line_from = text[..from].rfind('\n').map_or(0, |at| at + 1);
        let line_to = text[after..].find('\n').map_or(text.len(), |at| after + at);
        let block = text[line_from..from].trim().is_empty()
            && text[after..line_to].trim().is_empty()
            && text[from + 3..end].contains('\n');
        if close.is_none() {
            notes.push("未闭合绿色注释按可见正文导出，请复核范围".to_string());
        }
        let content = &text[from + 3..end];
        if block {
            if !comments.is_empty() && !comments.ends_with("\n\n") {
                comments.push('\n');
            }
            let inner = content
                .strip_prefix('\n')
                .unwrap_or(content)
                .strip_suffix('\n')
                .unwrap_or(content.strip_prefix('\n').unwrap_or(content));
            for (index, line) in inner.split('\n').enumerate() {
                if index > 0 {
                    comments.push('\n');
                }
                comments.push_str("> ");
                if matches!(line.trim(), "---" | "===") {
                    comments.push('\\');
                }
                comments.push_str(line);
            }
            comments.push('\n');
        } else {
            comments.push_str(content);
        }
        position = after;
    }
    comments.push_str(&text[position..]);
    let mut out = String::new();
    let mut previous_blank = true;
    let formatted = prose_underscores(&prose_block_formats(&comments));
    let mut code_end = 0;
    let mut line_start = 0;
    for line in formatted.split_inclusive('\n') {
        let inside_code = line_start < code_end;
        if !inside_code && line.trim() == "---" && !previous_blank {
            out.push('\n');
        }
        if !inside_code && line.trim() == "===" && !previous_blank {
            out.push('\\');
        }
        out.push_str(line);
        for (offset, _) in line.match_indices('`') {
            let at = line_start + offset;
            if at < code_end || escaped(&formatted, at) {
                continue;
            }
            let count = formatted[at..].bytes().take_while(|b| *b == b'`').count();
            if let Some(end) = formatted[at + count..].find(&"`".repeat(count)) {
                code_end = at + count + end + count;
            }
        }
        previous_blank = line.trim().is_empty();
        line_start += line.len();
    }
    if text.contains("<details>") {
        notes.push(
            "折叠块保留 details/summary；显示与内部格式取决于目标阅读器的 HTML 支持".to_string(),
        );
    }
    (out, notes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_blocks_export_nested_formats_and_preserve_literals() {
        let text = "/*段一\n\n/**粗体**/ 与 /_下划线_/ 和 /~~删除~~/*/\n`/*字面*/` [链接](https://x/*path*/) C:/*path*/ \\/*转义*/";
        let (out, _) = convert(text);
        assert!(out.starts_with(
            "<em>段一</em>\n\n<em><strong>粗体</strong> 与 <u>下划线</u> 和 <del>删除</del></em>"
        ));
        assert!(out.ends_with("`/*字面*/` [链接](https://x/*path*/) C:/*path*/ \\/*转义*/"));
        assert_eq!(
            prose_block_formats("/*未闭合 /~~交叉*/ 末尾~~/"),
            "/*未闭合 /~~交叉*/ 末尾~~/"
        );
    }
    #[test]
    fn converts_visible_semantics_without_touching_destinations() {
        let source = "_单线_ __双线__ **粗体** *斜体* file_name_a C:\\file_a_b\\x\n[链接](https://x/_a_/b) `__code__` \\_转义_\n正文\n---\n```行内 **可见**```\n\n```\n段一\n\n段二\n```\n<details>\n<summary>标题</summary>\n内容\n</details>";
        let (out, notes) = convert(source);
        assert!(
            out.starts_with("<u>单线</u> <u>双线</u> **粗体** *斜体* file_name_a C:\\file_a_b\\x")
        );
        assert!(out.contains("[链接](https://x/_a_/b) `__code__` \\_转义_"));
        assert!(out.contains("正文\n\n---\n行内 **可见**"));
        assert!(out.contains("> 段一\n> \n> 段二"));
        assert!(out.contains("<details>"));
        assert_eq!(notes.len(), 1);
    }

    #[test]
    fn paragraph_prefix_only_changes_the_export_copy_of_prose() {
        let source = "U **题** *123* ~~删~~ _线_\n次行 *乙*\n\nUSB 与 U 原样\n\\U 转义\n`多行\nU 源码`\n```\nU 注释\n```";
        let (out, _) = convert(source);
        assert!(
            out.starts_with("**题** *123* ~~删~~ <u>线</u>\n次行 *乙*\n\nUSB 与 U 原样\n\\U 转义")
        );
        assert!(out.contains("`多行\nU 源码`"));
        assert!(out.contains("> U 注释"));
        for (source, exported) in [
            ("未配对的 `\n\nU**重点**", "未配对的 `\n\n**重点**"),
            ("U**重点** 和 ~~旧稿~~", "**重点** 和 ~~旧稿~~"),
            ("U: 今天有 **重点**", "今天有 **重点**"),
            ("U 盘里的 **资料**", "U 盘里的 **资料**"),
            ("U_disk", "U_disk"),
            ("U:\\files", "U:\\files"),
        ] {
            assert_eq!(convert(source).0, exported);
        }
    }

    #[test]
    fn italic_green_comments_export_in_either_nesting_order() {
        for source in ["*```中文与かな```*", "```*中文与かな*```", "U*```中文与かな```*"] {
            let (markdown, notes) = convert(source);
            assert_eq!(markdown, "*中文与かな*");
            assert!(notes.is_empty());
        }
    }

    #[test]
    fn exports_balanced_local_markers_and_leaves_literals_intact() {
        let text = ":::fold <外层>\n:::fold\n~{**强调**}\n:::\n:::\n:::fold 未闭合\n`~{**源码**}` 与 \\~{~~字面~~}";
        let out = export_local_syntax(text);
        assert_eq!(out,"<details>\n<summary>&lt;外层&gt;</summary>\n<details>\n<summary>折叠块</summary>\n**强调**\n</details>\n</details>\n:::fold 未闭合\n`~{**源码**}` 与 \\~{~~字面~~}");
    }

    #[test]
    fn preserves_code_and_paragraphs_in_multiline_formatting() {
        let (out, _) = convert("_段一\n\n段二_\n`code\n---\n__literal__`\n正文\n===");
        assert!(out.starts_with("<u>段一</u>\n\n<u>段二</u>"));
        assert!(out.contains("`code\n---\n__literal__`"));
        assert!(out.ends_with("正文\n\\==="));
    }
}
