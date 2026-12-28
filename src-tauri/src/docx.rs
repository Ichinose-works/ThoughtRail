use roxmltree::{Document, Node};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use zip::result::ZipError;
use zip::ZipArchive;

const WORD_NAMESPACE: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const WORD_STRICT_NAMESPACE: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const MAX_DOCX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DOCUMENT_XML_BYTES: u64 = 32 * 1024 * 1024;
const MAX_STYLES_XML_BYTES: u64 = 4 * 1024 * 1024;
const MAX_CONTENT_TYPES_XML_BYTES: u64 = 1024 * 1024;

#[derive(Debug)]
pub(crate) struct ParsedDocx {
    pub body: String,
    pub paragraph_count: usize,
    pub heading_count: usize,
    pub ignored_image_count: usize,
}

#[derive(Debug, Default)]
struct ParagraphStyle {
    name: Option<String>,
    based_on: Option<String>,
    outline_level: Option<u8>,
}

type ParagraphStyles = HashMap<String, ParagraphStyle>;

fn word_attribute<'a>(node: Node<'a, 'a>, name: &str) -> Option<&'a str> {
    node.attribute((WORD_NAMESPACE, name))
        .or_else(|| node.attribute((WORD_STRICT_NAMESPACE, name)))
        .or_else(|| node.attribute(name))
}

fn is_word_element(node: Node<'_, '_>, name: &str) -> bool {
    node.is_element()
        && node.tag_name().name() == name
        && matches!(
            node.tag_name().namespace(),
            Some(WORD_NAMESPACE | WORD_STRICT_NAMESPACE)
        )
}

fn child_element<'a>(node: Node<'a, 'a>, name: &str) -> Option<Node<'a, 'a>> {
    node.children().find(|child| is_word_element(*child, name))
}

fn parse_outline_level(value: &str) -> Option<u8> {
    value
        .parse::<u8>()
        .ok()
        .filter(|level| *level <= 8)
        .map(|level| level + 1)
}

fn heading_level_from_label(label: &str) -> Option<u8> {
    let compact: String = label
        .to_lowercase()
        .chars()
        .filter(|character| !character.is_whitespace() && !matches!(character, '_' | '-'))
        .collect();
    ["heading", "标题", "見出し"]
        .iter()
        .find_map(|prefix| compact.strip_prefix(prefix))
        .and_then(|suffix| suffix.chars().find_map(|character| character.to_digit(10)))
        .and_then(|level| u8::try_from(level).ok())
        .filter(|level| (1..=9).contains(level))
}

fn parse_styles(xml: Option<&str>) -> Result<ParagraphStyles, String> {
    let Some(xml) = xml else {
        return Ok(HashMap::new());
    };
    let document = Document::parse(xml).map_err(|error| format!("样式表 XML 损坏：{error}"))?;
    let mut styles = HashMap::new();
    for node in document
        .descendants()
        .filter(|node| is_word_element(*node, "style"))
    {
        if word_attribute(node, "type").is_some_and(|value| value != "paragraph") {
            continue;
        }
        let Some(style_id) = word_attribute(node, "styleId") else {
            continue;
        };
        let name = child_element(node, "name")
            .and_then(|child| word_attribute(child, "val"))
            .map(str::to_owned);
        let based_on = child_element(node, "basedOn")
            .and_then(|child| word_attribute(child, "val"))
            .map(str::to_owned);
        let outline_level = child_element(node, "pPr")
            .and_then(|properties| child_element(properties, "outlineLvl"))
            .and_then(|child| word_attribute(child, "val"))
            .and_then(parse_outline_level);
        styles.insert(
            style_id.to_string(),
            ParagraphStyle {
                name,
                based_on,
                outline_level,
            },
        );
    }
    Ok(styles)
}

fn resolve_style_heading_level(
    style_id: &str,
    styles: &ParagraphStyles,
    visited: &mut HashSet<String>,
) -> Option<u8> {
    if !visited.insert(style_id.to_string()) {
        return None;
    }
    let style = styles.get(style_id);
    style
        .and_then(|style| style.outline_level)
        .or_else(|| heading_level_from_label(style_id))
        .or_else(|| {
            style
                .and_then(|style| style.name.as_deref())
                .and_then(heading_level_from_label)
        })
        .or_else(|| {
            style
                .and_then(|style| style.based_on.as_deref())
                .and_then(|based_on| resolve_style_heading_level(based_on, styles, visited))
        })
}

