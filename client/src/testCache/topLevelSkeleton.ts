type TokenKind =
  | "word"
  | "punct"
  | "string"
  | "template"
  | "regex"
  | "number"
  | "comment"
  | "ws";

type Token = {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
  line: number;
};

type MaskSpan = {
  start: number;
  end: number;
  replacement: string;
};

const regexPrecedingKeywords = new Set([
  "return",
  "case",
  "throw",
  "delete",
  "void",
  "typeof",
  "yield",
  "await",
  "in",
  "instanceof",
  "of",
  "new",
  "else",
  "do",
  "export",
  "default",
]);

const regexPrecedingPunct = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "?",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "&=",
  "|=",
  "^=",
  "=>",
  "!",
  "~",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "&",
  "|",
  "^",
  "&&",
  "||",
  "??",
  "==",
  "!=",
  "===",
  "!==",
  "<",
  "<=",
  ">",
  ">=",
  "<<",
  ">>",
  ">>>",
  "...",
]);

const nonMethodKeywords = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "with",
  "return",
  "throw",
  "else",
  "do",
  "try",
  "finally",
  "static",
  "super",
  "function",
  "class",
  "import",
  "export",
  "new",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
]);

const continuationFollowers = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "&&",
  "||",
  "??",
  "?",
  ":",
  ".",
  "?.",
  "[",
  "(",
  "===",
  "!==",
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  ">>>",
  "in",
  "instanceof",
  "as",
  "satisfies",
  ",",
  ";",
  "=",
  "=>",
]);

const continuationTokens = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "&&",
  "||",
  "??",
  "?",
  ":",
  ".",
  "?.",
  "=",
  "=>",
  ",",
  "(",
  "[",
  "{",
  "!",
  "~",
  "&",
  "|",
  "^",
  "<",
  ">",
  "===",
  "!==",
  "==",
  "!=",
  "<=",
  ">=",
  "in",
  "instanceof",
  "typeof",
  "void",
  "await",
  "new",
  "return",
  "as",
  "satisfies",
  "extends",
]);

const valueArrowPrecedingPunct = new Set([
  "=",
  "(",
  ",",
  "[",
  "?",
  "=>",
  "??",
  "||",
  "&&",
  "!",
]);

const valueArrowPrecedingWords = new Set([
  "return",
  "default",
  "case",
  "throw",
  "yield",
  "await",
]);

const typeContextKeywords = new Set(["type", "interface"]);

const invocationFollowers = new Set(["(", ".", "[", "?."]);

const isWordStart = (ch: string) =>
  (ch >= "a" && ch <= "z") ||
  (ch >= "A" && ch <= "Z") ||
  ch === "_" ||
  ch === "$";

const isWordPart = (ch: string) => isWordStart(ch) || (ch >= "0" && ch <= "9");

const isDigit = (ch: string) => ch >= "0" && ch <= "9";

const canPrecedeRegex = (prev: Token | undefined): boolean => {
  if (!prev) return true;
  if (prev.kind === "word") return regexPrecedingKeywords.has(prev.text);
  if (prev.kind === "punct") return regexPrecedingPunct.has(prev.text);
  return false;
};

const multiCharPuncts = [
  ">>>=",
  "===",
  "!==",
  ">>>",
  "<<=",
  ">>=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "...",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "++",
  "--",
  "**",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
];

