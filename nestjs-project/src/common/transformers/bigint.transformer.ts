import type { ValueTransformer } from 'typeorm';

/**
 * Maps PostgreSQL `bigint` (returned as `string` by the `pg` driver) to a JS
 * `number`. Only for values below `Number.MAX_SAFE_INTEGER` (e.g. byte sizes up
 * to petabytes).
 */
export const bigintTransformer: ValueTransformer = {
  to: (value: number | null | undefined): number | null | undefined => value,
  from: (value: string | null): number | null =>
    value === null ? null : Number(value),
};
