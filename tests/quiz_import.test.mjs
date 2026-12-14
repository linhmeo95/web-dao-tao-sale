#!/usr/bin/env node

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, "..");

const sandbox = { window: {} };
sandbox.self = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(rootDir, "quiz-parser.js"), "utf8"), sandbox, {
  filename: "quiz-parser.js"
});
const parser = sandbox.NovaQuizParser;
assert.ok(parser && typeof parser.parseImportedQuizTextOrTables === "function", "NovaQuizParser failed to load");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("Prose numbers like '3 b' must not corrupt BẢNG ĐÁP ÁN key map", () => {
  const raw = `
Câu 1: Đọc câu 1 cho đúng.
A. Sai 1
B. Đúng 1
C. Sai 1c
D. Sai 1d

Câu 2: Chọn 2 a nếu sai.
A. Sai 2a
B. Sai 2b
C. Đúng 2
D. Sai 2d

Câu 3: Quy trình gồm 3 b quy định bước nào?
A. Đúng A (Xoay gáy)
B. Sai B
C. Sai C
D. Sai D

BẢNG ĐÁP ÁN
1. B  2. C  3. A
`;
  const res = parser.parseImportedQuizTextOrTables(raw, []);
  assert.strictEqual(res.length, 3);
  assert.strictEqual(res[0].correctIndex, 1);
  assert.strictEqual(res[1].correctIndex, 2);
  assert.strictEqual(res[2].correctIndex, 0);
  res.forEach(q => {
    assert.strictEqual(q.answerUnverified, false);
    assert.strictEqual(q.answerSource, "key_section");
  });
});

test("Missing answer must stay unresolved (-1) and never silently default to A", () => {
  const raw = `
Câu 1: Câu này tác giả quên đánh dấu đáp án?
A. Lựa chọn thứ nhất
B. Lựa chọn thứ hai
C. Lựa chọn thứ ba
D. Lựa chọn thứ tư
`;
  const res = parser.parseImportedQuizTextOrTables(raw, []);
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].correctIndex, -1);
  assert.strictEqual(res[0].answerUnverified, true);
  assert.strictEqual(res[0].answerSource, "unresolved");
  assert.strictEqual(parser.hasValidCorrectIndex(res[0]), false);
});

test("Word bolding all 4 options must reset to unresolved and strip marker tokens", () => {
  const tok = parser.STYLE_EMPH_TOKEN;
  const raw = `
Câu 1: Cả 4 phương án đều bị bôi đậm trong Word?
A. Phương án một ${tok}
B. Phương án hai ${tok}
C. Phương án ba ${tok}
D. Phương án bốn ${tok}

Câu 2: Chỉ phương án C được tô màu nổi bật?
A. Lựa chọn A
B. Lựa chọn B
C. Lựa chọn C ${tok}
D. Lựa chọn D
`;
  const res = parser.parseImportedQuizTextOrTables(raw, []);
  assert.strictEqual(res.length, 2);
  assert.strictEqual(res[0].correctIndex, -1);
  assert.strictEqual(res[0].answerUnverified, true);
  assert.strictEqual(res[0].answerSource, "unresolved");
  res[0].options.forEach(opt => assert.ok(!opt.includes(tok), "marker token leaked into option"));

  assert.strictEqual(res[1].correctIndex, 2);
  assert.strictEqual(res[1].answerUnverified, false);
  assert.strictEqual(res[1].answerSource, "style_emphasis");
  assert.strictEqual(res[1].options[2], "Lựa chọn C");
});

test("Docx bold-prefix detector ignores bold 'A.' label alone and marks full-body bold", () => {
  assert.strictEqual(
    parser.shouldMarkDocxParagraphCorrect({
      totalNonSpaceChars: 30,
      emphBodyChars: 0,
      hasStrongHighlight: false,
      trimmed: "A. Đây chỉ là chữ A. in đậm"
    }),
    false
  );
  assert.strictEqual(
    parser.shouldMarkDocxParagraphCorrect({
      totalNonSpaceChars: 30,
      emphBodyChars: 25,
      hasStrongHighlight: false,
      trimmed: "C. Phần thân câu trả lời được bôi đậm"
    }),
    true
  );
  assert.strictEqual(
    parser.shouldMarkDocxParagraphCorrect({
      totalNonSpaceChars: 15,
      emphBodyChars: 10,
      hasStrongHighlight: true,
      trimmed: "D. Highlight vàng"
    }),
    true
  );
});

