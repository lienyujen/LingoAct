"""Extract the official 2025 HSK syllabus; fail on missing vocabulary rows.

Run with the PDF linked from chinesetest.cn and an output directory. Only
upright text is used for grammar cells, excluding the diagonal watermark.
After importing, run node scripts/build-hsk-word-levels.mjs to refresh the
word levels used by the reader.
"""
import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

import pdfplumber
from pypdf import PdfReader

parser = argparse.ArgumentParser()
parser.add_argument("pdf", type=Path)
parser.add_argument("--output", type=Path, default=Path("supabase/functions/_shared/hsk-syllabus.generated.ts"))
args = parser.parse_args()
reader = PdfReader(args.pdf)
words = []
for page in reader.pages[79:354]:
    text = page.extract_text() or ""
    for line in text.splitlines():
        match = re.match(r"^(\d+)\s+([1-6]|7-9)((?:[（(][^）)]*[）)])*)\s+(\S+)\s+(.+)$", line.strip())
        if not match:
            continue
        identifier, band, secondary, lemma, pronunciation = match.groups()
        # Sense numbers distinguish homographs in the PDF, not written words.
        word = re.sub(r"\d+$", "", lemma)
        part = re.search(r"[\u3400-\u9fff]", pronunciation)
        pinyin = pronunciation[:part.start()].strip() if part else pronunciation.strip()
        pos = pronunciation[part.start():].strip() if part else ""
        words.append({"id": int(identifier), "word": word, "level": int(band[0]), "pinyin": pinyin,
                      "pos": pos, "additionalLevels": [int(n) for n in re.findall(r"[1-9]", secondary or "")]})

ids = [entry["id"] for entry in words]
if ids != list(range(1, 11001)):
    missing = sorted(set(range(1, 11001)) - set(ids))
    raise ValueError(f"Vocabulary extraction requires review: {len(words)} rows, missing IDs {missing[:50]}")

characters = {}
current_level = None
for page in reader.pages[355:376]:
    text = page.extract_text() or ""
    heading = re.search(r"HSK（([一二三四五六七—九]+)级）认读字", text)
    if heading:
        current_level = "一二三四五六七".index(heading[1][0]) + 1
    if current_level is None:
        continue
    for character in re.findall(r"^\d+\.\s*([\u3400-\u9fff])\s*$", text, re.MULTILINE):
        characters[character] = min(characters.get(character, current_level), current_level)

def syllabus_pages(start, end):
    for index in range(start, end):
        lines = (reader.pages[index].extract_text() or "").splitlines()
        yield index + 1, [line.strip() for line in lines if line.strip() and line.strip() != "汉考国际" and not line.strip().isdigit()]


def level_heading(line, suffix=""):
    match = re.fullmatch(r"HSK（([一二三四五六七—九]+)级）" + suffix, line)
    return "一二三四五六七".index(match[1][0]) + 1 if match else None


tasks = {}
task_level = None
for _, lines in syllabus_pages(4, 57):
    for line in lines:
        heading = level_heading(line, "任务")
        if heading:
            task_level = heading
            tasks.setdefault(heading, [])
        elif task_level and line != "话题大纲" and not line.startswith("- -"):
            if re.match(r"^[一二三四五六七八九十]+、", line):
                tasks[task_level].append({"title": line.split("、", 1)[1], "description": ""})
            elif tasks[task_level]:
                task = tasks[task_level][-1]
                task["description"] += ("\n" + line.lstrip("\uf0d8").strip()) if line.startswith("\uf0d8") else line

topics = {}
topic_level = None
topic_categories = ["", ""]
with pdfplumber.open(args.pdf) as doc:
    for page, lines in syllabus_pages(58, 78):
        heading = next((value for line in lines if (value := level_heading(line, "话题"))), None)
        if heading:
            topic_level = heading
            topics[heading] = []
            topic_categories = ["", ""]
        clean_page = doc.pages[page - 1].filter(lambda obj: obj.get("object_type") != "char" or abs(obj.get("matrix", (0, 0))[1]) < 0.001)
        for table in clean_page.extract_tables():
            for row in table:
                if len(row) != 3 or row[0] == "一级话题":
                    continue
                values = [re.sub(r"\s+", "", value or "") for value in row]
                if re.fullmatch(r"\d+个", values[2]):
                    continue
                for index in range(2):
                    if values[index]:
                        topic_categories[index] = values[index]
                if values[2]:
                    topics[topic_level].append({"category": topic_categories[0], "subcategory": topic_categories[1], "topic": values[2]})

# The PDF has merged category cells spanning page breaks. Correct the
# boundaries using the labels verified in the official text layer.
for band in (3, 4):
    for row in topics[band]:
        if not row["category"]:
            row["category"] = "日常生活"
