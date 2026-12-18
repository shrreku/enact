/** Version C of a law: version B with a plain-words amendment appended, overriding anything it conflicts with. */
export const amendedText = (b: string, amendment: string) =>
  `${b}\n\n---\n\nAMENDMENT TO THE ABOVE (forms part of this version and overrides any earlier clause it conflicts with)\n\n${amendment.trim()}`;
