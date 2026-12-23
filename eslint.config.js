import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'data/**', 'out/**', 'site/**'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Zgubiony await w bocie to cichy błąd: akcja na Discordzie pada, a my o tym nie wiemy.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      // discord.js zostawia stare opcje (np. `ephemeral: true`), które znikną w następnej wersji.
      '@typescript-eslint/no-deprecated': 'error',
      // Do logów służy ctx.log: wycina token i ciało żądania.
      'no-console': 'error',
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'discord.js', importNames: ['escapeMarkdown', 'codeBlock'], message: 'Użyj safe() z core/text.ts. Te funkcje da się obejść.' }] },
      ],
    },
  },
  {
    files: ['tests/**/*.ts'],
    rules: { '@typescript-eslint/no-unsafe-enum-comparison': 'off', '@typescript-eslint/no-base-to-string': 'off' },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
);
