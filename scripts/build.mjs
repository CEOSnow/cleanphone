import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const output = resolve(root, 'dist');

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
cpSync(resolve(root, 'index.html'), resolve(output, 'index.html'));
cpSync(resolve(root, 'datenschutz.html'), resolve(output, 'datenschutz.html'));
cpSync(resolve(root, 'assets'), resolve(output, 'assets'), { recursive: true });
