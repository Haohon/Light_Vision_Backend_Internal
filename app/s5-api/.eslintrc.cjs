// The backend's lint rules (30 Oct 2026): ESLint's recommended set, so
// undefined names, unreachable code and duplicate keys fail the build, as the
// frontend's do. Run with `npm run lint`; it must report nothing.
module.exports = {
  root: true,
  env: { node: true, es2023: true },
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  extends: ['eslint:recommended'],
  ignorePatterns: ['node_modules', 'logs'],
  rules: {
    'no-unused-vars': ['error', {
      // `const { createdAt, ...rest } = row` drops fields on purpose.
      ignoreRestSiblings: true,
      // Express error middleware needs all four parameters, `next` included.
      argsIgnorePattern: '^(_|next$)',
      varsIgnorePattern: '^_',
      caughtErrors: 'none',
    }],
  },
};