test("Excel table parser handles extended headers, full Vietnamese answer text, and unresolved cells", () => {
  const tables = [
    {
      sheet: "CauHoi",
      rows: [
        ["STT", "Câu hỏi trắc nghiệm", "Phương án A", "Phương án B", "Phương án C", "Phương án D", "Đáp án (A/B/C/D)", "Giải thích"],
        ["1", "Vùng da cần thoa kem chống nắng?", "Chỉ bàn tay", "Chỉ chân", "Khuôn mặt, hai tai, vùng cổ gáy, cánh tay, cẳng chân", "Không cần thoa", "Khuôn mặt, hai tai, vùng cổ gáy, cánh tay, cẳng chân", "Bảo vệ toàn diện"],
        ["2", "Số tiết chuẩn một năm cho mỗi khối?", "36 tiết", "72 tiết", "50 tiết", "90 tiết", "2", "2 tiết x 36 tuần"],
        ["3", "Câu bị bỏ trống cột đáp án", "PA A", "PA B", "PA C", "", "", ""]
      ]
    }
  ];
  const res = parser.parseImportedQuizTextOrTables("", tables);
  assert.strictEqual(res.length, 3);
  assert.strictEqual(res[0].correctIndex, 2);
  assert.strictEqual(res[0].answerUnverified, false);
  assert.strictEqual(res[0].answerSource, "col");

  assert.strictEqual(res[1].correctIndex, 1);
  assert.strictEqual(res[1].answerSource, "col");

  assert.strictEqual(res[2].correctIndex, -1);
  assert.strictEqual(res[2].answerUnverified, true);
  assert.strictEqual(res[2].answerSource, "unresolved");
  assert.strictEqual(res[2].options[3], "");
});

test("auditQuestionBank flags unverified questions, missing 4 options, and A-skewed batches", () => {
  const questions = Array.from({ length: 10 }, (_, i) => ({
    id: `q-${i}`,
    question: `Q${i + 1}`,
    options: ["A", "B", "C", i === 9 ? "" : "D"],
    correctIndex: i < 7 ? 0 : (i === 8 ? -1 : 1),
    answerUnverified: i === 8,
    answerSource: i === 8 ? "unresolved" : "col",
    explanation: i === 0 ? "" : "Giải thích"
  }));
  const audit = parser.auditQuestionBank(questions);
  assert.strictEqual(audit.total, 10);
  assert.strictEqual(audit.unverifiedCount, 1);
  assert.deepStrictEqual([...audit.unverifiedNums], [9]);
  assert.strictEqual(audit.missingOptsCount, 1);
  assert.deepStrictEqual([...audit.missingOptsNums], [10]);
  assert.strictEqual(audit.skewedLetter, "A");
  assert.strictEqual(audit.missingExpCount, 1);
});

test("Live training_db.json published modules pass audit with HP10 Q3 and HP05 Q5/Q25 fixed", () => {
  const dbPath = path.join(rootDir, "data", "training_db.json");
  const db = JSON.parse(fs.readFileSync(dbPath, "utf8"));
  const published = (db.modules || []).filter(m => m.status === "published");
  assert.ok(published.length >= 10, "Expected published modules in training_db.json");
  published.forEach(m => {
    const audit = parser.auditQuestionBank(m.questions || []);
    assert.strictEqual(audit.unverifiedCount, 0, `${m.code} has unverified questions`);
    assert.strictEqual(audit.missingOptsCount, 0, `${m.code} has questions missing 4 options`);
  });
  const hp10 = db.modules.find(m => m.id === "mod-mwyg98f2-i3b");
  assert.strictEqual(hp10.questions[2].correctIndex, 0, "HP10 Q3 must be A (index 0)");
  const hp05 = db.modules.find(m => m.id === "mod-mwx7fnso");
  assert.strictEqual(hp05.questions[4].correctIndex, 2, "HP05 Q5 must be C (index 2)");
  const hp08 = db.modules.find(m => m.id === "mod-mwx8lwo5");
  assert.strictEqual(hp08.questions[11].correctIndex, 1, "HP08 Q12 must be B (index 1)");
  const hp09 = db.modules.find(m => m.id === "mod-mwx92vfb");
  assert.strictEqual(hp09.questions[4].correctIndex, 1, "HP09 Q5 must be B (index 1)");
});

