// ts-jest AST transformer that runs the @nestjs/swagger CLI plugin, so the e2e
// app gets the same DTO schemas as `nest build` (OpenAPI → CLI Plugin →
// "Integration with ts-jest (e2e tests)"). The plugin options come from
// `test/jest-e2e.json` and must match `nest-cli.json`.
const transformer = require('@nestjs/swagger/plugin');

module.exports.name = 'nestjs-swagger-transformer';
// Bump to invalidate Jest's transform cache when this file changes.
module.exports.version = 1;

module.exports.factory = (cs, options) =>
  transformer.before(options, cs.program);
