import { Injectable } from '@nestjs/common';

/**
 * Single source of the current time for business rules that depend on the wall
 * clock. Production resolves the real clock; tests override the provider so a
 * rule such as "enough time must remain before the branch closes" is asserted
 * against a known instant instead of the moment CI happens to run.
 */
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }
}
