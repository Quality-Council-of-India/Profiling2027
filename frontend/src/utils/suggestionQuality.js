// Client-side mirror of the backend's tokenizeSuggestion/isNonSubstantive
// (backend/src/services/analytics.js) — used only for the soft, non-blocking
// "this doesn't look like it has much detail" prompt on submit. Kept as a
// duplicate rather than a shared import since frontend and backend are
// separate bundles (same pattern as STRENGTH_TAGS/WEAKNESS_TAGS already
// being duplicated); any change here should be mirrored there, and vice
// versa, so Data Quality and this live check keep agreeing on what counts
// as "non-substantive".

const SUGGESTION_STOPWORDS = new Set([
  "the", "a", "an", "to", "and", "of", "in", "on", "for", "is", "are", "be", "this", "that",
  "with", "should", "needs", "need", "more", "take", "can", "could", "would", "their", "them",
  "he", "she", "they", "his", "her", "my", "as", "yet", "some", "cases", "while", "working", "from",
  "it", "its", "at", "by", "or", "but", "not", "also", "you", "your", "i", "we", "our", "us",
  "has", "have", "had", "do", "does", "did", "been", "being", "was", "were", "will", "shall",
  "may", "might", "must", "than", "so", "if", "about", "into", "up", "down", "out", "over",
  "under", "again", "further", "then", "once", "here", "there", "when", "where", "why", "how",
  "all", "any", "both", "each", "few", "most", "other", "such", "no", "nor", "only", "own",
  "same", "too", "very", "just", "don", "now", "improve", "improving", "improved", "improvement",
  "area", "areas", "things", "thing", "help", "work", "good", "well", "him", "one", "upon",
]);

const NON_SUBSTANTIVE_WORDS = new Set([
  "nothing", "none", "nil", "na", "suggestion", "comment", "feedback", "everything",
  "overall", "fine", "great", "doing", "keep", "job", "perfect", "excellent", "satisfied",
  "happy", "awesome", "amazing", "wonderful", "superb", "ok", "okay", "fantastic",
  "specific", "particular", "far", "concern", "issue",
]);

function stemWord(word) {
  return word.length >= 5 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

export function tokenizeSuggestion(text) {
  const words = text.toLowerCase().match(/[a-z']+/g) || [];
  const tokens = [];
  for (const w of words) {
    if (w.length < 3 || SUGGESTION_STOPWORDS.has(w)) continue;
    tokens.push(stemWord(w));
  }
  return tokens;
}

function withinEditDistanceOne(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (shorter.length === longer.length) {
    let diffs = 0;
    for (let i = 0; i < shorter.length; i++) if (shorter[i] !== longer[i]) diffs++;
    return diffs <= 1;
  }
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
}

function looksLikeGibberish(token) {
  return !/[aeiouy]/.test(token);
}

function isNonSubstantiveToken(token) {
  return (
    NON_SUBSTANTIVE_WORDS.has(token) ||
    looksLikeGibberish(token) ||
    [...NON_SUBSTANTIVE_WORDS].some((w) => withinEditDistanceOne(token, w))
  );
}

export function isNonSubstantive(tokens) {
  return tokens.length === 0 || tokens.every(isNonSubstantiveToken);
}
