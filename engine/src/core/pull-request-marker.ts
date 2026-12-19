/** Hidden marker that ends every comment Isengard posts on a pull request, so its own comments can be told apart. */
export const ISENGARD_MARKER = "<!-- isengard -->";

/** The text with the hidden marker as its last line. */
export const withMarker = (body: string): string => `${body}\n\n${ISENGARD_MARKER}`;
