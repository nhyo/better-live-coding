/**
 * Translation hook for user-visible text. Code outside `src/extension` must not
 * import `vscode`, so the extension installs its translator on activation;
 * tests and scripts keep the English source text.
 *
 * Every message is a literal first argument of `t`, because the test suite
 * collects them to check that the bundles in `l10n/` are complete.
 */

export type Translator = (message: string, ...values: string[]) => string;

const english: Translator = (message, ...values) => message.replace(/\{(\d+)\}/g, (match, index) => values[Number(index)] ?? match);

let translator = english;

export function setTranslator(next: Translator | undefined): void {
  translator = next ?? english;
}

/** Translates a message; `{0}`, `{1}`, … are replaced with the values. */
export function t(message: string, ...values: unknown[]): string {
  return translator(message, ...values.map(String));
}
