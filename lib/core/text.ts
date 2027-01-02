/** Titles that only differ in case, accents, punctuation or "&" are equal. */
export function normalize(title: string) {
  return title
    .normalize("NFKD")
    .replace(/\p{M}|['\u2019]/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