fn paragraph_heading_level(paragraph: Node<'_, '_>, styles: &ParagraphStyles) -> Option<u8> {
    let properties = child_element(paragraph, "pPr")?;
    if let Some(level) = child_element(properties, "outlineLvl")
        .and_then(|node| word_attribute(node, "val"))
        .and_then(parse_outline_level)
    {
        return Some(level);
    }
    let style_id =
        child_element(properties, "pStyle").and_then(|node| word_attribute(node, "val"))?;
    resolve_style_heading_level(style_id, styles, &mut HashSet::new())
}

fn is_ignored_revision_text(node: Node<'_, '_>, paragraph: Node<'_, '_>) -> bool {
    let mut current = node.parent();
    while let Some(ancestor) = current {
        if ancestor.id() == paragraph.id() {
            return false;
        }
        if is_word_element(ancestor, "del") || is_word_element(ancestor, "moveFrom") {
            return true;
        }
        current = ancestor.parent();
    }
    false
}

fn paragraph_is_in_ignored_revision(paragraph: Node<'_, '_>) -> bool {
    let mut current = paragraph.parent();
    while let Some(ancestor) = current {
        if is_word_element(ancestor, "del") || is_word_element(ancestor, "moveFrom") {
            return true;
        }
        current = ancestor.parent();
    }
    false
}

fn belongs_to_paragraph_run(node: Node<'_, '_>, paragraph: Node<'_, '_>) -> bool {
    let mut current = node.parent();
    let mut has_run = false;
    while let Some(ancestor) = current {
        if is_word_element(ancestor, "r") {
            has_run = true;
        }
        if is_word_element(ancestor, "p") {
            return ancestor.id() == paragraph.id() && has_run;
        }
        current = ancestor.parent();
    }
    false
}

fn paragraph_text(paragraph: Node<'_, '_>) -> String {
    let mut text = String::new();
    for node in paragraph.descendants().filter(|node| node.is_element()) {
        if !belongs_to_paragraph_run(node, paragraph)
            || is_ignored_revision_text(node, paragraph)
            || !matches!(
                node.tag_name().namespace(),
                Some(WORD_NAMESPACE | WORD_STRICT_NAMESPACE)
            )
        {
            continue;
        }
        match node.tag_name().name() {
            "t" => {
                for child in node.children().filter(|child| child.is_text()) {
                    if let Some(value) = child.text() {
                        text.push_str(value);
                    }
                }
            }
            "tab" => text.push('\t'),
            "br" | "cr" => text.push('\n'),
            "noBreakHyphen" => text.push('\u{2011}'),
            "softHyphen" => text.push('\u{00ad}'),
            "sym" => {
                if let Some(character) = word_attribute(node, "char")
                    .and_then(|value| u32::from_str_radix(value, 16).ok())
                    .and_then(char::from_u32)
                {
                    text.push(character);
                }
            }
            _ => {}
        }
    }
    text
}

fn read_zip_entry(
    archive: &mut ZipArchive<File>,
    name: &str,
    limit: u64,
    required: bool,
) -> Result<Option<String>, String> {
    let mut entry = match archive.by_name(name) {
        Ok(entry) => entry,
        Err(ZipError::FileNotFound) if !required => return Ok(None),
        Err(ZipError::FileNotFound) => return Err(format!("DOCX 缺少必要文件 {name}")),
        Err(error) => return Err(format!("无法读取 DOCX 中的 {name}：{error}")),
    };
    if entry.size() > limit {
        return Err(format!(
            "DOCX 中的 {name} 解压后超过 {} MB 安全限制",
            limit / 1024 / 1024
        ));
    }
    let mut bytes = Vec::with_capacity(usize::try_from(entry.size()).unwrap_or_default());
    entry
        .by_ref()
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("无法解压 DOCX 中的 {name}：{error}"))?;
    if bytes.len() as u64 > limit {
        return Err(format!("DOCX 中的 {name} 解压内容超过安全限制"));
    }
    decode_xml(bytes)
        .map(Some)
        .map_err(|error| format!("DOCX 中的 {name} 编码无效：{error}"))
}

