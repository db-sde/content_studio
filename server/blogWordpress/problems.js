// What went wrong between Content Studio and WordPress, in words for the Admin.
import { explainError } from '../kb/errors.js';

export function problem(message) {
  const err = new Error(message);
  err.kind = 'blog';
  return err;
}

const cantBeReached = (e) => /^(?:E[A-Z]+$|CERT_|UNABLE_TO_)/.test(e.code);

// For a run of the job, where nobody was publishing anything.
export function whyNot(e, doing) {
  if (e.wpStatus || e.status === 504) return e.message.replace(/(?:\s*Nothing was (?:published|made live)\.| - nothing was published; try again\.)$/, '').replace(/([^.])$/, '$1.');
  if (cantBeReached(e)) return 'WordPress can\'t be reached.';
  return explainError(e, doing);
}

// For someone who waits for the answer.
export function answerFor(e) {
  if (e.status || !cantBeReached(e)) return e;
  const err = new Error('WordPress can\'t be reached at the moment. Nothing was changed.', { cause: e });
  err.status = 502;
  return err;
}
