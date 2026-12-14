(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.NovaQuizParser = factory();
  }
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STYLE_EMPH_TOKEN = "__STYLE_EMPH__";
  const ANSWER_LETTERS = ["A", "B", "C", "D"];

  const SOURCE_LABELS = {
    col: "Cột Đáp án",
    line: "Dòng Đáp án:",
    key_section: "Bảng đáp án",
    explicit_mark: "Ký hiệu * / (Đúng)",
    style_emphasis: "In đậm / Màu chữ",
    json: "JSON chuẩn",
    manual: "Chỉnh thủ công",
    unresolved: "Chưa xác định ĐA"
  };

  function getAnswerSourceLabel(src) {
    return SOURCE_LABELS[src] || "Đã lưu sẵn";
  }

  function hasValidCorrectIndex(q) {
    if (!q || q.answerUnverified) return false;
    if (q.correctIndex === null || q.correctIndex === undefined || q.correctIndex === "") return false;
    const idx = Number(q.correctIndex);
    return Number.isInteger(idx) && idx >= 0 && idx <= 3;
  }

  function shouldMarkDocxParagraphCorrect(metrics) {
    if (!metrics || !metrics.trimmed) return false;
    const {
      totalNonSpaceChars = 0,
      emphBodyChars = 0,
      hasStrongHighlight = false,
      trimmed = ""
    } = metrics;
    const isWholeOptionEmphasized =
      Boolean(hasStrongHighlight) ||
      (totalNonSpaceChars > 6 && emphBodyChars >= totalNonSpaceChars * 0.65);
    return (
      isWholeOptionEmphasized &&
      /^[-*•]?\s*[A-D][.:)\-]\s+/i.test(trimmed) &&
      !/\(Đáp án đúng\)|\(Đúng\)/i.test(trimmed) &&
      !trimmed.includes(STYLE_EMPH_TOKEN)
    );
  }

  function normalizeUnicodeText(str) {
    return String(str == null ? "" : str)
      .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, " ")
      .normalize("NFC");
  }

  function stripMarkerTokens(str) {
    return normalizeUnicodeText(str)
      .replace(/__STYLE_EMPH__/g, "")
      .replace(/\(Đáp án đúng\)|\(Đúng\)|✓|✔|☑|\*+$/gi, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function colRefToIdx(refStr, fallbackIdx = 0) {
    const m = String(refStr || "").match(/^([A-Z]+)/i);
    if (!m) return fallbackIdx;
    const letters = m[1].toUpperCase();
    let colIdx = 0;
    for (let i = 0; i < letters.length; i++) {
      colIdx = colIdx * 26 + (letters.charCodeAt(i) - 64);
    }
    return Math.max(0, colIdx - 1);
  }

  /** Extract cell emphasis keys ("sheetIdx:row0:col0") from raw .xlsx XML strings. */
  function extractXlsxEmphMapFromXmlStrings(parts = {}) {
    const emphCells = new Set();
    const stylesXml = String(parts.stylesXml || "");
    const sharedStringsXml = String(parts.sharedStringsXml || "");
    const sheets = Array.isArray(parts.sheets) ? parts.sheets : [];

    const readAttr = (attrStr, name) => {
      const m = String(attrStr || "").match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"));
      return m ? m[1] : "";
    };
    const isNonDefaultFontColor = colorAttrs => {
      if (!colorAttrs) return false;
      if (readAttr(colorAttrs, "auto") === "1") return false;
      const idx = readAttr(colorAttrs, "indexed");
      if (idx === "64" || idx === "8" || idx === "0") return false;
      const theme = readAttr(colorAttrs, "theme");
      if (theme !== "" && (theme === "0" || theme === "1")) return false;
      const rgb = readAttr(colorAttrs, "rgb").toUpperCase();
      if (rgb && /^(?:00|FF)?(?:000000|111111|222222|333333|FFFFFF)$/.test(rgb)) return false;
      return Boolean(rgb || theme || idx);
    };
    const isNonDefaultFillColor = colorAttrs => {
      if (!colorAttrs) return false;
      if (readAttr(colorAttrs, "auto") === "1") return false;
      const idx = readAttr(colorAttrs, "indexed");
      if (idx === "64" || idx === "9") return false;
      const theme = readAttr(colorAttrs, "theme");
      if (theme !== "" && (theme === "0" || theme === "1")) return false;
      const rgb = readAttr(colorAttrs, "rgb").toUpperCase();
      if (rgb && /^(?:00|FF)?(?:FFFFFF|000000)$/.test(rgb)) return false;
      return Boolean(rgb || theme || idx);
    };
    const hasEmphInRPr = rPrBlock => {
      if (!rPrBlock) return false;
      const bMatch = rPrBlock.match(/<b(?:\s+([^>]*))?\/?>/i);
      if (bMatch) {
        const bVal = readAttr(bMatch[1] || "", "val").toLowerCase();
        if (bVal !== "0" && bVal !== "false") return true;
      }
      const uMatch = rPrBlock.match(/<u(?:\s+([^>]*))?\/?>/i);
      if (uMatch) {
        const uVal = readAttr(uMatch[1] || "", "val").toLowerCase();
        if (uVal !== "none" && uVal !== "0" && uVal !== "false") return true;
      }
      const colorMatches = Array.from(rPrBlock.matchAll(/<color\s+([^>]+?)\/?>/gi));
      return colorMatches.some(cm => isNonDefaultFontColor(cm[1]));
    };

    const fontEmphs = [];
    const fillEmphs = [];
    const xfEmphs = [];

    if (stylesXml) {
      const fontsBlock = (stylesXml.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/i) || [])[1] || "";
      Array.from(fontsBlock.matchAll(/<font\b[^>]*>([\s\S]*?)<\/font>/gi)).forEach(fm => {
        fontEmphs.push(hasEmphInRPr(fm[1]));
      });

      const fillsBlock = (stylesXml.match(/<fills\b[^>]*>([\s\S]*?)<\/fills>/i) || [])[1] || "";
      Array.from(fillsBlock.matchAll(/<fill\b[^>]*>([\s\S]*?)<\/fill>/gi)).forEach(fm => {
        const pf = fm[1].match(/<patternFill\b([^>]*?)(?:\/>|>([\s\S]*?)<\/patternFill>)/i);
        if (!pf) {
          fillEmphs.push(false);
          return;
        }
        const pType = readAttr(pf[1] || "", "patternType").toLowerCase();
        if (!pType || pType === "none" || pType === "gray125" || pType === "gray0625") {
          fillEmphs.push(false);
          return;
        }
        const inner = pf[2] || "";
        const fg = inner.match(/<fgColor\s+([^>]+?)\/?>/i);
        const bg = inner.match(/<bgColor\s+([^>]+?)\/?>/i);
        const emphFill = (fg && isNonDefaultFillColor(fg[1])) || (!fg && bg && isNonDefaultFillColor(bg[1]));
        fillEmphs.push(Boolean(emphFill));
      });

      const cellXfsBlock = (stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i) || [])[1] || "";
      Array.from(cellXfsBlock.matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/gi)).forEach(xm => {
        const attrs = xm[1] || "";
        const fontId = Number(readAttr(attrs, "fontId") || 0);
        const fillId = Number(readAttr(attrs, "fillId") || 0);
        const fEmph = Boolean(fontEmphs[fontId]);
        const bgEmph = Boolean(fillEmphs[fillId]);
        xfEmphs.push(fEmph || bgEmph);
      });
    }

    const siEmphs = [];
    if (sharedStringsXml) {
      Array.from(sharedStringsXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)).forEach(sm => {
        const siBody = sm[1] || "";
        const runs = Array.from(siBody.matchAll(/<r\b[^>]*>([\s\S]*?)<\/r>/gi));
        if (runs.length === 0) {
          siEmphs.push(false);
          return;
        }
        let totalChars = 0;
        let emphChars = 0;
        runs.forEach(rm => {
          const rBody = rm[1] || "";
          let runText = "";
          Array.from(rBody.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)).forEach(tm => {
            runText += tm[1] || "";
          });
          const len = runText.replace(/\s+/g, "").length;
          totalChars += len;
          const rPr = (rBody.match(/<rPr\b[^>]*>([\s\S]*?)<\/rPr>/i) || [])[1] || "";
          if (len > 0 && hasEmphInRPr(rPr) && !/^\s*[-*•]?\s*[A-D][.:)\-]?\s*$/i.test(runText)) {
            emphChars += len;
          }
        });
        siEmphs.push(totalChars > 4 && emphChars >= totalChars * 0.65);
      });
    }

    sheets.forEach((sh, sListIdx) => {
      const sIdx = Number.isInteger(sh && sh.sheetIndex) ? sh.sheetIndex : sListIdx;
      const wsXml = String((sh && sh.xml) || "");
      if (!wsXml) return;
      let seqRow = 0;
      Array.from(wsXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/gi)).forEach(rowM => {
        const rAttr = readAttr(rowM[1] || "", "r");
        const row0 = rAttr ? Math.max(0, Number(rAttr) - 1) : seqRow;
        seqRow = row0 + 1;
        let seqCol = 0;
        Array.from((rowM[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)).forEach(cM => {
          const cAttrs = cM[1] || "";
          const cBody = cM[2] || "";
          const cRef = readAttr(cAttrs, "r");
          const col0 = cRef ? colRefToIdx(cRef, seqCol) : seqCol;
          seqCol = col0 + 1;
          const styleId = readAttr(cAttrs, "s");
          const cType = readAttr(cAttrs, "t");
          let isEmph = styleId !== "" && Boolean(xfEmphs[Number(styleId)]);
          if (!isEmph && cType === "s") {
            const vMatch = cBody.match(/<v\b[^>]*>(\d+)<\/v>/i);
            if (vMatch && siEmphs[Number(vMatch[1])]) isEmph = true;
          }
          if (isEmph) {
            emphCells.add(`${sIdx}:${row0}:${col0}`);
          }
        });
      });
    });

    return emphCells;
  }

  // Parse answer letter/number OR full option text -> 0..3 (returns -1 if unresolved)
  function parseAnswerLetterToIdx(ansRaw, optionTexts = []) {
    const sRaw = normalizeUnicodeText(ansRaw)
      .replace(/__STYLE_EMPH__/g, "")
      .trim();
    if (!sRaw || /^[-–—?.\s]+$/.test(sRaw)) return -1;
    const s = sRaw.toUpperCase();

    // 1. Leading bracketed/prefixed letter ("A", "B.", "(C)", "[D]", "*A*", "✓ B", "B - ...")
    const leadMatch = s.match(/^\s*(?:\*|✓|✔|☑)?\s*(?:\[([A-D])\]|\(([A-D])\)|\*?\s*([A-D])\s*\*?(?=\s*(?:[.:)\-\/]|$)))/);
    if (leadMatch) {
      const lt = leadMatch[1] || leadMatch[2] || leadMatch[3];
      return lt.charCodeAt(0) - 65;
    }

    // 2. Explicit prefixed answer ("Đáp án: B", "Đáp án đúng là C", "Phương án chuẩn: D", "Đ/A: A")
    const prefMatch = s.match(/(?:ĐÁP\s*ÁN|PHƯƠNG\s*ÁN|LỰA\s*CHỌN|CÂU\s*TRẢ\s*LỜI|TRẢ\s*LỜI|CÂU|Đ\/A|ĐA|KẾT\s*QUẢ|KQ|ĐÁP\s*SỐ|CORRECT|ANSWER|KEY)(?:\s+(?:ĐÚNG|CHUẨN))?(?:\s+LÀ)?(?:\s+(?:CÂU|PHƯƠNG\s*ÁN|LỰA\s*CHỌN|ĐÁP\s*ÁN))?\s*[:\-=.]?\s*\**\s*[\[(]?\s*([A-D])\s*[\])]?(?=$|[^\p{L}])/u);
    if (prefMatch) return prefMatch[1].charCodeAt(0) - 65;

    // 3. Numeric index ("1".."4", "1.", "Phương án 2")
    const numMatch = s.match(/^(?:PHƯƠNG\s*ÁN|LỰA\s*CHỌN|ĐÁP\s*ÁN|CÂU|SỐ)?\s*(?:SỐ\s*)?([1-4])\s*[.:)\-]?$/);
    if (numMatch) return Number(numMatch[1]) - 1;

    // 4. Full text matching against the 4 options BEFORE loose standalone letter checks
    //    (prevents Vietnamese words like "Các trẻ..." or "Bà mẹ..." from matching \bC\b / \bB\b)
    if (Array.isArray(optionTexts) && optionTexts.length > 0) {
      const norm = v =>
        normalizeUnicodeText(v)
          .toLowerCase()
          .replace(/__style_emph__/g, "")
          .replace(/^[-*•✓✔☑]?\s*[a-d][.:)\-]\s*/i, "")
          .replace(/[.,;:!?]+$/g, "")
          .replace(/\s+/g, " ")
          .trim();
      const ansNorm = norm(sRaw);
      if (ansNorm.length >= 2) {
        const exactIdx = optionTexts.findIndex(o => norm(o) === ansNorm);
        if (exactIdx !== -1) return exactIdx;
      }
      if (ansNorm.length >= 4) {
        const partialIdx = optionTexts.findIndex(o => {
          const on = norm(o);
          return on.length >= 6 && (on.includes(ansNorm) || ansNorm.includes(on));
        });
        if (partialIdx !== -1) return partialIdx;
      }
    }

    // 5. Fallback isolated letter A-D using Unicode letter boundary (safe against "BÀ", "CÁC", "ĐẠT")
    const wordMatch = s.match(/(?:^|[^\p{L}])[\[(]?([A-D])[\])]?(?=[^\p{L}]|$)/u);
    if (wordMatch) return wordMatch[1].charCodeAt(0) - 65;

    return -1;
  }

  function parseImportedQuizTextOrTables(rawText, tables, opts = {}) {
    const defaultCategoryLabel = opts.defaultCategoryLabel || "1. Cấu trúc chương trình";
    const resolveCategoryLabel = typeof opts.getCategoryLabel === "function"
      ? opts.getCategoryLabel
      : () => defaultCategoryLabel;
    const parsedQuestions = [];
    const stamp = Date.now();
    const normalizedRawText = normalizeUnicodeText(rawText);
    const normalizedTables = Array.isArray(tables)
      ? tables.map(t => ({
          sheet: normalizeUnicodeText((t && t.sheet) || ""),
          rows: Array.isArray(t && t.rows)
            ? t.rows.map(r => (Array.isArray(r) ? r.map(c => normalizeUnicodeText(c)) : []))
            : []
        }))
      : [];

    // 1. Try JSON format first
    const trimmed = normalizedRawText.trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const obj = JSON.parse(trimmed);
        const arr = Array.isArray(obj) ? obj : (obj.questions || []);
        arr.forEach((item, idx) => {
          if (item && item.question && Array.isArray(item.options)) {
            const hasValid =
              item.correctIndex !== null &&
              item.correctIndex !== undefined &&
              item.correctIndex !== "" &&
              Number.isInteger(Number(item.correctIndex)) &&
              Number(item.correctIndex) >= 0 &&
              Number(item.correctIndex) <= 3;
            parsedQuestions.push({
              id: item.id || `imp-json-${stamp}-${idx}`,
              category: item.category || "kien_thuc",
              categoryLabel: item.categoryLabel || resolveCategoryLabel(item.category || "kien_thuc"),
              question: normalizeUnicodeText(item.question).trim(),
              options: item.options.slice(0, 4).map(o => normalizeUnicodeText(o).trim()),
              correctIndex: hasValid ? Number(item.correctIndex) : -1,
              answerUnverified: !hasValid,
              answerSource: hasValid ? "json" : "unresolved",
              explanation: normalizeUnicodeText(item.explanation || "").trim()
            });
          }
        });
        if (parsedQuestions.length > 0) return parsedQuestions;
      } catch (e) {}
    }

    // Extract Answer Key ONLY from dedicated key sections, compact key lines, or [STT | A-D] table rows
    const answerKeyMap = {};
    const textLinesForKey = normalizedRawText.split(/\r?\n/);
    let inDedicatedKeySection = false;
    textLinesForKey.forEach(rawL => {
      const l = rawL.replace(/__STYLE_EMPH__/g, "").trim();
      if (!l) return;
      if (/^===\s*SHEET:\s*(.+?)\s*===$/i.test(l)) {
        const sheetTitle = l.replace(/^===\s*SHEET:\s*|\s*===$/gi, "");
        inDedicatedKeySection = /(?:đáp\s*án|answer|key)/i.test(sheetTitle);
        return;
      }
      if (/^(?:BẢNG\s+ĐÁP\s+ÁN|ĐÁP\s*ÁN\s+THAM\s+KHẢO|PHẦN\s+ĐÁP\s+ÁN|ĐÁP\s*ÁN\s+CHI\s+TIẾT|ĐÁP\s*ÁN\s+ĐÚNG)/i.test(l)) {
        inDedicatedKeySection = true;
        return;
      }
      const pairs = Array.from(l.matchAll(/\b(\d{1,3})\s*[.:\-)]\s*([A-D])\b/gi));
      const isCompactKeyLine = pairs.length >= 2 && l.length <= pairs.length * 14 + 20;
      const isSingleKeyPairLine = /^\s*(?:Câu\s*)?(\d{1,3})\s*[.:\-)]\s*([A-D])\s*$/i.test(l);
      if (inDedicatedKeySection || isCompactKeyLine || isSingleKeyPairLine) {
        pairs.forEach(m => {
          const qNum = Number(m[1]);
          if (qNum >= 1 && qNum <= 200) {
            answerKeyMap[qNum] = m[2].toUpperCase().charCodeAt(0) - 65;
          }
        });
      }
    });
    normalizedTables.forEach(t => {
      (t.rows || []).forEach(r => {
        if (!Array.isArray(r) || r.length < 2) return;
        const nonEmpty = r.map(c => String(c || "").replace(/__STYLE_EMPH__/g, "").trim()).filter(Boolean);
        if (nonEmpty.length === 2 || nonEmpty.length === 3) {
          const qnMatch = nonEmpty[0].match(/^(?:Câu(?:\s+hỏi|\s+số)?\s*)?(\d{1,3})[.:)]?$/i);
          const ansKeyMatch = nonEmpty[1].match(/^(?:(?:Đáp\s*án|Phương\s*án|Đ\/A|ĐA|KQ)(?:\s+(?:đúng|chuẩn))?\s*[:\-=.]?\s*)?[\[(]?([A-D])[\])]?[.:)]?$/i);
          if (qnMatch && ansKeyMatch) {
            const qNum = Number(qnMatch[1]);
            if (qNum >= 1 && qNum <= 200) answerKeyMap[qNum] = ansKeyMatch[1].toUpperCase().charCodeAt(0) - 65;
          }
        }
      });
    });

    // 2. Try Excel/Table rows if tables are provided
    const extraTableTextBlocks = [];
    if (normalizedTables.length > 0) {
      normalizedTables.forEach(tbl => {
        const rows = tbl.rows || [];
        if (rows.length === 0) return;

        let colQ = -1;
        let colA = -1;
        let colB = -1;
        let colC = -1;
        let colD = -1;
        let colAns = -1;
        let colExp = -1;
        let checkCols = [-1, -1, -1, -1];
        let headerRowIdx = -1;

        const parseHeaderColumns = rCols => {
          let tmpQ = -1, tmpA = -1, tmpB = -1, tmpC = -1, tmpD = -1, tmpAns = -1, tmpExp = -1;
          const tmpCheck = [-1, -1, -1, -1];
          rCols.forEach((hRaw, idx) => {
            const h = String(hRaw || "").replace(/__style_emph__/gi, "").trim();
            if (!h) return;
            if (/^(?:đúng|đ\/a|đa|chọn)\s*([a-d])$/i.test(h)) {
              const cIdx = h.slice(-1).toUpperCase().charCodeAt(0) - 65;
              if (tmpCheck[cIdx] === -1) tmpCheck[cIdx] = idx;
              return;
            }
            if (tmpA === -1 && (/^(?:phương\s*án|đáp\s*án|lựa\s*chọn|option|pa|câu|cột)?\s*[\[(]?\s*a\s*[\])]?(?:\s*\(.*\))?$/i.test(h) || /^a[.:)\-\s]/i.test(h) || /^(?:phương\s*án|lựa\s*chọn|option)\s*1$/i.test(h))) tmpA = idx;
            else if (tmpB === -1 && (/^(?:phương\s*án|đáp\s*án|lựa\s*chọn|option|pa|câu|cột)?\s*[\[(]?\s*b\s*[\])]?(?:\s*\(.*\))?$/i.test(h) || /^b[.:)\-\s]/i.test(h) || /^(?:phương\s*án|lựa\s*chọn|option)\s*2$/i.test(h))) tmpB = idx;
            else if (tmpC === -1 && (/^(?:phương\s*án|đáp\s*án|lựa\s*chọn|option|pa|câu|cột)?\s*[\[(]?\s*c\s*[\])]?(?:\s*\(.*\))?$/i.test(h) || /^c[.:)\-\s]/i.test(h) || /^(?:phương\s*án|lựa\s*chọn|option)\s*3$/i.test(h))) tmpC = idx;
            else if (tmpD === -1 && (/^(?:phương\s*án|đáp\s*án|lựa\s*chọn|option|pa|câu|cột)?\s*[\[(]?\s*d\s*[\])]?(?:\s*\(.*\))?$/i.test(h) || /^d[.:)\-\s]/i.test(h) || /^(?:phương\s*án|lựa\s*chọn|option)\s*4$/i.test(h))) tmpD = idx;
            else if (/đáp\s*án\s*(?:đúng|chuẩn)|phương\s*án\s*đúng|lựa\s*chọn\s*đúng|câu\s*trả\s*lời\s*đúng|trả\s*lời\s*đúng|kết\s*quả\s*đúng|cột\s*đáp\s*án/i.test(h)) tmpAns = idx;
            else if (tmpAns === -1 && /^(?:đáp\s*án|đ\/a|đa|đáp\s*số|trả\s*lời|câu\s*trả\s*lời|kết\s*quả|kq|correct|answer|key)(?:\s|$|\(|:|–|—|-|\.|\/|\*)/i.test(h)) tmpAns = idx;
            else if (tmpExp === -1 && /giải\s*thích|gợi\s*ý|explanation|ghi\s*chú|hướng\s*dẫn/i.test(h)) tmpExp = idx;
            else if (tmpQ === -1 && /câu\s*hỏi|nội\s*dung|question|đề\s*bài/i.test(h)) tmpQ = idx;
          });
          return { tmpQ, tmpA, tmpB, tmpC, tmpD, tmpAns, tmpExp, tmpCheck };
        };

        for (let r = 0; r < Math.min(rows.length, 15); r++) {
          const rCols = (rows[r] || []).map(c => String(c || "").replace(/__STYLE_EMPH__/g, "").trim().toLowerCase());
          const nonEmptyH = rCols.filter(Boolean);
          if (nonEmptyH.length < 2) continue;
          const joined = rCols.join(" | ");
          if (/câu\s*hỏi|nội\s*dung|question|đề\s*bài|phương\s*án\s*a|đáp\s*án\s*a|lựa\s*chọn\s*a|option\s*a|đáp\s*án\s*(?:đúng|chuẩn)/i.test(joined) ||
              (/\bstt\b/i.test(joined) && /\ba\b/i.test(joined) && /\bb\b/i.test(joined))) {
            const h1 = parseHeaderColumns(rCols);
            // Support 2-row merged Excel headers (e.g. Row 0 has Câu hỏi + Các đáp án + Đáp án đúng; Row 1 has A | B | C | D)
            if (h1.tmpA === -1 && h1.tmpB === -1 && r + 1 < Math.min(rows.length, 15)) {
              const rNextCols = (rows[r + 1] || []).map(c => String(c || "").replace(/__STYLE_EMPH__/g, "").trim().toLowerCase());
              const h2 = parseHeaderColumns(rNextCols);
              if (h2.tmpA !== -1 && h2.tmpB !== -1) {
                headerRowIdx = r + 1;
                colA = h2.tmpA;
                colB = h2.tmpB;
                colC = h2.tmpC;
                colD = h2.tmpD;
                colQ = h1.tmpQ !== -1 ? h1.tmpQ : (h2.tmpQ !== -1 ? h2.tmpQ : (colA > 0 ? colA - 1 : 0));
                colAns = h2.tmpAns !== -1 ? h2.tmpAns : (h1.tmpAns !== -1 && h1.tmpAns !== colA ? h1.tmpAns : -1);
                colExp = h2.tmpExp !== -1 ? h2.tmpExp : h1.tmpExp;
                checkCols = h2.tmpCheck.some(x => x !== -1) ? h2.tmpCheck : h1.tmpCheck;
                break;
              }
            }
            if (h1.tmpQ !== -1 || (h1.tmpA !== -1 && h1.tmpB !== -1)) {
              headerRowIdx = r;
              colA = h1.tmpA;
              colB = h1.tmpB;
              colC = h1.tmpC;
              colD = h1.tmpD;
              colAns = h1.tmpAns;
              colExp = h1.tmpExp;
              checkCols = h1.tmpCheck;
              colQ = h1.tmpQ !== -1 ? h1.tmpQ : (h1.tmpA > 0 ? h1.tmpA - 1 : 0);
              break;
            }
          }
        }

        const isPositiveCheckCell = v => /^(?:đúng|đáp\s*án\s*đúng|x|✓|✔|☑|1|true|có|\*)$/i.test(normalizeUnicodeText(v).replace(/__STYLE_EMPH__/g, "").trim());

        rows.forEach((row, rIdx) => {
          if (rIdx <= headerRowIdx) return;
          const cols = row.map(c => String(c || "").trim());
          const cleanCols = cols.map(c => c.replace(/__STYLE_EMPH__/g, "").trim());
          const nonEmptyCols = cols.filter(c => c.replace(/__STYLE_EMPH__/g, "").trim().length > 0);
          const nonEmptyClean = cleanCols.filter(Boolean);
          if (nonEmptyClean.length === 0) return;

          if (/^(?:stt|câu\s*hỏi|mã\s*câu)$/i.test(nonEmptyClean[0]) && nonEmptyClean.some(c => /câu\s*hỏi|phương\s*án|đáp\s*án/i.test(c))) {
            return;
          }

          const pushRowToTextBlocks = () => {
            if (nonEmptyCols.length === 2 && /^[A-D]$/i.test(nonEmptyClean[0])) {
              extraTableTextBlocks.push(`${nonEmptyClean[0].toUpperCase()}. ${nonEmptyCols[1]}`);
            } else if (nonEmptyCols.length === 2 && /^[A-D][.:)\-]\s+/i.test(nonEmptyClean[0]) && isPositiveCheckCell(nonEmptyClean[1])) {
              extraTableTextBlocks.push(`${nonEmptyCols[0]} (Đáp án đúng)`);
            } else if (nonEmptyCols.length === 2 && isPositiveCheckCell(nonEmptyClean[0]) && /^[A-D][.:)\-]\s+/i.test(nonEmptyClean[1])) {
              extraTableTextBlocks.push(`${nonEmptyCols[1]} (Đáp án đúng)`);
            } else if (nonEmptyCols.length === 2 && /^(?:đáp\s*án(?:\s*đúng)?|đ\/a|đa|kết\s*quả|kq)$/i.test(nonEmptyClean[0])) {
              extraTableTextBlocks.push(`Đáp án: ${nonEmptyClean[1]}`);
            } else if (nonEmptyCols.length >= 2 && /^(?:câu(?:\s*hỏi)?\s*\d+|\d+)$/i.test(nonEmptyClean[0])) {
              extraTableTextBlocks.push(`Câu ${nonEmptyClean[0].replace(/\D+/g, "") || (parsedQuestions.length + 1)}: ${nonEmptyCols.slice(1).join("\n")}`);
            } else {
              extraTableTextBlocks.push(nonEmptyCols.join("\n"));
            }
          };

          if (nonEmptyCols.length <= 3 && colA === -1) {
            pushRowToTextBlocks();
            return;
          }

          let qText = "";
          let optA = "";
          let optB = "";
          let optC = "";
          let optD = "";
          let ansRaw = "";
          let expText = "";

          if (colQ !== -1 && colA !== -1 && colB !== -1) {
            qText = cols[colQ] || "";
            optA = cols[colA] || "";
            optB = cols[colB] || "";
            optC = colC !== -1 ? (cols[colC] || "") : "";
            optD = colD !== -1 ? (cols[colD] || "") : "";
            ansRaw = colAns !== -1 ? (cols[colAns] || "") : "";
            expText = colExp !== -1 ? (cols[colExp] || "") : "";
          } else {
            let qCol = colQ !== -1 ? colQ : 0;
            if (colQ === -1 && /^(?:câu\s*)?\d+[.:)]?$/i.test(cleanCols[0] || "") && cols.length >= 4) {
              qCol = 1;
              while (qCol + 4 < cols.length && (cleanCols[qCol] || "").length < 28 && (cleanCols[qCol + 1] || "").length > (cleanCols[qCol] || "").length + 10) {
                qCol++;
              }
            }
            qText = cols[qCol] || "";
            optA = cols[qCol + 1] || "";
            optB = cols[qCol + 2] || "";
            optC = cols[qCol + 3] || "";
            optD = cols[qCol + 4] || "";
            ansRaw = colAns !== -1 ? (cols[colAns] || "") : (cols[qCol + 5] || "");
            expText = colExp !== -1 ? (cols[colExp] || "") : (cols[qCol + 6] || "");
          }

          // Check 4-column checkmark answer matrix (e.g. Đúng A..D columns) if ansRaw is blank
          if (!stripMarkerTokens(ansRaw) && checkCols.some(ci => ci !== -1)) {
            const checkedIdx = checkCols.findIndex(ci => ci !== -1 && isPositiveCheckCell(cols[ci] || ""));
            if (checkedIdx !== -1) ansRaw = ANSWER_LETTERS[checkedIdx];
          }

          if (qText && optA && (!optC || colAns !== -1 || /^[A-D]$/i.test(optB.replace(/__STYLE_EMPH__/g, "").trim())) && /\bA[.:)]\s+/i.test(optA) && /\bB[.:)]\s+/i.test(optA)) {
            if (!ansRaw && colAns === -1 && /^[A-D][.:)]?$/i.test(optB.replace(/__STYLE_EMPH__/g, "").trim())) {
              ansRaw = optB.replace(/__STYLE_EMPH__/g, "").trim();
            }
            if (optC && !expText && colExp === -1 && colC === -1) expText = optC;
            const splitOpts = optA
              .replace(/(?:\r?\n|\s+)(?=(?:\*?\s*(?:[A-D][.:)]\s+|(?:Đáp\s*án|Giải\s*thích|Đ\/A)\s*[:\-=.])))/gi, "\n")
              .split(/\n+/)
              .map(s => s.trim())
              .filter(Boolean);
            const pureOpts = [];
            splitOpts.forEach(part => {
              const pClean = part.replace(/__STYLE_EMPH__/g, "").trim();
              if (/^(?:Đáp\s*án(?:\s*đúng)?|Đ\/A|ĐA|KQ|Answer|Correct)\s*[:\-=.]/i.test(pClean)) {
                if (!ansRaw) ansRaw = pClean;
              } else if (/^(?:Giải\s*thích|Explanation)\s*[:\-=.]/i.test(pClean)) {
                if (!expText) expText = pClean.replace(/^(?:Giải\s*thích|Explanation)\s*[:\-=.]\s*/i, "").trim();
              } else {
                pureOpts.push(part);
              }
            });
            optA = pureOpts[0] || "";
            optB = pureOpts[1] || "";
            optC = pureOpts[2] || "";
            optD = pureOpts[3] || "";
          }

          const cleanOpt = (s, letter) => {
            const re = new RegExp(`^[-*•]?\\s*\\**${letter}[.:)\\-]\\**\\s*`, "i");
            return String(s || "").replace(re, "").trim();
          };

          if (qText && !optA && !optB && /\bA[.:)]\s+/i.test(qText)) {
            pushRowToTextBlocks();
            return;
          }

          const qTextClean = qText.replace(/__STYLE_EMPH__/g, "").trim();
          if (qTextClean.length >= 4 && optA && optB) {
            const qIndexNum = parsedQuestions.length + 1;
            const rawOpts = [optA, optB, optC || "", optD || ""];
            let markedOptIdx = -1;
            let markedSource = "";
            let markedCount = 0;
            let explicitCount = 0;

            const finalOpts = rawOpts.map((o, idx) => {
              let txt = cleanOpt(o, String.fromCharCode(65 + idx));
              const hasStyleToken = txt.includes(STYLE_EMPH_TOKEN);
              const hasExplicitMarker = /\(Đáp án đúng\)|\(Đúng\)|^\*|(?:\*|✓|✔|☑)$/i.test(txt.replace(/__STYLE_EMPH__/g, "").trim()) || /[✓✔☑]/.test(txt);
              if (hasStyleToken || hasExplicitMarker) {
                markedCount++;
                if (hasExplicitMarker) explicitCount++;
                if (markedOptIdx === -1 || (markedSource === "style_emphasis" && hasExplicitMarker)) {
                  markedOptIdx = idx;
                  markedSource = hasExplicitMarker ? "explicit_mark" : "style_emphasis";
                }
                txt = stripMarkerTokens(txt.replace(/^\*+/, ""));
              }
              return txt;
            });

            if (markedCount >= 2 && explicitCount === 0 && markedSource === "style_emphasis") {
              markedOptIdx = -1;
              markedSource = "";
            }

            const ansRawClean = ansRaw.replace(/__STYLE_EMPH__/g, "").trim();
            const parsedFromAnsCol = ansRawClean ? parseAnswerLetterToIdx(ansRawClean, finalOpts) : -1;
            let cIdx = -1;
            let answerSource = "unresolved";

            if (parsedFromAnsCol !== -1) {
              cIdx = parsedFromAnsCol;
              answerSource = "col";
            } else if (answerKeyMap[qIndexNum] !== undefined) {
              cIdx = answerKeyMap[qIndexNum];
              answerSource = "key_section";
            } else if (markedOptIdx !== -1) {
              cIdx = markedOptIdx;
              answerSource = markedSource || "explicit_mark";
            }

            parsedQuestions.push({
              id: `imp-tbl-${stamp}-${qIndexNum}`,
              category: "kien_thuc",
              categoryLabel: defaultCategoryLabel,
              question: qTextClean.replace(/^(?:Câu(?:\s+hỏi)?\s*\d+|Q\d+|\d+)[.:)\-]\s*/i, "").trim() || qTextClean,
              options: finalOpts,
              correctIndex: cIdx,
              answerUnverified: cIdx === -1,
              answerSource,
              explanation: expText.replace(/__STYLE_EMPH__/g, "").trim()
            });
          } else if (nonEmptyCols.length > 0) {
            pushRowToTextBlocks();
          }
        });
      });
      if (parsedQuestions.length > 0) return parsedQuestions;
    }

    // 3. Parse free-form Word / Markdown / Text blocks ("Câu 1: ... A. ... B. ... C. ... D. ... Đáp án: ...")
    // When Excel input produced structured extraTableTextBlocks, avoid concatenating duplicate rawText sheet dump.
    const isSheetTextWithTableBlocks = extraTableTextBlocks.length > 0 && /^===\s*SHEET:/m.test(normalizedRawText);
    const fullTextToParse = isSheetTextWithTableBlocks
      ? extraTableTextBlocks.join("\n")
      : [normalizedRawText, ...extraTableTextBlocks].join("\n");
    const rawLines = fullTextToParse.split(/\r?\n/);
    const lines = [];
    rawLines.forEach(rawLine => {
      let l = rawLine.replace(/\t+/g, "  ").trim();
      if (!l || /^===\s*SHEET:/i.test(l)) return;
      l = l
        .replace(/(?:\s+|\s*\|\s*)(?=(?:\*?\s*[A-D][.:)]\s+\S))/g, "\n")
        .replace(/([?:])(?:\s+)(?=(?:\*?\s*A[.:)\-]\s+\S))/g, "$1\n");
      l.split(/\r?\n/).forEach(sub => {
        const s = sub.trim();
        if (s) lines.push(s);
      });
    });

    let curQ = null;
    let curQNumber = 0;

    function pushCurQ() {
      if (curQ && curQ.question && curQ.options.filter(Boolean).length >= 2) {
        const compactOpts = [];
        for (let i = 0; i < 4; i++) {
          if (curQ.options[i]) compactOpts.push(curQ.options[i]);
        }
        while (compactOpts.length < 4) {
          compactOpts.push("");
        }
        curQ.options = compactOpts.slice(0, 4);

        if (curQ.styleEmphCount >= 2 && curQ.explicitMarkCount === 0 && !curQ.hasExplicitAnsLine) {
          curQ.hasExplicitAnswer = false;
          curQ.correctIndex = -1;
          curQ.answerSource = "unresolved";
          curQ.answerUnverified = true;
        }

        if ((!curQ.hasExplicitAnswer || curQ.answerSource === "style_emphasis") && curQNumber > 0 && answerKeyMap[curQNumber] !== undefined) {
          curQ.correctIndex = answerKeyMap[curQNumber];
          curQ.hasExplicitAnswer = true;
          curQ.answerSource = "key_section";
          curQ.answerUnverified = false;
        }

        const validIdx = Number.isInteger(curQ.correctIndex) && curQ.correctIndex >= 0 && curQ.correctIndex <= 3;
        if (!curQ.hasExplicitAnswer || !validIdx) {
          curQ.correctIndex = -1;
          curQ.answerUnverified = true;
          curQ.answerSource = "unresolved";
        } else {
          curQ.answerUnverified = false;
        }

        delete curQ.hasExplicitAnswer;
        delete curQ.hasExplicitAnsLine;
        delete curQ.styleEmphCount;
        delete curQ.explicitMarkCount;
        parsedQuestions.push(curQ);
      }
      curQ = null;
    }

    function createEmptyQ(questionText) {
      return {
        id: `imp-txt-${stamp}-${parsedQuestions.length + 1}`,
        category: "kien_thuc",
        categoryLabel: defaultCategoryLabel,
        question: stripMarkerTokens(questionText),
        options: [],
        correctIndex: -1,
        answerUnverified: true,
        answerSource: "unresolved",
        hasExplicitAnswer: false,
        hasExplicitAnsLine: false,
        styleEmphCount: 0,
        explicitMarkCount: 0,
        explanation: ""
      };
    }

    lines.forEach(line => {
      if (/^(?:BẢNG\s+ĐÁP\s+ÁN|ĐÁP\s+ÁN\s+THAM\s+KHẢO|PHẦN\s+ĐÁP\s+ÁN|ĐÁP\s*ÁN\s+CHI\s+TIẾT)$/i.test(line)) {
        pushCurQ();
        return;
      }

      const qMatch = line.match(/^(?:#+\s*)?\**(?:Câu(?:\s+hỏi|\s+số)?\s*(\d+)|Question\s*(\d+)|Q(\d+)|(\d{1,3}))\**\s*[.:)\-/]\s*(.+)$/i);
      const qHeaderOnlyMatch = !qMatch && line.match(/^(?:#+\s*)?\**(?:Câu(?:\s+hỏi|\s+số)?\s*(\d+)|Question\s*(\d+))\**\s*[.:)\-]?$/i);
      const optMatch = line.match(/^[-*•]?\s*(\*)?\s*\**\[?([A-D])\]?[.:)\-]\**\s*(.+)$/i);
      const ansMatch = line.match(/^(?:👉\s*|✓\s*)?\**(?:Đáp\s*án(?:\s*(?:đúng|chuẩn))?|Đ\/A|ĐA|Kết\s*quả|KQ|Đáp\s*số|Correct(?:\s+answer)?|Answer)\**\s*(?:là\s*)?(?:[:\-=.]\s*|\s+(?=(?:(?:đáp\s*án|phương\s*án|câu|lựa\s*chọn)?\s*[\[(]?[A-D1-4][\]).:\s]*$)))+\**(.+)$/i);
      const expMatch = line.match(/^(?:💡\s*)?\**(?:Giải\s*thích|Ý\s*nghĩa|Gợi\s*ý(?:\s*tư\s*vấn)?|Hướng\s*dẫn|Explanation)\**\s*[:\-=]\s*(.+)$/i);

      if (qMatch && (!curQ || curQ.options.filter(Boolean).length >= 2 || /^(?:Câu|Question|Q)/i.test(line))) {
        pushCurQ();
        curQNumber = Number(qMatch[1] || qMatch[2] || qMatch[3] || qMatch[4] || (parsedQuestions.length + 1));
        curQ = createEmptyQ(qMatch[5].trim());
      } else if (qHeaderOnlyMatch && (!curQ || curQ.options.filter(Boolean).length >= 2)) {
        pushCurQ();
        curQNumber = Number(qHeaderOnlyMatch[1] || qHeaderOnlyMatch[2] || (parsedQuestions.length + 1));
        curQ = createEmptyQ("");
      } else if (optMatch) {
        if (!curQ) {
          curQNumber = parsedQuestions.length + 1;
          curQ = createEmptyQ(`Câu hỏi ${curQNumber}`);
        }
        const hasStarPrefix = Boolean(optMatch[1]);
        const letter = optMatch[2].toUpperCase();
        const idx = letter.charCodeAt(0) - 65;
        let optContent = optMatch[3].trim();
        const hasStyleToken = optContent.includes(STYLE_EMPH_TOKEN);
        const hasExplicitTextMark = hasStarPrefix || /\(Đáp án đúng\)|\(Đúng\)|[✓✔☑]|\*$/i.test(optContent.replace(/__STYLE_EMPH__/g, "").trim());

        if (hasStyleToken) curQ.styleEmphCount += 1;
        if (hasExplicitTextMark) curQ.explicitMarkCount += 1;

        if ((hasExplicitTextMark || hasStyleToken) && !curQ.hasExplicitAnsLine) {
          curQ.correctIndex = idx;
          curQ.hasExplicitAnswer = true;
          curQ.answerUnverified = false;
          curQ.answerSource = hasExplicitTextMark ? "explicit_mark" : "style_emphasis";
        }
        optContent = stripMarkerTokens(optContent);
        curQ.options[idx] = optContent;
      } else if (ansMatch && curQ) {
        const parsedAnsIdx = parseAnswerLetterToIdx(ansMatch[1], curQ.options);
        if (parsedAnsIdx !== -1) {
          curQ.correctIndex = parsedAnsIdx;
          curQ.hasExplicitAnswer = true;
          curQ.hasExplicitAnsLine = true;
          curQ.answerUnverified = false;
          curQ.answerSource = "line";
        }
      } else if (expMatch && curQ) {
        curQ.explanation = stripMarkerTokens(expMatch[1]);
      } else if (curQ && curQ.question && (/\?$|:$/.test(curQ.question) || curQ.options.length > 0) && curQ.options.filter(Boolean).length < 4) {
        const nextOptIdx = curQ.options.filter(Boolean).length;
        let optContent = line.trim();
        const hasStyleToken = optContent.includes(STYLE_EMPH_TOKEN);
        const hasExplicitTextMark = /\(Đáp án đúng\)|\(Đúng\)|^\*|[✓✔☑]|\*$/i.test(optContent.replace(/__STYLE_EMPH__/g, "").trim());
        if (hasStyleToken) curQ.styleEmphCount += 1;
        if (hasExplicitTextMark) curQ.explicitMarkCount += 1;
        if ((hasExplicitTextMark || hasStyleToken) && !curQ.hasExplicitAnsLine) {
          curQ.correctIndex = nextOptIdx;
          curQ.hasExplicitAnswer = true;
          curQ.answerUnverified = false;
          curQ.answerSource = hasExplicitTextMark ? "explicit_mark" : "style_emphasis";
        }
        optContent = stripMarkerTokens(optContent);
        curQ.options[nextOptIdx] = optContent;
      } else if (curQ && curQ.options.filter(Boolean).length === 0) {
        curQ.question = stripMarkerTokens((curQ.question ? curQ.question + "\n" : "") + line);
      } else if (!curQ && line.length > 10 && !/^(?:ĐÁP\s*ÁN|BÀI\s*KIỂM\s*TRA|ĐỀ\s*THI)/i.test(line)) {
        curQNumber = parsedQuestions.length + 1;
        curQ = createEmptyQ(line);
      }
    });
    pushCurQ();

    return parsedQuestions;
  }

  function auditQuestionBank(questions, opts = {}) {
    const list = Array.isArray(questions) ? questions : [];
    const skewMinQuestions = Number(opts.skewMinQuestions || 6);
    const skewRatioThreshold = Number(opts.skewRatioThreshold || 0.6);

    const distribution = [0, 0, 0, 0];
    const sourceCounts = {
      col: 0,
      line: 0,
      key_section: 0,
      explicit_mark: 0,
      style_emphasis: 0,
      json: 0,
      manual: 0,
      unresolved: 0
    };

    const unverifiedNums = [];
    const missingOptsNums = [];
    const styleEmphasisNums = [];
    const badNumSet = new Set();
    let missingExpCount = 0;

    list.forEach((q, idx) => {
      const qNum = idx + 1;
      const optCount = q && Array.isArray(q.options)
        ? q.options.filter(o => String(o || "").trim().length > 0).length
        : 0;
      const validAns = hasValidCorrectIndex(q);

      if (!validAns) {
        unverifiedNums.push(qNum);
        badNumSet.add(qNum);
      } else {
        distribution[Number(q.correctIndex)] += 1;
      }

      if (optCount < 4) {
        missingOptsNums.push(qNum);
        badNumSet.add(qNum);
      }

      if (!q || !String(q.explanation || "").trim()) {
        missingExpCount += 1;
      }

      const src = !validAns ? "unresolved" : (q.answerSource || "manual");
      if (sourceCounts[src] !== undefined) {
        sourceCounts[src] += 1;
      }
      if (src === "style_emphasis") {
        styleEmphasisNums.push(qNum);
      }
    });

    const validAnswerCount = list.length - unverifiedNums.length;
    let maxIdx = 0;
    for (let i = 1; i < 4; i++) {
      if (distribution[i] > distribution[maxIdx]) maxIdx = i;
    }
    const maxCount = distribution[maxIdx];
    const skewedRatio = validAnswerCount > 0 ? maxCount / validAnswerCount : 0;
    const skewedLetter =
      validAnswerCount >= skewMinQuestions && skewedRatio >= skewRatioThreshold
        ? ANSWER_LETTERS[maxIdx]
        : null;

    return {
      total: list.length,
      validAnswerCount,
      unverifiedCount: unverifiedNums.length,
      unverifiedNums,
      missingOptsCount: missingOptsNums.length,
      missingOptsNums,
      badCount: badNumSet.size,
      badNums: Array.from(badNumSet).sort((a, b) => a - b),
      missingExpCount,
      styleEmphasisCount: styleEmphasisNums.length,
      styleEmphasisNums,
      distribution,
      sourceCounts,
      skewedLetter,
      skewedRatio
    };
  }

  function regradeProgressRecordForModule(prog, mod, defaultPassThreshold = 80, thresholdOptions = null) {
    if (!prog || !mod || prog.moduleId !== mod.id) return false;
    if (!Array.isArray(prog.attempts) || prog.attempts.length === 0) return false;
    const qs = Array.isArray(mod.questions) ? mod.questions : [];

    const thr = Number(mod.passThreshold || defaultPassThreshold || 80);
    const opts = thresholdOptions && typeof thresholdOptions === "object" ? thresholdOptions : {};
    const effFromStr = (mod && mod.thresholdEffectiveFrom) || opts.effectiveFrom || "";
    const effFromMs = effFromStr ? Date.parse(effFromStr) : NaN;
    const priorThr = Number((mod && mod.priorPassThreshold) || opts.priorPassThreshold || 80);
    let changed = false;

    prog.attempts.forEach(att => {
      if (!att) return;
      let attThr = thr;
      if (att.passThreshold !== undefined && att.passThreshold !== null && !Number.isNaN(Number(att.passThreshold))) {
        attThr = Math.min(thr, Number(att.passThreshold));
      } else if (!Number.isNaN(effFromMs) && att.timestamp) {
        const attMs = Date.parse(att.timestamp);
        if (!Number.isNaN(attMs) && attMs < effFromMs) {
          attThr = Math.min(thr, priorThr);
        }
      }

      const ans = att.answers && typeof att.answers === "object" ? att.answers : null;
      const matchedCount = (qs.length > 0 && ans) ? qs.filter(q => ans[q.id] !== undefined).length : 0;

      if (qs.length > 0 && matchedCount >= Math.max(1, Math.ceil(qs.length * 0.5))) {
        const correctCount = qs.filter(
          q => hasValidCorrectIndex(q) && Number(ans[q.id]) === Number(q.correctIndex)
        ).length;
        const newScore = Math.round((correctCount * 100) / qs.length);
        const newPassed = newScore >= attThr;

        if (
          Number(att.score) !== newScore ||
          Number(att.correctCount) !== correctCount ||
          Number(att.totalCount) !== qs.length ||
          Boolean(att.passed) !== newPassed
        ) {
          att.correctCount = correctCount;
          att.totalCount = qs.length;
          att.score = newScore;
          att.passed = newPassed;
          changed = true;
        }
      } else {
        const newPassed = Number(att.score || 0) >= attThr;
        if (Boolean(att.passed) !== newPassed) {
          att.passed = newPassed;
          changed = true;
        }
      }
    });

    const newBestScore = prog.attempts.reduce((mx, a) => Math.max(mx, Number((a && a.score) || 0)), 0);
    const newProgPassed = prog.attempts.some(a => Boolean(a && a.passed));
    if (Number(prog.bestScore || 0) !== newBestScore || Boolean(prog.passed) !== newProgPassed) {
      changed = true;
    }

    if (changed) {
      const nowIso = new Date().toISOString();
      prog.bestScore = newBestScore;
      prog.passed = newProgPassed;
      prog.updatedAt = nowIso;
      prog.regradedAt = nowIso;
    }
    return changed;
  }

  const CORE_FOUNDATION_IDS = new Set([
    "mod-01-tong-quan",
    "mod-02-nen-tang-sp",
    "mod-03-10-bai-mau",
    "mod-04-lo-trinh-72-tiet"
  ]);

  const SIDEBAR_GROUP_DEFS = [
    { key: "foundation", label: "Phần 1 · Nền tảng & Sản phẩm", shortLabel: "Nền tảng" },
    { key: "khoi_be", label: "Phần 2 · Khối Mẫu giáo Bé (3–4 tuổi)", shortLabel: "Khối Bé" },
    { key: "khoi_nho", label: "Phần 3 · Khối Mẫu giáo Nhỡ (4–5 tuổi)", shortLabel: "Khối Nhỡ" },
    { key: "khoi_lon", label: "Phần 4 · Khối Mẫu giáo Lớn (5–6 tuổi)", shortLabel: "Khối Lớn" },
    { key: "other", label: "Chuyên đề mở rộng", shortLabel: "Mở rộng" },
    { key: "drafts", label: "Bản nháp chưa duyệt (NHÁP)", shortLabel: "Bản nháp" }
  ];

  const VALID_SIDEBAR_GROUPS = new Set(["foundation", "khoi_be", "khoi_nho", "khoi_lon", "other"]);

  /** Detect preschool age group key from module title/category text. */
  function detectSidebarGroupFromText(text) {
    const s = normalizeUnicodeText(text).toLowerCase();
    if (/(?:mẫu\s*giáo\s*bé|khối\s*bé|bài\s*bé|3\s*[-–]\s*4\s*tuổi)/i.test(s)) return "khoi_be";
    if (/(?:mẫu\s*giáo\s*nhỡ|khối\s*nhỡ|bài\s*nhỡ|4\s*[-–]\s*5\s*tuổi)/i.test(s)) return "khoi_nho";
    if (/(?:mẫu\s*giáo\s*lớn|khối\s*lớn|bài\s*lớn|5\s*[-–]\s*6\s*tuổi)/i.test(s)) return "khoi_lon";
    if (/(?:nền\s*tảng|định\s*vị\s*sản\s*phẩm|72\s*tiết\s*×\s*3\s*khối)/i.test(s)) return "foundation";
    return "other";
  }

  /** Resolve sidebar group for a module; uploader drafts can be separated cleanly. */
  function resolveModuleSidebarGroup(mod, opts = {}) {
    if (!mod || typeof mod !== "object") return "other";
    if (opts.separateDrafts && mod.status !== "published") return "drafts";
    if (CORE_FOUNDATION_IDS.has(mod.id)) return "foundation";
    const explicit = String(mod.sidebarGroup || "").trim();
    if (VALID_SIDEBAR_GROUPS.has(explicit)) return explicit;
    return detectSidebarGroupFromText(`${mod.title || ""} ${mod.category || ""}`);
  }

  /** Extract lesson number for natural ordering inside a preschool block (e.g. Bé 38 -> 38). */
  function extractLessonSequenceNum(mod) {
    const title = normalizeUnicodeText((mod && mod.title) || "");
    const baiMatch = title.match(/(?:bài(?:\s+học)?(?:\s+(?:bé|nhỡ|lớn|mẫu))?)\s*(\d{1,3})/i);
    if (baiMatch) return Number(baiMatch[1]);
    const tietMatch = title.match(/tiết\s*(\d{1,3})/i);
    if (tietMatch) return Number(tietMatch[1]);
    return 999999;
  }

  function extractHpCodeNum(code) {
    const m = String(code || "").trim().toUpperCase().match(/^HP\s*0*(\d+)$/i) || String(code || "").match(/(\d+)/);
    return m ? Number(m[1]) : 999999;
  }

  function formatHpCode(num) {
    const n = Math.max(1, Number(num) || 1);
    return n < 10 ? `HP0${n}` : `HP${n}`;
  }

  /** Compute next official HPxx code solely from published modules visible to Sales. */
  function computeNextPublishedModuleCode(modulesList) {
    const list = Array.isArray(modulesList) ? modulesList : [];
    let maxNum = 0;
    list.forEach(m => {
      if (!m || m.status !== "published") return;
      const n = extractHpCodeNum(m.code);
      if (n < 999999 && n > maxNum) maxNum = n;
    });
    return formatHpCode(maxNum + 1);
  }

  /** Group and sort modules for sidebar display (foundation -> Bé -> Nhỡ -> Lớn -> other -> drafts). */
  function groupModulesForSidebar(modulesList, opts = {}) {
    const list = Array.isArray(modulesList) ? modulesList : [];
    const separateDrafts = Boolean(opts.separateDrafts);
    const buckets = new Map();
    SIDEBAR_GROUP_DEFS.forEach(g => buckets.set(g.key, []));

    list.forEach(m => {
      const gk = resolveModuleSidebarGroup(m, { separateDrafts });
      if (!buckets.has(gk)) buckets.set(gk, []);
      buckets.get(gk).push(m);
    });

    const result = [];
    SIDEBAR_GROUP_DEFS.forEach(def => {
      const items = buckets.get(def.key) || [];
      if (items.length === 0) return;
      items.sort((a, b) => {
        if (def.key === "drafts") {
          const ta = Date.parse((a && a.updatedAt) || "") || 0;
          const tb = Date.parse((b && b.updatedAt) || "") || 0;
          if (tb !== ta) return tb - ta;
        }
        if (def.key === "khoi_be" || def.key === "khoi_nho" || def.key === "khoi_lon") {
          const la = extractLessonSequenceNum(a);
          const lb = extractLessonSequenceNum(b);
          if (la !== lb) return la - lb;
        }
        const ca = extractHpCodeNum(a && a.code);
        const cb = extractHpCodeNum(b && b.code);
        if (ca !== cb) return ca - cb;
        return String((a && a.title) || "").localeCompare(String((b && b.title) || ""), "vi");
      });
      result.push({
        key: def.key,
        label: def.label,
        shortLabel: def.shortLabel,
        items
      });
    });
    return result;
  }

  return {
    STYLE_EMPH_TOKEN,
    ANSWER_LETTERS,
    SIDEBAR_GROUP_DEFS,
    normalizeUnicodeText,
    colRefToIdx,
    extractXlsxEmphMapFromXmlStrings,
    getAnswerSourceLabel,
    hasValidCorrectIndex,
    shouldMarkDocxParagraphCorrect,
    parseAnswerLetterToIdx,
    parseImportedQuizTextOrTables,
    auditQuestionBank,
    regradeProgressRecordForModule,
    detectSidebarGroupFromText,
    resolveModuleSidebarGroup,
    extractLessonSequenceNum,
    formatHpCode,
    computeNextPublishedModuleCode,
    groupModulesForSidebar
  };
}));
