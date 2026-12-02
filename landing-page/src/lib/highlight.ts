export type TokenKind =
  | "plain"
  | "comment"
  | "string"
  | "number"
  | "keyword"
  | "boolean"
  | "function"
  | "property"
  | "operator"
  | "punctuation";

export interface CodeToken {
  kind: TokenKind;
  text: string;
}

const JS_KEYWORDS = new Set([
  "import",
  "from",
  "export",
  "default",
  "const",
  "let",
  "var",
  "async",
  "await",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "new",
  "try",
  "catch",
  "throw",
  "type",
  "interface",
]);

const PY_KEYWORDS = new Set([
  "import",
  "from",
  "as",
  "async",
  "await",
  "def",
  "return",
  "if",
  "else",
  "elif",
  "for",
  "in",
  "while",
  "with",
  "try",
  "except",
  "class",
  "pass",
  "and",
  "or",
  "not",
]);

const BASH_KEYWORDS = new Set([
  "curl",
  "sudo",
  "bash",
  "sh",
  "export",
  "cd",
  "npm",
  "npx",
  "pip",
  "deno",
  "rmmbr",
]);

const BOOLEANS = new Set(["true", "false", "null", "undefined", "True", "False", "None"]);

const TOKEN_PATTERNS: Record<string, RegExp> = {
  python:
    /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[A-Za-z_][\w.]*)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_]\w*\b(?=\s*\())|(\b[A-Za-z_]\w*\b)|(=>|==|!=|<=|>=|[=+\-*/|])|([()[\]{}.,:])/g,
  bash:
    /(#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(https?:\/\/[^\s|]+)|(--?[A-Za-z0-9-]+)|(\b[A-Za-z_][\w-]*\b)|([|&;><])/g,
  default:
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_$][\w$]*\b(?=\s*\())|(\b[A-Za-z_$][\w$]*\b(?=\s*:))|(\b[A-Za-z_$][\w$]*\b)|(=>|===|!==|==|!=|<=|>=|[=+\-*/|])|([()[\]{}.,:;])/g,
};

export function tokenizeLine(line: string, language = "typescript"): CodeToken[] {
  const lang = language === "python"
    ? "python"
    : language === "bash" || language === "sh"
    ? "bash"
    : "default";

  const regex = new RegExp(TOKEN_PATTERNS[lang].source, "g");
  const keywords = lang === "python"
    ? PY_KEYWORDS
    : lang === "bash"
    ? BASH_KEYWORDS
    : JS_KEYWORDS;

  const tokens: CodeToken[] = [];
  let lastIndex = 0;

  for (const match of line.matchAll(regex)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      tokens.push({ kind: "plain", text: line.slice(lastIndex, index) });
    }

    const text = match[0];
    let kind: TokenKind = "plain";

    if (lang === "python") {
      if (match[1]) kind = "comment";
      else if (match[2]) kind = "string";
      else if (match[3]) kind = "function";
      else if (match[4]) kind = "number";
      else if (match[5]) kind = keywords.has(text) ? "keyword" : "function";
      else if (match[6]) {
        if (keywords.has(text)) kind = "keyword";
        else if (BOOLEANS.has(text)) kind = "boolean";
      } else if (match[7]) kind = "operator";
      else if (match[8]) kind = "punctuation";
    } else if (lang === "bash") {
      if (match[1]) kind = "comment";
      else if (match[2] || match[3]) kind = "string";
      else if (match[4]) kind = "property";
      else if (match[5]) kind = keywords.has(text) ? "keyword" : "plain";
      else if (match[6]) kind = "operator";
    } else {
      if (match[1]) kind = "comment";
      else if (match[2]) kind = "string";
      else if (match[3]) kind = "number";
      else if (match[4]) kind = keywords.has(text) ? "keyword" : "function";
      else if (match[5]) kind = keywords.has(text) ? "keyword" : "property";
      else if (match[6]) {
        if (keywords.has(text)) kind = "keyword";
        else if (BOOLEANS.has(text)) kind = "boolean";
      } else if (match[7]) kind = "operator";
      else if (match[8]) kind = "punctuation";
    }

    tokens.push({ kind, text });
    lastIndex = index + text.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ kind: "plain", text: line.slice(lastIndex) });
  }

  return tokens;
}
