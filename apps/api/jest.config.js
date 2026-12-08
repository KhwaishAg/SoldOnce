module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['<rootDir>/test/**/*.spec.ts'],
  testTimeout: 60000,
  // Every suite starts its own PostgreSQL (and some a mock provider and API processes), so run
  // them one at a time, as `npm test` and CI do.
  maxWorkers: 1,
};