topics[5] = [row for row in topics[5] if row["topic"] != "三级话题"]
for row in topics[5]:
    if row["subcategory"] in {"学习情况", "校园生活", "教育问题"}:
        row["category"] = "教育情况"
    elif row["subcategory"] in {"概况", "经济现象", "社会现象", "文艺", "体育", "中外交流"}:
        row["category"] = "当代社会"
for row in topics[6]:
    if row["subcategory"] in {"经济现象", "社会现象", "文艺", "体育", "中外交流"}:
        row["category"] = "当代社会"
for row in topics[7]:
    if row["topic"] in {"教育政策", "高等教育体制", "教育高质量发展"}:
        row["subcategory"] = "教育发展"
    if row["subcategory"] in {"人口与发展", "教育发展"}:
        row["category"] = "国家与社会"
    elif row["subcategory"] == "文学艺术":
        row["category"] = "文化与传统"
    elif row["subcategory"] in {"宇宙环境", "地质环境", "大气环境", "水环境", "土地环境", "生物环境"}:
        row["category"] = "自然与环境"

if [len(topics.get(band, [])) for band in range(1, 8)] != [30, 34, 54, 77, 72, 68, 92]:
    raise ValueError("Topic counts do not match the official syllabus totals")

writing_characters = {}
writing_band = None
for _, lines in syllabus_pages(376, 384):
    for line in lines:
        if "书写字" in line and line.startswith("HSK"):
            writing_band = "1-2" if "一级" in line else "7-9" if "七" in line else str(level_heading(line, "书写字"))
            writing_characters[writing_band] = []
        elif writing_band:
            match = re.fullmatch(r"\d+\.\s*([\u3400-\u9fff])", line)
            if match:
                writing_characters[writing_band].append(match[1])

if set(tasks) != set(range(1, 8)) or set(topics) != set(range(1, 8)) or not all(topics.values()) or not all(tasks.values()) or set(writing_characters) != {"1-2", "3", "4", "5", "6", "7-9"}:
    raise ValueError("A task, topic, or writing character band is missing")

grammar = []
level = 0
categories = ["", "", ""]
with pdfplumber.open(args.pdf) as doc:
    for number in range(385, 406):
        page = doc.pages[number]
        clean_page = page.filter(lambda obj: obj.get("object_type") != "char" or abs(obj.get("matrix", (0, 0))[1]) < 0.001)
        heading = re.search(r"HSK（([一二三四五六七—九]+)级）语法", clean_page.extract_text() or "")
        if heading:
            level = "一二三四五六七".index(heading[1][0]) + 1
            categories = ["", "", ""]
        if not level:
            raise ValueError(f"No grammar level on PDF page {number + 1}")
        tables = clean_page.extract_tables()
        if not tables:
            raise ValueError(f"No grammar table on PDF page {number + 1}")
        for table in tables:
            for row in table:
                if len(row) != 4 or row[0] == "类别":
                    continue
                for index in range(3):
                    if row[index] is not None:
                        categories[index] = re.sub(r"\s+", "", row[index])
                        for child in range(index + 1, 3):
                            categories[child] = ""
                content = re.sub(r"\s+", "", row[3] or "")
                if not content:
                    continue
                label = "／".join(value for value in categories[1:] if value) or categories[0]
                point = f"{label}：{content}"
                if any(entry["level"] == level and entry["point"] == point for entry in grammar):
                    continue
                grammar.append({"level": level, "point": point, "category": categories.copy(), "pattern": content, "page": number + 1})

if any(not any(entry["level"] == n for entry in grammar) for n in range(1, 8)):
    raise ValueError("A grammar level is missing")
result = {"source": {"publisher": "中外语言交流合作中心", "title": "HSK 考试大纲", "published": "2025-11",
                     "url": "https://hsk.cn-bj.ufileos.com/3.0/%E6%96%B0%E7%89%88HSK%E8%80%83%E8%AF%95%E5%A4%A7%E7%BA%B21219.pdf",
                     "sha256": hashlib.sha256(args.pdf.read_bytes()).hexdigest(), "pages": len(reader.pages),
                     "advancedBand": "7-9"}, "vocabulary": words, "characters": characters, "grammar": grammar, "writingCharacters": writing_characters, "tasks": tasks, "topics": topics}
args.output.parent.mkdir(parents=True, exist_ok=True)
payload = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
args.output.write_text("// Generated from the official HSK syllabus by scripts/import-hsk-syllabus.py.\nexport const HSK_SYLLABUS = " + payload + "\n", encoding="utf-8")
print(json.dumps({"words": len(words), "wordLevels": dict(Counter(entry["level"] for entry in words)),
                  "characters": len(characters), "grammar": len(grammar), "grammarLevels": dict(Counter(entry["level"] for entry in grammar))}))
