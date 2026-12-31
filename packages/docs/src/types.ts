export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

/** Named values: props, frontmatter, or variables. */
export type Props = { [key: string]: Json };

export type DocErrorCode =
  | 'read-only'
  | 'invalid'
  | 'not-found'
  | 'unavailable';

export class DocError extends Error {
  readonly code: DocErrorCode;
  constructor(code: DocErrorCode, message: string) {
    super(message);
    this.name = 'DocError';
    this.code = code;
  }
}

/** Offsets into the source, in UTF-16 code units. `end` is exclusive. */
export interface Span {
  start: number;
  end: number;
}
