'use strict';

/** Business-rule rejection: a code for tests and a sentence for users (NFR-11). */
class ServiceError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

module.exports = { ServiceError };