test("regradeProgressRecordForModule recalculates historical scores when answer keys change", () => {
  const mod = {
    id: "mod-test",
    passThreshold: 80,
    questions: [
      { id: "q1", correctIndex: 0 },
      { id: "q2", correctIndex: 1 },
      { id: "q3", correctIndex: 0 },
      { id: "q4", correctIndex: 2 }
    ]
  };
  const prog = {
    moduleId: "mod-test",
    userId: "sale-1",
    bestScore: 75,
    passed: false,
    attempts: [
      {
        id: "att-1",
        score: 75,
        correctCount: 3,
        totalCount: 4,
        passed: false,
        answers: { q1: 0, q2: 1, q3: 0, q4: 2 }
      }
    ]
  };
  const changed = parser.regradeProgressRecordForModule(prog, mod, 80);
  assert.strictEqual(changed, true);
  assert.strictEqual(prog.bestScore, 100);
  assert.strictEqual(prog.passed, true);
  assert.strictEqual(prog.attempts[0].score, 100);
  assert.strictEqual(prog.attempts[0].correctCount, 4);
  assert.ok(prog.regradedAt, "Expected regradedAt timestamp");

  // Re-running with no changes should be a no-op
  assert.strictEqual(parser.regradeProgressRecordForModule(prog, mod, 80), false);

  // Raising threshold to 100% must flip a 92% legacy/partial attempt from passed=true to passed=false
  const legacyProg = {
    moduleId: "mod-test",
    userId: "sale-2",
    bestScore: 92,
    passed: true,
    attempts: [{ id: "att-legacy", score: 92, passed: true }]
  };
  const thrChanged = parser.regradeProgressRecordForModule({ ...legacyProg, attempts: [...legacyProg.attempts] }, { ...mod, passThreshold: 100 }, 100);
  assert.strictEqual(thrChanged, true);

  const legCopy = JSON.parse(JSON.stringify(legacyProg));
  parser.regradeProgressRecordForModule(legCopy, { ...mod, passThreshold: 100 }, 100);
  assert.strictEqual(legCopy.passed, false);
  assert.strictEqual(legCopy.attempts[0].passed, false);

  // Grandfathered pre-cutoff attempts stay passed under prior threshold (80%), while new attempts require 100%
  const cutoff = "2026-12-02T04:05:00.000Z";
  const grandfatheredProg = {
    moduleId: "mod-test",
    userId: "sale-3",
    bestScore: 90,
    passed: true,
    attempts: [
      { id: "att-new", timestamp: "2026-12-02T04:10:00.000Z", score: 90, passed: false, passThreshold: 100 },
      { id: "att-old", timestamp: "2026-12-02T03:15:30.000Z", score: 90, passed: true }
    ]
  };
  parser.regradeProgressRecordForModule(
    grandfatheredProg,
    { ...mod, passThreshold: 100 },
    100,
    { effectiveFrom: cutoff, priorPassThreshold: 80 }
  );
  assert.strictEqual(grandfatheredProg.attempts[0].passed, false, "Attempt after cutoff must require 100%");
  assert.strictEqual(grandfatheredProg.attempts[1].passed, true, "Attempt before cutoff must stay passed at >=80%");
  assert.strictEqual(grandfatheredProg.passed, true, "Module passed prior to cutoff must remain passed");
});

