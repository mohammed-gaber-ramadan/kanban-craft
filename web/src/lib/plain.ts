/** The words of formatted text (or of its beginning), on one line. */
export const plain = (source: string) =>
  source
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/@\[([^\]]+)\]\(user:[^)]+\)/g, "@$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // Cut off in the middle of a picture or a link.
    .replace(/!?\[[^\]]*(\]\([^)]*)?$/, "")
    .replace(/[*_`#>~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
