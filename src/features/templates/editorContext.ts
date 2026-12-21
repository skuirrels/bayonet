/**
 * Facts about the caret position used by template variables: enclosing
 * class / function names, comment tokens, whether the caret is inside a
 * string or comment. Syntax tree first, text scanning as a fallback.
 */
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { camelCase, decapitalize, snakeCase, type TemplateFunctions } from "./live/model";

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

const CLASS_NODE =
  /^(Class|Interface|Struct|Enum|Trait|Impl|Object|Record|Type)(Declaration|Definition|Item|Spec|Decl)?$/;
const FUNC_NODE = /^(Function|Method|Constructor|Fun)(Declaration|Definition|Item|Decl)$/;
const NAME_NODE =
  /^(VariableDefinition|VariableName|TypeIdentifier|TypeDefinition|Definition|DefName|BoundIdentifier|PropertyDefinition|PropertyName|Identifier|Name|TypeName|FieldName)$/;

function nodeName(state: EditorState, node: SyntaxNode, kind: "class" | "func"): string | null {
  const names: string[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (/Body|Block|ParamList|Parameters|ArgList/.test(c.name)) break;
    if (NAME_NODE.test(c.name)) names.push(state.sliceDoc(c.from, c.to));
  }
  if (!names.length) return null;
  // `impl Trait for Type` names the type.
  return kind === "class" && /^Impl/.test(node.name) ? names[names.length - 1]! : names[0]!;
}

function scanBack(text: string, re: RegExp, skip: (index: number) => boolean): string | null {
  let last: string | null = null;
  for (const m of text.matchAll(re)) if (!skip(m.index)) last = m[m.length - 1] ?? null;
  return last;
}

/** Whether the declaration at `index` ends before `pos`: its braces are closed, or it has none (`record A(int X);`). */
function endsBefore(state: EditorState, index: number, pos: number): boolean {
  const text = state.sliceDoc(index, pos);
  let depth = 0;
  for (const m of text.matchAll(/[{};]/g)) {
    if (inCommentOrString(state, index + m.index + 1)) continue;
    if (m[0] === "{") depth++;
    else if (depth === 0 || (m[0] === "}" && --depth === 0)) return true;
  }
  return false;
}

/** The C# type whose body holds `pos`. Its mode has no syntax tree, so the text decides. */
function csharpTypeName(state: EditorState, pos: number): string {
  const base = Math.max(0, pos - 20000);
  const before = state.sliceDoc(base, pos);
  const declaration = /\b(?:class|interface|struct|enum|record(?:\s+(?:class|struct))?)\s+([A-Za-z_]\w*)/g;
  const skip = (index: number) =>
    inCommentOrString(state, base + index + 1) ||
    // A constraint: `where T : class where U : struct`.
    /[:,]\s*$/.test(before.slice(Math.max(0, index - 200), index)) ||
    endsBefore(state, base + index, pos);
  return scanBack(before, declaration, skip) ?? "";
}

export function enclosingName(state: EditorState, pos: number, kind: "class" | "func", language = ""): string {
  if (language === "csharp" && kind === "class") return csharpTypeName(state, pos);
  const re = kind === "class" ? CLASS_NODE : FUNC_NODE;
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (re.test(n.name)) {
      const name = nodeName(state, n, kind);
      if (name) return name;
    }
  }
  const base = Math.max(0, pos - 20000);
  const before = state.sliceDoc(base, pos);
  // "the class that …" in a comment names nothing.
  const commented = (index: number) => inComment(state, base + index + 1);
  const found =
    kind === "class"
      ? scanBack(
          before,
          /\b(?:class|interface|struct|enum|trait|object|record|impl(?:<[^>\n]*>)?(?:\s+[\w:<>]+\s+for)?)\s+([A-Za-z_$][\w$]*)/g,
          commented,
        )
      : scanBack(before, /\b(?:fn|def|func|function|fun)\s+(?:\([^)\n]*\)\s*)?([A-Za-z_$][\w$]*)\s*[(<]/g, commented);
  return found ?? "";
}

const COMMENT_OR_STRING = /Comment|String|Docstring|Template|Char(acter)?Literal|RawString/i;

export function inCommentOrString(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (COMMENT_OR_STRING.test(n.name) && n.from < pos && (n.to > pos || !/String|Literal/.test(n.name))) {
      // Directly after a closed string the caret is outside it.
      if (/String|Literal/i.test(n.name) && n.to === pos) return false;
      return true;
    }
  }
  return false;
}

export function inComment(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent)
    if (/Comment/i.test(n.name) && n.from < pos) return true;
  return false;
}

export function commentTokens(
  state: EditorState,
  pos: number,
): { line?: string; block?: { open: string; close: string } } {
  const data = state.languageDataAt<{ line?: string; block?: { open: string; close: string } }>("commentTokens", pos);
  return data[0] ?? {};
}

const STOP_WORDS = new Set([
  "get",
  "new",
  "iter",
  "into_iter",
  "iter_mut",
  "clone",
  "unwrap",
  "expect",
  "to_string",
  "to_owned",
  "as_ref",
  "collect",
  "await",
  "toString",
  "valueOf",
  "build",
  "of",
]);

