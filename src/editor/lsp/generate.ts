import type { CodeAction } from "@/bindings";

const GENERATE_TITLE =
  /^(generate|implement|override|declare missing methods\b|add (test for\b|methods to .+ implement\b|missing|derive|impl|getter|setter|constructor)|create (constructor|getter|setter))/i;

/** Kinds say it whatever the language of the title; the title covers servers that use neither. */
const GENERATE_KIND = /^source\.(addTest$|generate(\.|$))/;

/** Query all actions: gopls offers source.addTest without advertising that kind. */
export function isGenerateAction(action: CodeAction): boolean {
  return GENERATE_KIND.test(action.kind ?? "") || GENERATE_TITLE.test(action.title);
}
