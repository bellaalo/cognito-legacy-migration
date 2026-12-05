module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.ts'],
  testTimeout: 30000,
  transform: {
    '^.+\\.tsx?$': ['@swc/jest'],
  },
  setupFilesAfterEnv: ['aws-cdk-lib/testhelpers/jest-autoclean'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/migrate-user/index.ts',
    '!src/migrate-user/postgres-runtime.ts',
    '!src/import/cli.ts',
  ],
};
