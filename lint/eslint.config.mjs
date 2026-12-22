// @ts-check
import js from '@eslint/js';
import security from 'eslint-plugin-security';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Lives in lint/ (shared repository layout). Run from the repository root (`pnpm lint`):
// with --config ESLint resolves all patterns against the current directory.
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/node_modules/**',
      'apps/api/src/migrations/**',
      'apps/api/src/gql/**',
      'apps/api/static/**',
      '**/next-env.d.ts',
      'apps/e2e/report/**',
      'apps/e2e/results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  security.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    // NestJS dependency injection reads constructor types at runtime (decorator
    // metadata): the type-import rule must keep those imports as values.
    // Every NestJS app (Vendure is NestJS too).
    files: [
      'apps/{api,inventory,notification,pos}/src/**/*.ts',
      'packages/service-kit/src/**/*.ts',
    ],
    languageOptions: {
      parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true },
    },
  },
);