/** C# members that say nothing about the value: the name comes from what precedes them. */
const CSHARP_STOP_WORDS = new Set([
  "ToList",
  "ToArray",
  "ToDictionary",
  "ToHashSet",
  "ToString",
  "AsEnumerable",
  "AsQueryable",
  "AsNoTracking",
  "ConfigureAwait",
  "Result",
  "Value",
  "Where",
  "Select",
  "OrderBy",
  "OrderByDescending",
  "First",
  "FirstOrDefault",
  "Single",
  "SingleOrDefault",
  "Last",
  "LastOrDefault",
]);

/** `_users.GetUserAsync(id)` → `user`, `_items.ToList()` → `items`. `taken`: the variables the expression reads. */
function csharpName(parts: string[], taken: ReadonlySet<string>): string {
  const words = parts.map((p) => p.replace(/^(.+)Async$/, "$1"));
  while (words.length > 1 && CSHARP_STOP_WORDS.has(words[words.length - 1]!)) words.pop();
  const word = (words[words.length - 1] ?? "").replace(/^_+/, "").replace(/^Get(?=[A-Z])/, "");
  const name = decapitalize(word);
  if (CSHARP_KEYWORDS.has(name)) return `${name}Value`;
  if (!taken.has(name)) return name;
  // `var items = items.ToList()` does not compile: `itemsList`.
  const suffix = /^(?:To)?(List|Array|Dictionary|HashSet|String|Value)$/.exec(parts[parts.length - 1]!)?.[1];
  return suffix ? name + suffix : "result";
}

/**
 * Variable name for an expression, IDEA-style: `getUserName()` → `userName`,
 * `items.iter()` → `iter`, `new ArrayList<>()` → `arrayList`.
 */
export function suggestVariableName(expr: string, language: string, fallback = "value"): string {
  const snake = language === "rust" || language === "python";
  const cleaned = expr
    .replace(/<[^<>()]*>/g, "")
    .replace(/\((?:[^()]|\([^()]*\))*\)|\[(?:[^[\]])*\]/g, "")
    .replace(/[?!&*]/g, "");
  const parts = cleaned.split(/\.|::|->|\s+/).filter((p) => /^[A-Za-z_$][\w$]*$/.test(p));
  if (language === "csharp") {
    const taken = new Set(cleaned.split(/\s+/).map((word) => word.split(".")[0]!));
    return (
      csharpName(
        parts.filter((p) => p !== "new" && p !== "await"),
        taken,
      ) || fallback
    );
  }
  let word = parts[parts.length - 1] ?? "";
  if (word === "new" || !word) word = parts[parts.length - 2] ?? "";
  const m = /^(get|is|has|to|as)([A-Z_].*)$/.exec(word);
  if (m) word = m[2]!.replace(/^_/, "");
  if (STOP_WORDS.has(word)) word = parts[parts.length - 2] ?? "";
  if (!word || /^\d/.test(word)) return fallback;
  const name = snake ? snakeCase(word) || fallback : decapitalize(/^[A-Z]/.test(word) ? word : camelCase(word) || word);
  return KEYWORDS.has(name) ? `${name}Value` : name;
}

const KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "return",
  "class",
  "fn",
  "let",
  "const",
  "var",
  "val",
  "def",
  "func",
  "type",
  "match",
  "in",
  "is",
  "as",
  "new",
  "this",
  "self",
  "super",
  "import",
  "package",
  "struct",
  "enum",
  "impl",
  "trait",
  "loop",
  "break",
  "continue",
  "true",
  "false",
  "null",
  "nil",
  "None",
  "default",
  "switch",
  "case",
  "try",
  "catch",
]);

const CSHARP_KEYWORDS = new Set(
  (
    "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double " +
    "else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal " +
    "is lock long namespace new null object operator out override params private protected public readonly ref return " +
    "sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked " +
    "unsafe ushort using virtual void volatile while"
  ).split(" "),
);

export interface TemplateEnvInput {
  state: EditorState;
  pos: number;
  path: string;
  language: string;
  clipboard?: string;
  user?: string;
  /** Postfix expression, for `suggestVariableName()` / `expressionText()`. */
  expression?: string;
}

/** Variable functions bound to an editor position. */
export function templateFunctions(input: TemplateEnvInput): TemplateFunctions {
  const { state, pos, path, language } = input;
  const file = path.slice(path.lastIndexOf("/") + 1);
  const dot = file.lastIndexOf(".");
  const tokens = () => commentTokens(state, pos);
  return {
    className: () => enclosingName(state, pos, "class", language),
    methodName: () => enclosingName(state, pos, "func"),
    functionName: () => enclosingName(state, pos, "func"),
    fileName: () => file,
    fileNameWithoutExtension: () => (dot > 0 ? file.slice(0, dot) : file),
    filePath: () => path,
    user: () => input.user ?? "",
    clipboard: () => input.clipboard ?? "",
    suggestVariableName: () => suggestVariableName(input.expression ?? "", language, ""),
    expressionText: () => input.expression ?? "",
    commentStart: () => {
      if (inComment(state, pos)) return "";
      const t = tokens();
      return t.line ? `${t.line} ` : t.block ? `${t.block.open} ` : "// ";
    },
    commentEnd: () => {
      if (inComment(state, pos)) return "";
      const t = tokens();
      return !t.line && t.block ? ` ${t.block.close}` : "";
    },
    lineCommentStart: () => tokens().line ?? "//",
  };
}