const tokenize = (source: string): Token[] | null => {
  const tokens: Token[] = [];
  const len = source.length;
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;
  let i = 0;
  let line = 1;
  let lastSig: Token | undefined = undefined;

  const pushToken = (
    kind: TokenKind,
    start: number,
    end: number,
    ln: number,
  ) => {
    const tok: Token = {
      kind,
      text: source.slice(start, end),
      start,
      end,
      line: ln,
    };
    tokens.push(tok);
    if (kind !== "ws" && kind !== "comment") {
      lastSig = tok;
    }
  };

  const scanTemplateChunk = (startIdx: number, startLine: number): boolean => {
    let j = startIdx + 1;
    let curLine = startLine;
    while (j < len) {
      const ch = source[j];
      if (ch === "\\") {
        if (j + 1 >= len) return false;
        if (source[j + 1] === "\n") curLine += 1;
        j += 2;
        continue;
      }
      if (ch === "`") {
        pushToken("template", startIdx, j + 1, startLine);
        i = j + 1;
        line = curLine;
        return true;
      }
      if (ch === "$" && source[j + 1] === "{") {
        pushToken("template", startIdx, j + 2, startLine);
        braceDepth += 1;
        templateBraceDepths.push(braceDepth);
        i = j + 2;
        line = curLine;
        return true;
      }
      if (ch === "\n") curLine += 1;
      j += 1;
    }
    return false;
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1] ?? "";

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      const start = i;
      const startLine = line;
      while (
        i < len &&
        (source[i] === " " ||
          source[i] === "\t" ||
          source[i] === "\r" ||
          source[i] === "\n")
      ) {
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      pushToken("ws", start, i, startLine);
      continue;
    }

    if (ch === "/" && next === "/") {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      pushToken("comment", start, i, startLine);
      continue;
    }

    if (ch === "/" && next === "*") {
      const start = i;
      const startLine = line;
      i += 2;
      let closed = false;
      while (i + 1 < len) {
        if (source[i] === "*" && source[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      if (!closed) return null;
      pushToken("comment", start, i, startLine);
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      const startLine = line;
      i += 1;
      let closed = false;
      while (i < len) {
        const c = source[i];
        if (c === "\\") {
          if (i + 1 >= len) return null;
          if (source[i + 1] === "\n") line += 1;
          i += 2;
          continue;
        }
        if (c === "\n") return null;
        if (c === quote) {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return null;
      pushToken("string", start, i, startLine);
      continue;
    }

    if (ch === "`") {
      if (!scanTemplateChunk(i, line)) return null;
      continue;
    }

    if (
      ch === "}" &&
      templateBraceDepths.length > 0 &&
      templateBraceDepths[templateBraceDepths.length - 1] === braceDepth
    ) {
      templateBraceDepths.pop();
      braceDepth -= 1;
      if (!scanTemplateChunk(i, line)) return null;
      continue;
    }

    if (ch === "/" && canPrecedeRegex(lastSig)) {
      const start = i;
      const startLine = line;
      i += 1;
      let inClass = false;
      let closed = false;
      while (i < len) {
        const c = source[i];
        if (c === "\\") {
          if (i + 1 >= len) return null;
          i += 2;
          continue;
        }
        if (c === "\n") return null;
        if (c === "[") {
          inClass = true;
        } else if (c === "]") {
          inClass = false;
        } else if (c === "/" && !inClass) {
          i += 1;
          while (i < len && isWordStart(source[i])) i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return null;
      pushToken("regex", start, i, startLine);
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(next))) {
      const start = i;
      const startLine = line;
      while (
        i < len &&
        (isWordPart(source[i]) ||
          source[i] === "." ||
          ((source[i] === "+" || source[i] === "-") &&
            (source[i - 1] === "e" || source[i - 1] === "E")))
      ) {
        i += 1;
      }
      pushToken("number", start, i, startLine);
      continue;
    }

    if (isWordStart(ch)) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < len && isWordPart(source[i])) i += 1;
      pushToken("word", start, i, startLine);
      continue;
    }

    const matchedMulti = multiCharPuncts.find((op) => source.startsWith(op, i));
    if (matchedMulti) {
      pushToken("punct", i, i + matchedMulti.length, line);
      i += matchedMulti.length;
      continue;
    }

    if (ch === "{") braceDepth += 1;
    if (ch === "}") {
      braceDepth -= 1;
      if (braceDepth < 0) return null;
    }
    pushToken("punct", i, i + 1, line);
    i += 1;
  }

  if (braceDepth !== 0 || templateBraceDepths.length !== 0) return null;
  return tokens;
};

type DelimiterInfo = {
  matchClose: Map<number, number>;
  matchOpen: Map<number, number>;
  depths: number[];
  enclosingOpen: number[];
};

const computeDelimiters = (sig: ReadonlyArray<Token>): DelimiterInfo | null => {
  const matchClose = new Map<number, number>();
  const matchOpen = new Map<number, number>();
  const depths: number[] = new Array(sig.length).fill(0);
  const enclosingOpen: number[] = new Array(sig.length).fill(-1);
  const stack: Array<{ idx: number; ch: string }> = [];

  for (let i = 0; i < sig.length; i += 1) {
    const tok = sig[i];
    depths[i] = stack.length;
    enclosingOpen[i] = stack.length > 0 ? stack[stack.length - 1].idx : -1;

    if (
      tok.kind === "punct" &&
      (tok.text === "(" || tok.text === "[" || tok.text === "{")
    ) {
      stack.push({ idx: i, ch: tok.text });
    } else if (
      tok.kind === "punct" &&
      (tok.text === ")" || tok.text === "]" || tok.text === "}")
    ) {
      const top = stack.pop();
      if (!top) return null;
      const expected = top.ch === "(" ? ")" : top.ch === "[" ? "]" : "}";
      if (tok.text !== expected) return null;
      matchClose.set(top.idx, i);
      matchOpen.set(i, top.idx);
      depths[i] = stack.length;
      enclosingOpen[i] = stack.length > 0 ? stack[stack.length - 1].idx : -1;
    }
  }

  if (stack.length !== 0) return null;
  return { matchClose, matchOpen, depths, enclosingOpen };
};

const skipAngleGenerics = (
  sig: ReadonlyArray<Token>,
  startIdx: number,
  delims: DelimiterInfo,
): number => {
  if (sig[startIdx]?.text !== "<") return startIdx;
  let angleDepth = 0;
  let idx = startIdx;
  while (idx < sig.length) {
    const t = sig[idx];
    if (
      t.kind === "punct" &&
      (t.text === "(" || t.text === "[" || t.text === "{")
    ) {
      const close = delims.matchClose.get(idx);
      if (close === undefined) return startIdx;
      idx = close + 1;
      continue;
    }
    if (t.text === "<") {
      angleDepth += 1;
    } else if (t.text === ">") {
      angleDepth -= 1;
      if (angleDepth === 0) return idx + 1;
    } else if (t.text === ">>") {
      angleDepth -= 2;
      if (angleDepth <= 0) return idx + 1;
    } else if (t.text === ";") {
      return startIdx;
    }
    idx += 1;
  }
  return startIdx;
};

const skipTypeAnnotation = (
  sig: ReadonlyArray<Token>,
  colonIdx: number,
  stopTokens: ReadonlySet<string>,
  delims: DelimiterInfo,
): number => {
  if (sig[colonIdx]?.text !== ":") return colonIdx;
  let idx = colonIdx + 1;
  let angleDepth = 0;
  while (idx < sig.length) {
    const t = sig[idx];
    if (angleDepth === 0 && t.kind === "punct" && stopTokens.has(t.text)) {
      return idx;
    }
    if (
      t.kind === "punct" &&
      (t.text === "(" || t.text === "[" || t.text === "{")
    ) {
      const close = delims.matchClose.get(idx);
      if (close === undefined) return idx;
      idx = close + 1;
      continue;
    }
    if (t.text === "<") {
      angleDepth += 1;
    } else if (t.text === ">") {
      if (angleDepth > 0) angleDepth -= 1;
    } else if (t.text === ">>") {
      angleDepth = Math.max(0, angleDepth - 2);
    } else if (t.text === ";" || t.text === "}") {
      return idx;
    }
    idx += 1;
  }
  return idx;
};

const isImmediatelyInvoked = (
  sig: ReadonlyArray<Token>,
  bodyCloseIdx: number,
  exprStartIdx: number,
  delims: DelimiterInfo,
): boolean => {
  const after = sig[bodyCloseIdx + 1];
  if (
    after &&
    (invocationFollowers.has(after.text) || after.kind === "template")
  ) {
    return true;
  }
  const before = sig[exprStartIdx - 1];
  if (before && before.text === "(") {
    const outerClose = delims.matchClose.get(exprStartIdx - 1);
    if (outerClose !== undefined) {
      const afterOuter = sig[outerClose + 1];
      if (
        afterOuter &&
        (invocationFollowers.has(afterOuter.text) ||
          afterOuter.kind === "template")
      ) {
        return true;
      }
    }
  }
  return false;
};

const tryMatchArrowAt = (
  sig: ReadonlyArray<Token>,
  startIdx: number,
  delims: DelimiterInfo,
): { arrowIdx: number } | null => {
  let idx = startIdx;
  if (sig[idx]?.kind === "word" && sig[idx].text === "async") {
    idx += 1;
  }
  if (sig[idx]?.text === "<") {
    const afterGen = skipAngleGenerics(sig, idx, delims);
    if (afterGen === idx) return null;
    idx = afterGen;
  }
  if (sig[idx]?.text === "(") {
    const closeParen = delims.matchClose.get(idx);
    if (closeParen === undefined) return null;
    idx = closeParen + 1;
    if (sig[idx]?.text === ":") {
      idx = skipTypeAnnotation(sig, idx, new Set(["=>", ";"]), delims);
    }
    if (sig[idx]?.text === "=>") {
      return { arrowIdx: idx };
    }
    return null;
  }
  if (sig[idx]?.kind === "word" && sig[idx + 1]?.text === "=>") {
    return { arrowIdx: idx + 1 };
  }
  return null;
};

const findExpressionEndAtDepth = (
  sig: ReadonlyArray<Token>,
  startIdx: number,
  targetDepth: number,
  delims: DelimiterInfo,
): number => {
  let idx = startIdx;
  while (idx < sig.length) {
    const tok = sig[idx];
    const d = delims.depths[idx];
    if (d < targetDepth) return idx;
    if (d === targetDepth) {
      if (tok.text === ";" || tok.text === ",") return idx;
      if (
        idx > startIdx &&
        tok.line > sig[idx - 1].line &&
        !continuationTokens.has(sig[idx - 1].text) &&
        !continuationFollowers.has(tok.text) &&
        tok.kind !== "template"
      ) {
        return idx;
      }
    }
    if (
      tok.kind === "punct" &&
      (tok.text === "(" || tok.text === "[" || tok.text === "{")
    ) {
      const close = delims.matchClose.get(idx);
      if (close === undefined) return sig.length;
      idx = close + 1;
      continue;
    }
    idx += 1;
  }
  return sig.length;
};

const isInsideTypeDeclAtTopLevel = (
  sig: ReadonlyArray<Token>,
  idx: number,
  delims: DelimiterInfo,
): boolean => {
  let scan = idx;
  while (scan > 0) {
    const d = delims.depths[scan];
    if (d === 0) {
      const t = sig[scan];
      if (t.text === ";") return false;
      if (t.kind === "word" && typeContextKeywords.has(t.text)) {
        const prev = sig[scan - 1];
        if (
          !prev ||
          prev.text === ";" ||
          prev.text === "export" ||
          prev.text === "}" ||
          prev.line < t.line
        ) {
          return true;
        }
      }
      if (
        t.kind === "word" &&
        (t.text === "const" ||
          t.text === "let" ||
          t.text === "var" ||
          t.text === "function" ||
          t.text === "class" ||
          t.text === "import")
      ) {
        return false;
      }
    }
    scan -= 1;
  }
  return false;
};

const isObjectLiteralPropertyColon = (
  sig: ReadonlyArray<Token>,
  colonIdx: number,
  delims: DelimiterInfo,
): boolean => {
  const enc = delims.enclosingOpen[colonIdx];
  if (enc < 0 || sig[enc]?.text !== "{") return false;
  if (isInsideTypeDeclAtTopLevel(sig, enc, delims)) return false;
  const beforeBrace = sig[enc - 1];
  if (!beforeBrace) return false;
  return (
    beforeBrace.text === "=" ||
    beforeBrace.text === "(" ||
    beforeBrace.text === "[" ||
    beforeBrace.text === "," ||
    beforeBrace.text === ":" ||
    beforeBrace.text === "?" ||
    beforeBrace.text === "return" ||
    beforeBrace.text === "=>" ||
    beforeBrace.text === "default"
  );
};

const collectMaskSpans = (
  sig: ReadonlyArray<Token>,
  delims: DelimiterInfo,
): MaskSpan[] => {
  const spans: MaskSpan[] = [];
  let i = 0;

  while (i < sig.length) {
    const tok = sig[i];

    // Skip top-level `type` / `interface` declarations completely
    if (
      delims.depths[i] === 0 &&
      tok.kind === "word" &&
      typeContextKeywords.has(tok.text)
    ) {
      const prev = sig[i - 1];
      const startsStmt = !prev ||
        prev.text === ";" ||
        prev.text === "export" ||
        prev.text === "}" ||
        prev.line < tok.line;
      if (startsStmt) {
        if (tok.text === "interface") {
          let k = i + 1;
          while (k < sig.length && sig[k].text !== "{") k += 1;
          const close = delims.matchClose.get(k);
          i = close !== undefined ? close + 1 : k + 1;
          continue;
        }
        const endIdx = findExpressionEndAtDepth(sig, i + 1, 0, delims);
        i = endIdx + (sig[endIdx]?.text === ";" ? 1 : 0);
        continue;
      }
    }

    // Rule 1: `function` declaration or expression
    if (tok.kind === "word" && tok.text === "function") {
      const exprStart = sig[i - 1]?.text === "async" ? i - 1 : i;
      let k = i + 1;
      if (sig[k]?.text === "*") k += 1;
      if (sig[k]?.kind === "word") k += 1;
      if (sig[k]?.text === "<") k = skipAngleGenerics(sig, k, delims);
      if (sig[k]?.text === "(") {
        const closeParen = delims.matchClose.get(k);
        if (closeParen !== undefined) {
          let afterParams = closeParen + 1;
          if (sig[afterParams]?.text === ":") {
            afterParams = skipTypeAnnotation(
              sig,
              afterParams,
              new Set(["{", ";"]),
              delims,
            );
          }
          if (sig[afterParams]?.text === "{") {
            const bodyClose = delims.matchClose.get(afterParams);
            if (
              bodyClose !== undefined &&
              !isImmediatelyInvoked(sig, bodyClose, exprStart, delims)
            ) {
              spans.push({
                start: sig[afterParams].end,
                end: sig[bodyClose].start,
                replacement: "/*fn*/",
              });
              i = bodyClose + 1;
              continue;
            }
          }
        }
      }
    }

    // Rule 3: Top-level variable declarators with arrow function initializers
    if (
      delims.depths[i] === 0 &&
      tok.kind === "word" &&
      (tok.text === "const" || tok.text === "let" || tok.text === "var")
    ) {
      let k = i + 1;
      if (sig[k]?.kind === "word") {
        k += 1;
        if (sig[k]?.text === ":") {
          k = skipTypeAnnotation(sig, k, new Set(["=", ";"]), delims);
        }
        if (sig[k]?.text === "=") {
          const rhsStart = k + 1;
          const arrowMatch = tryMatchArrowAt(sig, rhsStart, delims);
          if (arrowMatch) {
            const { arrowIdx } = arrowMatch;
            if (sig[arrowIdx + 1]?.text === "{") {
              const bodyClose = delims.matchClose.get(arrowIdx + 1);
              if (
                bodyClose !== undefined &&
                !isImmediatelyInvoked(sig, bodyClose, rhsStart, delims)
              ) {
                spans.push({
                  start: sig[arrowIdx + 1].end,
                  end: sig[bodyClose].start,
                  replacement: "/*fn*/",
                });
                i = bodyClose + 1;
                continue;
              }
            } else {
              const endIdx = findExpressionEndAtDepth(
                sig,
                arrowIdx + 1,
                0,
                delims,
              );
              const endOffset = endIdx < sig.length
                ? sig[endIdx].start
                : sig[sig.length - 1].end;
              if (endOffset > sig[arrowIdx].end) {
                spans.push({
                  start: sig[arrowIdx].end,
                  end: endOffset,
                  replacement: " /*expr*/",
                });
                i = endIdx;
                continue;
              }
            }
          }
        }
      }
    }

    // Rule 2: Block-bodied arrow functions in value positions
    const prev = sig[i - 1];
    const startsValueArrow = !prev ||
      valueArrowPrecedingPunct.has(prev.text) ||
      (prev.kind === "word" && valueArrowPrecedingWords.has(prev.text)) ||
      (prev.text === ":" && isObjectLiteralPropertyColon(sig, i - 1, delims));

    if (startsValueArrow) {
      const arrowMatch = tryMatchArrowAt(sig, i, delims);
      if (arrowMatch) {
        const { arrowIdx } = arrowMatch;
        if (sig[arrowIdx + 1]?.text === "{") {
          const bodyClose = delims.matchClose.get(arrowIdx + 1);
          const afterClose = bodyClose !== undefined
            ? sig[bodyClose + 1]?.text
            : undefined;
          const looksLikeType = afterClose === "=" || afterClose === "|" ||
            afterClose === "&";
          if (
            bodyClose !== undefined &&
            !looksLikeType &&
            !isImmediatelyInvoked(sig, bodyClose, i, delims)
          ) {
            spans.push({
              start: sig[arrowIdx + 1].end,
              end: sig[bodyClose].start,
              replacement: "/*fn*/",
            });
            i = bodyClose + 1;
            continue;
          }
        }
      }
    }

    // Rule 4: Class/object methods `{ foo(a) { ... } }`
    if (
      delims.depths[i] >= 1 &&
      tok.kind === "word" &&
      !nonMethodKeywords.has(tok.text)
    ) {
      const enc = delims.enclosingOpen[i];
      if (
        enc >= 0 &&
        sig[enc]?.text === "{" &&
        !isInsideTypeDeclAtTopLevel(sig, enc, delims)
      ) {
        const prevText = sig[i - 1]?.text;
        const canStartMethod = prevText === "{" ||
          prevText === ";" ||
          prevText === "," ||
          prevText === "}" ||
          prevText === "async" ||
          prevText === "get" ||
          prevText === "set" ||
          prevText === "public" ||
          prevText === "private" ||
          prevText === "protected" ||
          prevText === "override" ||
          prevText === "static";
        if (canStartMethod) {
          let k = i + 1;
          if (sig[k]?.text === "<") k = skipAngleGenerics(sig, k, delims);
          if (sig[k]?.text === "(") {
            const closeParen = delims.matchClose.get(k);
            if (closeParen !== undefined) {
              let afterParams = closeParen + 1;
              if (sig[afterParams]?.text === ":") {
                afterParams = skipTypeAnnotation(
                  sig,
                  afterParams,
                  new Set(["{", ";"]),
                  delims,
                );
              }
              if (sig[afterParams]?.text === "{") {
                const bodyClose = delims.matchClose.get(afterParams);
                if (bodyClose !== undefined) {
                  spans.push({
                    start: sig[afterParams].end,
                    end: sig[bodyClose].start,
                    replacement: "/*method*/",
                  });
                  i = bodyClose + 1;
                  continue;
                }
              }
            }
          }
        }
      }
    }

    i += 1;
  }

  return spans;
};

const applyMaskSpans = (
  source: string,
  spans: ReadonlyArray<MaskSpan>,
): string => {
  if (spans.length === 0) return source;
  const parts: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor || span.end < span.start) return source;
    parts.push(source.slice(cursor, span.start));
    parts.push(span.replacement);
    cursor = span.end;
  }
  parts.push(source.slice(cursor));
  return parts.join("");
};

/**
 * Extracts a conservative top-level module skeleton from a TS/JS file by
 * replacing ONLY deferred function/arrow/method bodies with canonical markers
 * while preserving all imports, exports, top-level constants, schemas,
 * expressions, IIFEs, class static blocks, and function signatures.
 *
 * Fail-safe: any tokenization or delimiter anomaly falls back to the full
 * source string so cache invalidation remains sound.
 */
export const extractTopLevelSkeleton = (source: string): string => {
  const tokens = tokenize(source);
  if (!tokens) return source;
  const sig = tokens.filter((t) => t.kind !== "ws" && t.kind !== "comment");
  const delims = computeDelimiters(sig);
  if (!delims) return source;
  const spans = collectMaskSpans(sig, delims);
  return applyMaskSpans(source, spans);
};
