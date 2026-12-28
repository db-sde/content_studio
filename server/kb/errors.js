// A problem that can be told to the Admin as it is. Like the errors of the Google and Gemini integrations it
// has a `kind`; an error without one is a fault in Content Studio, and goes to the server log instead.
export class KnowledgeBaseError extends Error {
  constructor(message, kind) {
    super(message);
    this.name = 'KnowledgeBaseError';
    this.kind = kind;
  }
}

export const OUR_FAULT = 'Something went wrong in Content Studio - see the server log.';

// What to tell the Admin about any error; one that's our fault is logged.
export function explainError(e, doing) {
  if (e.kind) return e.message;
  console.error(`[kb] ${doing}:`, e);
  return OUR_FAULT;
}
