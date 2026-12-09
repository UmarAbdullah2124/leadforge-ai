import tseslint from 'typescript-eslint';
export default [
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  { files: ['**/*.{ts,tsx}'], languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: { 'no-debugger': 'error', 'no-dupe-keys': 'error', '@typescript-eslint/no-floating-promises': 'off' } },
];
