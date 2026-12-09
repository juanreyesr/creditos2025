import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const source = new URL('../', import.meta.url);

test('el artefacto Preview excluye diagnósticos y no puede seleccionar Supabase de producción', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'creditos-build-test-'));
  const env = { ...process.env, VERCEL_ENV: 'preview', CREDITOS_PREVIEW_SUPABASE_URL: '', CREDITOS_PREVIEW_SUPABASE_ANON_KEY: '' };
  try {
    for (const name of ['tools', 'assets', 'index.html', 'auth-callback.html', 'sb-diagnostico.html', 'verificar.html', 'script.js']) {
      await cp(new URL(name, source), join(directory, name), { recursive: true });
    }
    await run(process.execPath, ['tools/build.mjs'], { cwd: directory, env });
    const outputFiles = await readdir(join(directory, 'dist'));
    assert.ok(!outputFiles.includes('sb-diagnostico.html'));
    for (const name of outputFiles.filter((value) => /\.(html|js)$/.test(value))) {
      const output = await readFile(join(directory, 'dist', name), 'utf8');
      assert.doesNotMatch(output, /ilyospunwucdojrnfgti\.supabase\.co/);
      if (name.endsWith('.html')) assert.match(output, /Vista previa sin entorno de datos/);
    }
    await assert.rejects(run(process.execPath, ['tools/build.mjs'], { cwd: directory, env: {
      ...env, CREDITOS_PREVIEW_SUPABASE_URL: 'https://ilyospunwucdojrnfgti.supabase.co', CREDITOS_PREVIEW_SUPABASE_ANON_KEY: 'sb_publishable_test',
    } }), /entorno de pruebas/);
    await assert.rejects(run(process.execPath, ['tools/build.mjs'], { cwd: directory, env: {
      ...env, CREDITOS_PREVIEW_SUPABASE_URL: 'https://supabase-preview.example.test', CREDITOS_PREVIEW_SUPABASE_ANON_KEY: 'sb_secret_synthetic',
    } }), /acceso público/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