test("extractXlsxEmphMapFromXmlStrings detects yellow fill, bold, red font, and rich-text while ignoring default theme styles", () => {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
  <styleSheet>
    <fonts count="3">
      <font><color theme="1"/><name val="Calibri"/></font>
      <font><b/><color rgb="FF000000"/><name val="Calibri"/></font>
      <font><color rgb="FFFF0000"/><name val="Calibri"/></font>
    </fonts>
    <fills count="4">
      <fill><patternFill patternType="none"/></fill>
      <fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>
    </fills>
    <cellStyleXfs count="1"><xf fontId="1" fillId="3"/></cellStyleXfs>
    <cellXfs count="4">
      <xf fontId="0" fillId="0"/>
      <xf fontId="1" fillId="0"/>
      <xf fontId="0" fillId="3"/>
      <xf fontId="2" fillId="2"/>
    </cellXfs>
  </styleSheet>`;
  const sharedStringsXml = `<sst>
    <si><r><rPr><b/></rPr><t>A. </t></r><r><t>Chỉ prefix đậm</t></r></si>
    <si><r><rPr><b/></rPr><t>Toàn bộ thân đáp án C bôi đậm</t></r></si>
  </sst>`;
  const sheetXml = `<worksheet><sheetData>
    <row r="2">
      <c r="A2" s="0"><v>1</v></c>
      <c r="B2" s="0"><v>Câu 1</v></c>
      <c r="C2" s="0" t="s"><v>0</v></c>
      <c r="D2" s="2"><v>Đáp án B nền vàng</v></c>
      <c r="E2" s="0"><v>PA C</v></c>
      <c r="F2" s="0"><v>PA D</v></c>
    </row>
    <row r="3">
      <c r="C3" s="0" t="s"><v>1</v></c>
      <c r="D3" s="3"><v>Chữ đỏ</v></c>
    </row>
  </sheetData></worksheet>`;

  const emph = parser.extractXlsxEmphMapFromXmlStrings({
    stylesXml,
    sharedStringsXml,
    sheets: [{ sheetIndex: 0, xml: sheetXml }]
  });
  assert.strictEqual(emph.has("0:1:0"), false, "Default font/fill must not trigger emphasis");
  assert.strictEqual(emph.has("0:1:2"), false, "Bold prefix 'A.' alone must not trigger emphasis");
  assert.strictEqual(emph.has("0:1:3"), true, "Yellow fill cell must be marked emphasized");
  assert.strictEqual(emph.has("0:2:2"), true, "Rich-text bold body must be marked emphasized");
  assert.strictEqual(emph.has("0:2:3"), true, "Red font cell must be marked emphasized");

  const tok = parser.STYLE_EMPH_TOKEN;
  const parsed = parser.parseImportedQuizTextOrTables("", [
    {
      sheet: "Bai8",
      rows: [
        ["STT", "Câu hỏi", "A", "B", "C", "D"],
        ["1", `Bài học bé ứng xử lịch sự? ${tok}`, "Sai 1", `Đúng B nền vàng ${tok}`, "Sai 3", "Sai 4"],
        ["2", "Cả hàng bị kẻ sọc màu đều?", `Opt A ${tok}`, `Opt B ${tok}`, `Opt C ${tok}`, `Opt D ${tok}`]
      ]
    }
  ]);
  assert.strictEqual(parsed.length, 2);
  assert.strictEqual(parsed[0].correctIndex, 1);
  assert.strictEqual(parsed[0].answerSource, "style_emphasis");
  assert.ok(!parsed[0].question.includes(tok), "Question must strip style token");
  assert.ok(!parsed[0].options[1].includes(tok), "Option must strip style token");
  assert.strictEqual(parsed[1].correctIndex, -1, "Row striping all 4 options must stay unresolved");
});

test("Excel parser handles NFD headers, 2-row headers, checkmarks, Vietnamese words starting with B/C/D, and vertical sheets without 2x dup", () => {
  const nfdHeader = "Đáp án đúng".normalize("NFD");
  const tableRes = parser.parseImportedQuizTextOrTables("", [
    {
      sheet: "CauHoi",
      rows: [
        ["STT", "Câu hỏi", "Các phương án", "", "", "", nfdHeader],
        ["", "", "A", "B", "C", "D", ""],
        ["1", "Ai hướng dẫn bé chào hỏi lịch sự?", "Bà mẹ chuẩn bị quà", "Các bạn cùng lớp", "Chú bảo vệ", "Anh trai", "Các bạn cùng lớp"],
        ["2", "Đáp án viết dạng 'Phương án đúng là C'?", "Sai A", "Sai B", "Chuẩn C", "Sai D", "Phương án đúng là C"]
      ]
    },
    {
      sheet: "CheckMatrix",
      rows: [
        ["STT", "Câu hỏi", "A", "B", "C", "D", "Đúng A", "Đúng B", "Đúng C", "Đúng D"],
        ["1", "Chọn cột checkmark C?", "PA1", "PA2", "PA3", "PA4", "", "", "✓", ""]
      ]
    }
  ]);
  assert.strictEqual(tableRes.length, 3);
  assert.strictEqual(tableRes[0].correctIndex, 1, "Full Vietnamese text starting with C ('Các...') must match option C/B text, not \\bC\\b");
  assert.strictEqual(tableRes[1].correctIndex, 2);
  assert.strictEqual(tableRes[2].correctIndex, 2, "Checkmark column matrix must resolve C");

  // Vertical Excel sheet must not double-count rawText + extraTableTextBlocks
  const vertRaw = "=== SHEET: Vertical ===\n1\nCâu hỏi dọc: Chọn phương án nào?\nA. Sai\nB. Đúng nhé\nĐúng";
  const vertTables = [
    {
      sheet: "Vertical",
      rows: [
        ["1", "Câu hỏi dọc: Chọn phương án nào?"],
        ["A. Sai", ""],
        ["B. Đúng nhé", "Đúng"],
        ["C. Cũng sai", ""],
        ["D. Vẫn sai", ""]
      ]
    }
  ];
  const vertRes = parser.parseImportedQuizTextOrTables(vertRaw, vertTables);
  assert.strictEqual(vertRes.length, 1, "Vertical Excel table must produce 1 question, not 2 duplicates");
  assert.strictEqual(vertRes[0].correctIndex, 1);
  assert.strictEqual(vertRes[0].answerSource, "explicit_mark");
});

test("Sidebar grouping orders foundation and age blocks cleanly, and auto-numbering ignores drafts", () => {
  const sampleMods = [
    { id: "mod-04-lo-trinh-72-tiet", code: "HP04", status: "published", title: "Lộ trình 72 tiết" },
    { id: "mod-01-tong-quan", code: "HP01", status: "published", title: "Tổng quan 72 tiết" },
    { id: "mod-mwx7fnso", code: "HP05", status: "published", title: "Phân tích bài bé 56: bé học cách vui chơi an toàn dưới nắng" },
    { id: "mod-mwymwj8b-7op", code: "HP06", status: "published", title: "Phân tích bài bé 38,39: Bé nhận diện nguy hiểm" },
    { id: "mod-mwyg98f2-i3b", code: "HP10", status: "published", title: "Phân tích bài lớn 62: sắp xếp sách vở" },
    { id: "mod-mwx92vfb", code: "HP09", status: "published", title: "Phân tích bài lớn 12: ứng dụng hình học" },
    { id: "mod-draft-1", code: "NHÁP", status: "draft", title: "Bài thử chưa duyệt", updatedAt: "2026-12-14T01:00:00Z" },
    { id: "mod-draft-old", code: "HP15", status: "draft", title: "Bản nháp cũ bỏ dở", updatedAt: "2026-12-01T01:00:00Z" }
  ];

  // Auto-numbering must strictly look at published modules (HP10 -> next is HP11, ignoring HP15 draft)
  assert.strictEqual(parser.computeNextPublishedModuleCode(sampleMods), "HP11");

  const uploaderGroups = parser.groupModulesForSidebar(sampleMods, { separateDrafts: true });
  assert.deepStrictEqual(
    [...uploaderGroups.map(g => g.key)],
    ["foundation", "khoi_be", "khoi_lon", "drafts"]
  );
  assert.deepStrictEqual(
    [...uploaderGroups[1].items.map(m => m.code)],
    ["HP06", "HP05"],
    "Within Khối Bé, Bài 38,39 (HP06) must precede Bài 56 (HP05) by lesson number"
  );
  assert.deepStrictEqual(
    [...uploaderGroups[2].items.map(m => m.code)],
    ["HP09", "HP10"]
  );

  // Live training_db.json must contain the 10 clean published modules HP01..HP10 without HP7 or 0-question published duplicates
  const dbPath = path.join(rootDir, "data", "training_db.json");
  const db = JSON.parse(fs.readFileSync(dbPath, "utf8"));
  assert.strictEqual((db.modules || []).length, 10);
  const codes = db.modules.map(m => m.code);
  assert.ok(!codes.includes("HP7"), "HP7 must be normalized to HP07");
  assert.strictEqual(parser.computeNextPublishedModuleCode(db.modules), "HP11");
});

console.log(`\nAll ${passed} quiz import regression tests passed!`);
