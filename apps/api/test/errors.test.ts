import { describe, expect, it } from 'vitest';
import { errorResponse } from '../src/errors.js';

describe('errorResponse', () => {
  it('maps a Postgres invalid-uuid error (22P02) to 400', () => {
    // The shape the Neon driver throws for a malformed uuid literal.
    const err = Object.assign(new Error('invalid input syntax for type uuid: "abc"'), { code: '22P02' });
    expect(errorResponse(err)).toEqual({ status: 400, body: { error: 'invalid_id' } });
  });

  it('maps anything else to a generic 500 and leaks no message', () => {
    expect(errorResponse(new Error('connection refused to ep-xxx.neon.tech'))).toEqual({
      status: 500,
      body: { error: 'internal_error' },
    });
  });

  it('survives a non-object throw', () => {
    expect(errorResponse('boom')).toEqual({ status: 500, body: { error: 'internal_error' } });
    expect(errorResponse(null)).toEqual({ status: 500, body: { error: 'internal_error' } });
  });
});