fn decode_xml(bytes: Vec<u8>) -> Result<String, String> {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8(bytes[3..].to_vec()).map_err(|error| error.to_string());
    }
    let is_utf16_le = bytes.starts_with(&[0xFF, 0xFE])
        || (bytes.len() >= 4
            && bytes[0] == b'<'
            && bytes[1] == 0
            && bytes[2] == b'?'
            && bytes[3] == 0);
    let is_utf16_be = bytes.starts_with(&[0xFE, 0xFF])
        || (bytes.len() >= 4
            && bytes[0] == 0
            && bytes[1] == b'<'
            && bytes[2] == 0
            && bytes[3] == b'?');
    if is_utf16_le || is_utf16_be {
        let offset =
            usize::from(bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF])) * 2;
        let payload = &bytes[offset..];
        if !payload.len().is_multiple_of(2) {
            return Err("UTF-16 XML 字节数不是偶数".to_string());
        }
        let (pairs, remainder) = payload.as_chunks::<2>();
        debug_assert!(remainder.is_empty());
        let units: Vec<u16> = pairs
            .iter()
            .map(|pair| {
                if is_utf16_le {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                }
            })
            .collect();
        return String::from_utf16(&units).map_err(|error| error.to_string());
    }
    String::from_utf8(bytes).map_err(|error| error.to_string())
}

fn convert_document_xml(xml: &str, styles: &ParagraphStyles) -> Result<ParsedDocx, String> {
    let document = Document::parse(xml).map_err(|error| format!("正文 XML 损坏：{error}"))?;
    let mut blocks = Vec::new();
    let mut paragraph_count = 0;
    let mut heading_count = 0;
    for paragraph in document
        .descendants()
        .filter(|node| is_word_element(*node, "p") && !paragraph_is_in_ignored_revision(*node))
    {
        paragraph_count += 1;
        let text = paragraph_text(paragraph);
        if let Some(level) =
            paragraph_heading_level(paragraph, styles).filter(|_| !text.trim().is_empty())
        {
            heading_count += 1;
            let marker_count = 7usize.saturating_sub(usize::from(level.min(6)));
            blocks.push(format!("{}{}", "#".repeat(marker_count), text.trim()));
        } else {
            blocks.push(text.trim_end_matches(['\r', '\n']).to_string());
        }
    }
    Ok(ParsedDocx {
        body: blocks.join("\n\n").trim_end_matches('\n').to_string(),
        paragraph_count,
        heading_count,
        ignored_image_count: 0,
    })
}

