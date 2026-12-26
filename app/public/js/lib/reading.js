// Adapted with author permission from OoFR / MulTape v2/src/text/tokens.ts.
// Splits a sentence into tappable words and the text between them.
// "Comment allez-vous ?" → "Comment", " ", "allez", "-vous", " ?": the inverted
// subject is its own word, while real compounds ("peut-être", "aujourd'hui")
// stay whole.

const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*(?:-[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*)*/gu;
const CLITICS = new Set(["je", "tu", "il", "elle", "on", "nous", "vous", "ils", "elles", "moi", "toi", "le", "la", "les", "lui", "leur", "leurs", "y", "en", "ce", "t", "là", "ci"]);

function splitInversion(word) {
  const parts = word.split("-");
  let cut = parts.length;
  while (cut > 1 && CLITICS.has(parts[cut - 1].toLocaleLowerCase("fr-FR"))) cut -= 1;
  if (cut === parts.length) return [word];
  // "va-t-il": the euphonic t belongs to the pronoun.
  return [parts.slice(0, cut).join("-"), ...parts.slice(cut).map((part) => `-${part}`)].reduce((output, part) => {
    if (part === "-t" || part === "-T") output.push(part);
    else if (output.at(-1) === "-t" || output.at(-1) === "-T") output[output.length - 1] += part;
    else output.push(part);
    return output;
  }, []);
}

export function tokenize(sentence) {
  const tokens = [];
  const seen = new Map();
  let last = 0;
  const push = (text, word) => {
    if (!text) return;
    if (!word) {
      tokens.push({ text, word, occurrence: 0 });
      return;
    }
    const key = text.replace(/^-+/, "").toLocaleLowerCase("fr-FR");
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    tokens.push({ text, word, occurrence });
  };
  for (const match of sentence.matchAll(WORD)) {
    push(sentence.slice(last, match.index), false);
    splitInversion(match[0]).forEach((part) => push(part, true));
    last = (match.index ?? 0) + match[0].length;
  }
  push(sentence.slice(last), false);
  return tokens;
}

// Words with nothing between them ("allez", "-vous") form one group, and so
// does closing punctuation ("aujourd'hui ?"), so a line never breaks inside it.
export function groupWords(tokens) {
  return tokens.reduce((groups, token) => {
    const last = groups.at(-1);
    const lastIsWords = Boolean(last?.[0].word);
    const closing = !token.word && /^[\s ]?[?!:;»…,.)]/.test(token.text);
    if (lastIsWords && closing) {
      // The punctuation joins the words; the space after it may still break the line.
      const [, head, tail] = token.text.match(/^(.*?)(\s*)$/s) ?? [, token.text, ""];
      last.push({ ...token, text: head ?? "" });
      if (tail) groups.push([{ ...token, text: tail }]);
    } else if (lastIsWords && token.word && last.at(-1).word) last.push(token);
    else groups.push([token]);
    return groups;
  }, []);
}

// The word to look up for a token ("-vous" → "vous", "-t-il" → "il").
export function lookupText(token) {
  return token.text.replace(/^-(t-)?/i, "");
}

export const wordKey = text => String(text || '').normalize('NFC').trim().toLocaleLowerCase().replace(/’/g, "'");
export function upsertWord(list = [], item) {
  const existing = list.find(x => x.id === item.id || x.kind === 'word' && wordKey(x.text) === wordKey(item.text));
  return existing ? list.map(x => x === existing ? { ...existing, gloss: item.gloss, reason: item.gloss } : x) : [...list, item];
}
export function wordFavorite(word, cue, gloss = '') {
  return { id: 'word:' + cue.id + ':' + wordKey(word), kind: 'word', text: word.trim(), gloss,
    reason: gloss, quote: cue.text, cueId: cue.id, start: cue.start, language: cue.language, savedAt: Date.now() };
}
// Never show a future or skipped line just to fill the pinned review card.
export function previousSeenCue(episode, time, startOf) {
  let found;
  for (const cue of episode?.cues || []) if (episode.seen?.[cue.id] && startOf(cue, episode) <= time) found = cue;
  return found;
}
