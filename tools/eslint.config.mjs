// Same rules as the ENG-07 frontend example. The packages come from the checked project, not from this folder.
import { createRequire } from 'node:module';
import { join } from 'node:path';

const tseslint = createRequire(join(process.cwd(), 'package.json'))('typescript-eslint');

export default [
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'typeParameter', format: ['PascalCase'] },
        { selector: 'variable', format: ['camelCase', 'UPPER_CASE'] },
        { selector: 'parameter', format: ['camelCase'] },
        { selector: 'function', format: ['camelCase', 'PascalCase'] },
        { selector: 'method', format: ['camelCase'] },
        { selector: 'typeProperty', format: ['camelCase'] }
      ]
    }
  }
];
