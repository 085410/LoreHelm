export type PollutantTextPart = { text: string; subscript: boolean };

const plainDigits = '0123456789';
const subscriptDigits = '₀₁₂₃₄₅₆₇₈₉';
const pollutantPattern =
  /(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>]+|(?<![A-Za-z0-9_])(?:PM[ \t]*(?:[2₂][.．][5₅]|[1₁][0₀])|(?:SO|NO|CO)[ \t]*[2₂]|O[ \t]*[3₃]|NH[ \t]*[3₃]|CH[ \t]*[4₄]|H[2₂]S|N[2₂]O|(?:NO|SO)[xₓ])(?![A-Za-z0-9_₀-₉ₓ]|[.．][0-9₀-₉])/gi;

/** Format known environmental formulas only; identifiers, URLs and values stay literal. */
export function splitPollutants(text: string): PollutantTextPart[] {
  const parts: PollutantTextPart[] = [];
  let consumed = 0;
  for (const match of Array.from(text.matchAll(pollutantPattern))) {
    if (/^(?:[a-z][a-z\d+.-]*:\/\/|www\.)/i.test(match[0])) continue;
    if (match.index > consumed)
      parts.push({ text: text.slice(consumed, match.index), subscript: false });
    const formula = match[0]
      .replace(/[ \t]/g, '')
      .replace(/．/g, '.')
      .replace(/[₀-₉]/g, (digit) => plainDigits[subscriptDigits.indexOf(digit)])
      .replace(/[xₓ]/gi, 'x');
    let start = 0;
    for (const suffix of Array.from(formula.matchAll(/\d+(?:\.\d+)?|x/g))) {
      parts.push({ text: formula.slice(start, suffix.index).toUpperCase(), subscript: false });
      parts.push({ text: suffix[0], subscript: true });
      start = suffix.index + suffix[0].length;
    }
    if (start < formula.length)
      parts.push({ text: formula.slice(start).toUpperCase(), subscript: false });
    consumed = match.index + match[0].length;
  }
  if (consumed < text.length || parts.length === 0)
    parts.push({ text: text.slice(consumed), subscript: false });
  return parts;
}

/** Canvas chart labels need Unicode rather than HTML subscripts. */
export const formatPollutants = (text: string): string =>
  splitPollutants(text)
    .map((part) =>
      part.subscript
        ? part.text.replace(/[0-9x]/g, (character) =>
            character === 'x' ? 'ₓ' : subscriptDigits[plainDigits.indexOf(character)],
          )
        : part.text,
    )
    .join('');