pub(crate) fn parse_docx(path: &Path) -> Result<ParsedDocx, String> {
    if !path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("docx"))
    {
        return Err("只支持 .docx 文件".to_string());
    }
    let metadata = fs::metadata(path).map_err(|error| format!("无法读取文件属性：{error}"))?;
    if metadata.len() > MAX_DOCX_FILE_BYTES {
        return Err(format!(
            "DOCX 超过 {} MB 文件大小限制",
            MAX_DOCX_FILE_BYTES / 1024 / 1024
        ));
    }
    let file = File::open(path).map_err(|error| format!("无法打开 DOCX：{error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|error| format!("不是有效的 DOCX：{error}"))?;
    let ignored_image_count = archive
        .file_names()
        .filter(|name| name.starts_with("word/media/") && !name.ends_with('/'))
        .count();
    let content_types = read_zip_entry(
        &mut archive,
        "[Content_Types].xml",
        MAX_CONTENT_TYPES_XML_BYTES,
        true,
    )?
    .expect("required entry should be present");
    if !content_types.contains("wordprocessingml.document") {
        return Err("压缩包不是受支持的 Word DOCX 文档".to_string());
    }
    let styles_xml = read_zip_entry(&mut archive, "word/styles.xml", MAX_STYLES_XML_BYTES, false)?;
    let document_xml = read_zip_entry(
        &mut archive,
        "word/document.xml",
        MAX_DOCUMENT_XML_BYTES,
        true,
    )?
    .expect("required entry should be present");
    let styles = parse_styles(styles_xml.as_deref())?;
    let mut parsed = convert_document_xml(&document_xml, &styles)?;
    parsed.ignored_image_count = ignored_image_count;
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;

    fn create_docx(
        document_xml: &str,
        styles_xml: Option<&str>,
        image_count: usize,
    ) -> NamedTempFile {
        let mut file = tempfile::Builder::new()
            .suffix(".docx")
            .tempfile()
            .expect("temporary DOCX should be created");
        {
            let mut writer = ZipWriter::new(file.as_file_mut());
            let options = SimpleFileOptions::default();
            writer.start_file("[Content_Types].xml", options).unwrap();
            writer.write_all(CONTENT_TYPES.as_bytes()).unwrap();
            writer.start_file("word/document.xml", options).unwrap();
            writer.write_all(document_xml.as_bytes()).unwrap();
            if let Some(styles_xml) = styles_xml {
                writer.start_file("word/styles.xml", options).unwrap();
                writer.write_all(styles_xml.as_bytes()).unwrap();
            }
            for index in 0..image_count {
                writer
                    .start_file(format!("word/media/image{index}.png"), options)
                    .unwrap();
                writer.write_all(b"fake-image").unwrap();
            }
            writer.finish().unwrap();
        }
        file
    }

    #[test]
    fn converts_multilingual_text_headings_and_revision_content() {
        let styles = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="自定义标题"><w:name w:val="自定义"/><w:basedOn w:val="Heading2"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="标题 2"/></w:style>
</w:styles>"#;
        let document = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一级标题</w:t></w:r></w:p>
  <w:p><w:pPr><w:pStyle w:val="自定义标题"/></w:pPr><w:r><w:t>第二階層</w:t></w:r></w:p>
  <w:p><w:r><w:t>中文 &amp; 日本語</w:t><w:tab/><w:t>tab</w:t><w:br/><w:t>下一行</w:t></w:r></w:p>
  <w:p><w:del><w:r><w:t>已删除</w:t></w:r></w:del><w:ins><w:r><w:t>新内容</w:t></w:r></w:ins></w:p>
  <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>段落格式不应变成文本</w:t></w:r></w:p>
</w:body></w:document>"#;
        let file = create_docx(document, Some(styles), 2);
        let parsed = parse_docx(file.path()).expect("DOCX should parse");
        assert_eq!(
            parsed.body,
            "######一级标题\n\n#####第二階層\n\n中文 & 日本語\ttab\n下一行\n\n新内容\n\n段落格式不应变成文本"
        );
        assert_eq!(parsed.paragraph_count, 5);
        assert_eq!(parsed.heading_count, 2);
        assert_eq!(parsed.ignored_image_count, 2);
    }

    #[test]
    fn handles_a_sixty_thousand_character_document() {
        let text = "想".repeat(60_000);
        let document = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>"#
        );
        let file = create_docx(&document, None, 0);
        let original = fs::read(file.path()).unwrap();
        let parsed = parse_docx(file.path()).expect("long DOCX should parse");
        assert_eq!(parsed.body.chars().count(), 60_000);
        assert_eq!(parsed.paragraph_count, 1);
        assert_eq!(fs::read(file.path()).unwrap(), original);
    }

    #[test]
    fn supports_utf16_and_strict_wordprocessingml() {
        let xml = r#"<?xml version="1.0" encoding="UTF-16"?><w:document xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main"><w:body><w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>厳密形式</w:t></w:r></w:p></w:body></w:document>"#;
        let mut encoded = vec![0xFF, 0xFE];
        encoded.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
        let decoded = decode_xml(encoded).expect("UTF-16 XML should decode");
        let parsed = convert_document_xml(&decoded, &HashMap::new())
            .expect("Strict WordprocessingML should parse");
        assert_eq!(parsed.body, "######厳密形式");
        assert_eq!(parsed.heading_count, 1);
    }

    #[test]
    fn rejects_a_fake_docx() {
        let mut file = tempfile::Builder::new().suffix(".docx").tempfile().unwrap();
        file.write_all(b"not a zip").unwrap();
        assert!(parse_docx(file.path()).unwrap_err().contains("有效的 DOCX"));
    }
}
